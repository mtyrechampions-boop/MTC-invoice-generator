/**
 * Read-only audit of the invoice PDFs already stored in Cloudinary.
 *
 * Lists every asset under the invoice folder and reports whether it is labelled
 * as a PDF, so assets uploaded before the extension fix can be identified. It
 * fetches each one to confirm it is still retrievable and still begins with a
 * PDF signature.
 *
 * IT WRITES NOTHING. No upload, no overwrite, no delete, no rename. Existing
 * invoice documents are financial records; this script only looks at them.
 *
 *   npm run audit:cloudinary
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadEnvFile(file: string): void {
  let text: string;
  try {
    text = readFileSync(resolve(process.cwd(), file), 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile('.env.local');

async function main(): Promise<void> {
  const { CLOUDINARY_FOLDER, isCloudinaryConfigured, assertOwnedPublicId, isLegacyPublicId,
    downloadInvoicePdf } = await import('@/lib/cloudinary');

  if (!isCloudinaryConfigured()) {
    console.log('Cloudinary is not configured, so there is nothing to audit.');
    return;
  }

  const { v2: sdk } = await import('cloudinary');
  sdk.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME!.trim(),
    api_key: process.env.CLOUDINARY_API_KEY!.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET!.trim(),
    secure: true,
  });

  const listing = await sdk.api.resources({
    type: 'authenticated',
    resource_type: 'raw',
    prefix: CLOUDINARY_FOLDER,
    max_results: 500,
  });

  const assets = (listing.resources ?? []) as {
    public_id: string;
    bytes: number;
    created_at: string;
    secure_url: string;
  }[];

  console.log(`${CLOUDINARY_FOLDER}: ${assets.length} raw authenticated asset(s)\n`);

  let legacy = 0;
  let unreadable = 0;

  for (const asset of assets) {
    const id = asset.public_id;
    let owned = true;
    try {
      assertOwnedPublicId(id);
    } catch {
      owned = false;
    }

    const isLegacy = owned ? isLegacyPublicId(id) : false;
    if (isLegacy) legacy += 1;

    // Can it still be fetched, and is it still a PDF?
    let state = 'not checked (not one of ours)';
    if (owned) {
      try {
        const bytes = await downloadInvoicePdf(id);
        if (!bytes) {
          state = 'MISSING -- Cloudinary returned 404';
          unreadable += 1;
        } else if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
          state = `NOT A PDF -- starts ${JSON.stringify(bytes.subarray(0, 5).toString('latin1'))}`;
          unreadable += 1;
        } else {
          state = `readable, ${bytes.length} bytes, valid %PDF- signature`;
        }
      } catch (err) {
        state = `fetch failed -- ${err instanceof Error ? err.message : String(err)}`;
        unreadable += 1;
      }
    }

    console.log(`  ${id}`);
    console.log(`    created   : ${asset.created_at}`);
    console.log(`    stored    : ${asset.bytes} bytes`);
    console.log(`    ours      : ${owned ? 'yes' : 'NO -- not created by this application'}`);
    console.log(`    labelling : ${isLegacy ? 'LEGACY, no .pdf extension' : owned ? '.pdf extension present' : 'n/a'}`);
    console.log(`    retrieval : ${state}`);
    console.log('');
  }

  console.log('--- summary ---');
  console.log(`  total            : ${assets.length}`);
  console.log(`  pre-extension    : ${legacy}`);
  console.log(`  unreadable       : ${unreadable}`);
  if (legacy > 0) {
    console.log('');
    console.log('  The pre-extension assets download correctly through the application, which');
    console.log('  names the file itself (MTC-Invoice-<number>.pdf). What they do NOT do is');
    console.log('  download correctly straight from the Cloudinary Media Library or a direct');
    console.log('  URL: there, Cloudinary labels them application/octet-stream with no');
    console.log('  extension. Nothing has been renamed or re-uploaded, because overwriting an');
    console.log('  issued invoice document is not a safe thing to do silently.');
  }
  if (unreadable > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('audit failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
