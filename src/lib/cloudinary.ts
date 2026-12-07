import 'server-only';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import { createHash } from 'node:crypto';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

/**
 * Cloudinary, as the store for issued invoice PDFs.
 *
 * Two decisions here are deliberate and worth stating, because both trade a
 * convenience for a property an invoice actually needs.
 *
 * ACCESS. Invoices carry customer names, addresses, vehicle registrations and
 * amounts. Cloudinary's default delivery is a public URL: anyone holding it can
 * read the file, forever, with no sign-in. That is the wrong default for a
 * financial document, so every asset is uploaded with `type: 'authenticated'`,
 * which makes the plain URL useless on its own. The application never hands a
 * Cloudinary URL to the browser either -- the existing authenticated endpoint
 * fetches the bytes server-side and streams them -- so the only way to a PDF is
 * still through a session that is allowed to have it, and every download is
 * still audited.
 *
 * RESOURCE TYPE. PDFs are uploaded as `raw`, not `image`. Cloudinary treats an
 * image-type PDF as something to rasterise and transform, and can re-encode it;
 * `raw` stores the exact bytes we generated and returns them unchanged. For a
 * document whose layout was measured to a fraction of a point against the
 * original Word file, byte-exactness is the point. The cost is that
 * Cloudinary-side thumbnails are not available -- the application does not use
 * them, because the preview is rendered from the same React template.
 */

/** Everything this application writes lives under here, and nothing else does. */
export const CLOUDINARY_FOLDER = 'mobiletyrechampions/invoices';

export class CloudinaryError extends Error {}

/** True when all three credentials are present, so callers can degrade cleanly. */
export function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME?.trim() &&
      process.env.CLOUDINARY_API_KEY?.trim() &&
      process.env.CLOUDINARY_API_SECRET?.trim(),
  );
}

let configured = false;

/**
 * Configure the SDK once, from the server environment only.
 *
 * None of these are NEXT_PUBLIC_, so none of them can reach the browser bundle.
 * The secret is never logged, never returned from a route, and never included in
 * an error message.
 */
function client() {
  if (!isCloudinaryConfigured()) {
    throw new CloudinaryError(
      'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
    );
  }
  if (!configured) {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME!.trim(),
      api_key: process.env.CLOUDINARY_API_KEY!.trim(),
      api_secret: process.env.CLOUDINARY_API_SECRET!.trim(),
      secure: true,
    });
    configured = true;
  }
  return cloudinary;
}

/** Reset between tests, where the environment is stubbed per case. */
export function resetCloudinaryConfigForTests(): void {
  configured = false;
}

/**
 * The public id for an invoice's PDF, extension included.
 *
 * THE EXTENSION IS NOT COSMETIC. For a `raw` asset Cloudinary treats the public
 * id as the whole filename: there is no separate format field to fall back on.
 * Measured against the live account, the difference is exactly this:
 *
 *   public id without .pdf   Content-Type: application/octet-stream
 *                            Content-Disposition: ... filename="invoice-1022-6b12..."
 *
 *   public id with .pdf      Content-Type: application/pdf
 *                            Content-Disposition: ... filename="....pdf"
 *
 * So an id without the extension is what produced the extensionless download
 * that Windows could not open. The bytes were always a valid PDF — only the
 * labelling was wrong, which is why "just rename the file" would have hidden the
 * cause rather than fixed it.
 *
 * Built here from values the server already holds, never from anything a client
 * sent. Both parts are constrained to characters that cannot escape the folder:
 * a public id containing `../` would otherwise be a path-traversal primitive
 * against the whole Cloudinary account.
 */
export function invoicePublicId(invoiceNumber: number, invoiceId: string, revision = 1): string {
  if (!Number.isInteger(invoiceNumber) || invoiceNumber <= 0) {
    throw new CloudinaryError('An invoice number is required to name the stored PDF.');
  }
  if (!/^[a-f0-9]{24}$/i.test(invoiceId)) {
    throw new CloudinaryError('An invoice id is required to name the stored PDF.');
  }
  if (!Number.isInteger(revision) || revision < 1) {
    throw new CloudinaryError('A PDF revision must be a positive whole number.');
  }
  const base = `${CLOUDINARY_FOLDER}/invoice-${invoiceNumber}-${invoiceId.toLowerCase()}`;
  // A regenerated PDF gets its own asset rather than overwriting the one that
  // was already sent to a customer. See uploadInvoicePdf.
  return revision > 1 ? `${base}-r${revision}.pdf` : `${base}.pdf`;
}

/**
 * Refuse any public id that is not one of ours.
 *
 * Deletion takes its id from the invoice record, not from the caller, so this is
 * belt and braces -- but it is the check that means a bug upstream cannot turn
 * into "delete an arbitrary asset from the account".
 *
 * `.pdf` is optional on purpose. Assets uploaded before the extension fix have
 * no extension, and they are still real invoices that must stay downloadable and
 * deletable. Accepting both shapes is what makes the fix additive rather than a
 * migration — see docs/OPEN-QUESTIONS.md item 7.
 */
