import 'server-only';
import { PDFDocument } from 'pdf-lib';
import { PAGE } from './template-geometry';

/**
 * PDF optimisation for issued invoices.
 *
 * WHY NOT GHOSTSCRIPT. Ghostscript is the usual answer and it is not available
 * here: Vercel's runtime has no system packages, and shipping a Ghostscript
 * build alongside the 75 MB Chromium pack would not fit the function. So this is
 * pure JavaScript (pdf-lib), which runs identically on a laptop and on Vercel.
 *
 * WHAT IT ACTUALLY SAVES, measured on a real issued invoice (#1021, 260,767 B):
 *
 *   pdf-lib, object streams on     258,253 B    0.96% saved
 *   pdf-lib, object streams off    260,957 B   -0.07% ("saved" a negative)
 *
 * About one per cent, and that is the honest figure. The reason is worth
 * knowing: Chromium already emits a well-compressed file. Every stream in it is
 * Flate-encoded, the three embedded typefaces are already subset, and 183 KB of
 * the 261 KB is a single image -- the watermark -- which is compressed about as
 * far as a lossless encoder will take it. There is no slack left in the content.
 * What this pass reclaims is structural: cross-reference tables and object
 * headers folded into compressed object streams.
 *
 * Anything that would reclaim materially more would do it by throwing away
 * print quality -- rasterising the page, or downsampling the watermark, which is
 * 1562 px across and displayed at 374.75 pt, i.e. exactly 300 dpi. Neither is
 * acceptable on a document that gets printed and sent to a customer, and the
 * brief rules both out.
 *
 * The one real saving left is in the source asset rather than the PDF: the
 * watermark is RGBA but every pixel is fully opaque, so its alpha channel is a
 * quarter of the image carrying no information at all. Fixing that is an asset
 * change that alters what the renderer is fed, so it belongs in its own change
 * with a template re-verification, not hidden inside a compression routine.
 *
 * HONESTY. If the result is not smaller, this returns the original and says so.
 * A compression step that reports success while handing back a bigger file is
 * worse than no compression step, because the number gets believed.
 */

/** 1 pt of tolerance when checking the page box survived the round trip. */
const PAGE_TOLERANCE_PT = 1;

/** Refuse anything implausible for an invoice, in either direction. */
const MIN_PDF_BYTES = 1_000;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;

export type CompressionStatus = 'compressed' | 'no-reduction' | 'failed' | 'skipped';

export interface CompressionResult {
  /** The PDF to store: the smaller valid one, or the original. */
  pdf: Buffer;
  originalSize: number;
  compressedSize: number;
  savedBytes: number;
  /** Percentage saved, one decimal place. Never negative. */
  percentage: number;
  status: CompressionStatus;
  /** Why, when the status is not 'compressed'. Safe to show an administrator. */
  detail: string | null;
  durationMs: number;
}

/**
 * Is this a structurally sound PDF?
 *
 * Checked on the way in and again on the way out, so a corrupt file cannot be
 * stored and an optimisation that damaged the document cannot be kept.
 */
