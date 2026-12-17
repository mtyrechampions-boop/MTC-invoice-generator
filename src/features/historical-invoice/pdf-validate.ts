import { PDFDocument } from 'pdf-lib';

/** Default 4 MB cap keeps single-file FormData uploads safely below Vercel's 4.5 MB body limit. */
export const DEFAULT_MAX_HISTORICAL_PDF_BYTES = 4 * 1024 * 1024;
export const MIN_HISTORICAL_PDF_BYTES = 64;

const ALLOWED_PDF_MIMES = new Set(['', 'application/pdf', 'application/x-pdf']);

export function getMaxHistoricalPdfBytes(): number {
  const raw = process.env.HISTORICAL_MAX_PDF_BYTES?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 50 * 1024 * 1024) {
      return parsed;
    }
  }
  return DEFAULT_MAX_HISTORICAL_PDF_BYTES;
}

/**
 * Strip path traversal segments, quotes, and control characters from an uploaded
 * filename so nothing reaching storage or Content-Disposition can break out.
 */
export function sanitiseOriginalFilename(filename: string): string {
  const base = filename
    .replace(/\\/g, '/')
    .split('/')
    .pop() ?? 'historical-invoice.pdf';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .replace(/\.\.+/g, '.')
    .trim()
    .slice(0, 200);
  if (!cleaned) return 'historical-invoice.pdf';
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

export type HistoricalPdfValidationResult =
  | { ok: true; pageCount: number; filename: string }
  | { ok: false; reason: string };

/**
 * Strict validation of an uploaded historical PDF: enforces MIME allowlist,
 * non-empty size bounds, `%PDF-` header signature, `%%EOF` trailer marker, and
 * full structural parse with `pdf-lib`.
 */
export async function validateHistoricalPdfUpload(input: {
  buffer: Buffer;
  filename: string;
  mimeType?: string;
  maxBytes?: number;
}): Promise<HistoricalPdfValidationResult> {
  const rawName = (input.filename ?? '').trim();
  if (!rawName) {
    return { ok: false, reason: 'Filename is required.' };
  }
  const safeName = sanitiseOriginalFilename(rawName);

  const mime = (input.mimeType ?? '').trim().toLowerCase();
  if (!ALLOWED_PDF_MIMES.has(mime)) {
    return {
      ok: false,
      reason: `Unsupported file type (${mime || 'unknown'}). Only PDF files are allowed.`,
    };
  }

  const maxBytes = input.maxBytes ?? getMaxHistoricalPdfBytes();
  const { buffer } = input;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, reason: 'The uploaded file is empty.' };
  }
  if (buffer.length < MIN_HISTORICAL_PDF_BYTES) {
    return {
      ok: false,
      reason: `File is too small (${buffer.length} bytes) to be a valid PDF.`,
    };
  }
  if (buffer.length > maxBytes) {
    return {
      ok: false,
      reason: `File exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }

  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return {
      ok: false,
      reason: 'File does not contain a valid %PDF- file signature.',
    };
  }

  const tail = buffer.subarray(Math.max(0, buffer.length - 4096)).toString('latin1');
  if (!tail.includes('%%EOF')) {
    return {
      ok: false,
      reason: 'PDF appears truncated or corrupted (missing %%EOF marker).',
    };
  }

  let pageCount = 0;
  try {
    const doc = await PDFDocument.load(buffer, { updateMetadata: false, ignoreEncryption: false });
    pageCount = doc.getPageCount();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: /encrypted/i.test(detail)
        ? 'Encrypted or password-protected PDFs cannot be processed automatically.'
        : `PDF file is corrupted or unreadable: ${detail}`,
    };
  }

  if (pageCount < 1) {
    return { ok: false, reason: 'PDF contains no pages.' };
  }

  return { ok: true, pageCount, filename: safeName };
}