export function assertOwnedPublicId(publicId: string): void {
  const expected = new RegExp(
    `^${CLOUDINARY_FOLDER}/invoice-\\d+-[a-f0-9]{24}(-r\\d+)?(\\.pdf)?$`,
  );
  if (!expected.test(publicId)) {
    throw new CloudinaryError('Refusing to act on a public id this application did not create.');
  }
}

/** True for an asset stored before the extension fix. */
export function isLegacyPublicId(publicId: string): boolean {
  assertOwnedPublicId(publicId);
  return !publicId.toLowerCase().endsWith('.pdf');
}

export interface CloudinaryUpload {
  secureUrl: string;
  publicId: string;
  resourceType: string;
  format: string;
  bytes: number;
  etag: string | null;
  version: number | null;
}

/**
 * Upload a PDF and confirm the stored bytes are the bytes we sent.
 *
 * `overwrite: false` is not a precaution, it is the model: every PDF this
 * application stores gets an id no other PDF uses, including a regenerated one
 * (invoicePublicId appends the revision). So an upload can never replace an
 * existing asset, which means a regeneration cannot destroy the document a
 * customer was already sent, and a failed regeneration cannot leave an invoice
 * pointing at bytes that were overwritten half way through.
 *
 * The returned byte count and etag are checked against the buffer, so a
 * truncated or re-encoded upload is an error here rather than a corrupt
 * download later.
 */
export async function uploadInvoicePdf(
  publicId: string,
  pdf: Buffer,
  context: Record<string, string | number>,
): Promise<CloudinaryUpload> {
  assertProductionWritesAllowed('cloudinary:upload-pdf');
  assertOwnedPublicId(publicId);

  const api = client();
  const response = await new Promise<UploadApiResponse>((resolve, reject) => {
    const stream = api.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: 'raw',
        // Not publicly readable: a bare delivery URL will not serve this.
        type: 'authenticated',
        overwrite: false,
        invalidate: false,
        // Signed upload: the SDK signs with the API secret. Never unsigned.
        context,
        tags: ['mtc-invoice'],
      },
      (error, result) => {
        if (error || !result) {
          reject(new CloudinaryError(error?.message ?? 'Cloudinary did not return a result.'));
          return;
        }
        resolve(result);
      },
    );
    stream.end(pdf);
  });

  if (typeof response.bytes === 'number' && response.bytes !== pdf.length) {
    throw new CloudinaryError(
      `Cloudinary stored ${response.bytes} bytes but ${pdf.length} were sent.`,
    );
  }

  // Cloudinary's etag is the MD5 of the stored bytes. Comparing it proves the
  // round trip, which a byte count alone does not.
  const expectedEtag = createHash('md5').update(pdf).digest('hex');
  if (response.etag && response.etag !== expectedEtag) {
    throw new CloudinaryError('Cloudinary stored different bytes from the ones sent.');
  }

  return {
    secureUrl: response.secure_url,
    publicId: response.public_id,
    resourceType: response.resource_type ?? 'raw',
    format: 'pdf',
    bytes: response.bytes ?? pdf.length,
    etag: response.etag ?? null,
    version: response.version ?? null,
  };
}

/**
 * A short-lived signed URL for an authenticated asset.
 *
 * Used only server-side, to fetch the bytes back. It is never sent to a browser:
 * a URL that works without a session is a URL that can be forwarded, logged by a
 * proxy, or pasted into a ticket.
 */
export function signedInvoicePdfUrl(publicId: string, ttlSeconds = 120): string {
  assertOwnedPublicId(publicId);
  return client().utils.private_download_url(publicId, 'pdf', {
    resource_type: 'raw',
    type: 'authenticated',
    expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
}

/** Fetch a stored PDF back. Returns null when the asset is gone. */
export async function downloadInvoicePdf(publicId: string): Promise<Buffer | null> {
  const url = signedInvoicePdfUrl(publicId);
  const response = await fetch(url, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) {
    // The URL carries a signature, so it is deliberately not in the message.
    throw new CloudinaryError(`Cloudinary returned ${response.status} for a stored invoice PDF.`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** Delete one of our assets. Returns false when it was already absent. */
export async function deleteInvoicePdf(publicId: string): Promise<boolean> {
  assertProductionWritesAllowed('cloudinary:delete-pdf');
  assertOwnedPublicId(publicId);
  const result = await client().uploader.destroy(publicId, {
    resource_type: 'raw',
    type: 'authenticated',
    invalidate: true,
  });
  if (result.result === 'ok') return true;
  if (result.result === 'not found') return false;
  throw new CloudinaryError(`Cloudinary refused to delete the asset: ${result.result}`);
}