export async function validatePdf(
  pdf: Buffer,
  expect?: { pageCount?: number },
): Promise<{ ok: true; pageCount: number } | { ok: false; reason: string }> {
  if (!Buffer.isBuffer(pdf) || pdf.length < MIN_PDF_BYTES) {
    return { ok: false, reason: `the file is too small to be an invoice (${pdf?.length ?? 0} bytes)` };
  }
  if (pdf.length > MAX_PDF_BYTES) {
    return { ok: false, reason: `the file is larger than the ${MAX_PDF_BYTES} byte limit` };
  }
  // Signature and trailer: the cheap checks that catch a truncated transfer.
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return { ok: false, reason: 'the file does not start with a PDF signature' };
  }
  if (!pdf.subarray(-2048).toString('latin1').includes('%%EOF')) {
    return { ok: false, reason: 'the file has no %%EOF marker, so it is truncated' };
  }

  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { updateMetadata: false });
  } catch (err) {
    return { ok: false, reason: `the file could not be parsed: ${err instanceof Error ? err.message : String(err)}` };
  }

  const pageCount = doc.getPageCount();
  if (pageCount < 1) return { ok: false, reason: 'the document has no pages' };
  if (expect?.pageCount !== undefined && pageCount !== expect.pageCount) {
    return {
      ok: false,
      reason: `the page count changed from ${expect.pageCount} to ${pageCount}`,
    };
  }

  // Every page must still be the measured A4 box. A changed page size would
  // reflow the invoice and break its correspondence with the Word original.
  for (const [index, page] of doc.getPages().entries()) {
    const { width, height } = page.getSize();
    if (
      Math.abs(width - PAGE.width) > PAGE_TOLERANCE_PT ||
      Math.abs(height - PAGE.height) > PAGE_TOLERANCE_PT
    ) {
      return {
        ok: false,
        reason: `page ${index + 1} is ${width.toFixed(2)}x${height.toFixed(2)}pt, not the expected ${PAGE.width}x${PAGE.height}pt`,
      };
    }
  }

  return { ok: true, pageCount };
}

/** Count the embedded resources that carry the invoice's appearance. */
function resourceFingerprint(pdf: Buffer): { fonts: number; images: number } {
  const text = pdf.toString('latin1');
  return {
    fonts: (text.match(/\/FontFile\d?/g) ?? []).length,
    images: (text.match(/\/Subtype\s*\/Image/g) ?? []).length,
  };
}

/**
 * Optimise an invoice PDF losslessly, or return the original unchanged.
 *
 * Never throws: a failure here must not stop an invoice being issued, because
 * the uncompressed PDF is perfectly good. The caller stores whatever comes back
 * and records the status alongside it.
 */
export async function compressInvoicePdf(original: Buffer): Promise<CompressionResult> {
  const started = Date.now();
  const originalSize = original.length;

  const base = (status: CompressionStatus, detail: string | null): CompressionResult => ({
    pdf: original,
    originalSize,
    compressedSize: originalSize,
    savedBytes: 0,
    percentage: 0,
    status,
    detail,
    durationMs: Date.now() - started,
  });

  const incoming = await validatePdf(original);
  if (!incoming.ok) {
    return base('failed', `the generated PDF did not validate: ${incoming.reason}`);
  }

  try {
    const doc = await PDFDocument.load(original, { updateMetadata: false });
    const rewritten = Buffer.from(
      await doc.save({
        // The whole saving: cross-reference and object headers folded into
        // compressed object streams. Content streams are untouched.
        useObjectStreams: true,
        addDefaultPage: false,
      }),
    );

    if (rewritten.length >= originalSize) {
      return base(
        'no-reduction',
        `optimisation produced ${rewritten.length} bytes against the original ${originalSize}, so the original was kept`,
      );
    }

    // The smaller file is only usable if it is still the same document.
    const outgoing = await validatePdf(rewritten, { pageCount: incoming.pageCount });
    if (!outgoing.ok) {
      return base('failed', `the optimised PDF was rejected: ${outgoing.reason}`);
    }

    const before = resourceFingerprint(original);
    const after = resourceFingerprint(rewritten);
    if (after.fonts < before.fonts || after.images < before.images) {
      return base(
        'failed',
        `optimisation dropped embedded resources (fonts ${before.fonts} to ${after.fonts}, images ${before.images} to ${after.images})`,
      );
    }

    const savedBytes = originalSize - rewritten.length;
    return {
      pdf: rewritten,
      originalSize,
      compressedSize: rewritten.length,
      savedBytes,
      percentage: Number(((savedBytes / originalSize) * 100).toFixed(1)),
      status: 'compressed',
      detail: null,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return base('failed', err instanceof Error ? err.message : String(err));
  }
}
