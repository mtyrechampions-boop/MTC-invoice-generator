/**
 * Give pre-fix invoice PDFs a .pdf-labelled copy in Cloudinary.
 *
 * WHY. An asset whose public id has no extension is served by Cloudinary as
 * application/octet-stream with an extensionless filename. Downloads through the
 * application are unaffected — it names the file itself — but a download taken
 * straight from the Media Library or a direct URL produces a file Windows cannot
 * open. This brings old assets up to the same labelling as new ones.
 *
 * HOW, AND WHY NOT RENAME. Cloudinary's rename API would be tidier, and it moves
 * the asset: the old public id stops existing. These are issued invoices, so
 * instead this re-uploads the same bytes under the new id and leaves the
 * original exactly where it is. Nothing is renamed, overwritten or deleted. The
 * cost is a duplicate copy of a ~260 KB file per invoice, which is the right
 * price for not mutating a financial record's storage in place.
 *
 * ORDER. For each invoice: fetch the existing bytes, verify them, upload under
 * the new id, verify the upload, re-read it, and only then update MongoDB. If
 * anything fails, the invoice keeps pointing at the asset it already had and the
 * next run can try again.
 *
 * DRY RUN BY DEFAULT.
 *
 *   npm run migrate:pdf-extensions              # report what it would do
 *   npm run migrate:pdf-extensions -- --confirm # actually do it
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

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

const confirm = process.argv.includes('--confirm');

async function main(): Promise<void> {
  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  const { Invoice } = await import('@/models/Invoice');
  const {
    isCloudinaryConfigured, isLegacyPublicId, invoicePublicId,
    downloadInvoicePdf, uploadInvoicePdf,
  } = await import('@/lib/cloudinary');

  if (!isCloudinaryConfigured()) {
    console.log('Cloudinary is not configured, so there is nothing to migrate.');
    return;
  }

  const { assertMaintenanceScriptAllowed } = await import('../src/lib/write-guard');
  assertMaintenanceScriptAllowed('migrate-pdf-extensions', !confirm);

  await connectToDatabase();

  const candidates = await Invoice.find({
    'pdfStorage.publicId': { $ne: null },
  }).select('invoiceNumber status pdfStorage pdfFileId');

  const legacy = candidates.filter((invoice) => {
    const publicId = invoice.pdfStorage?.publicId;
    if (!publicId) return false;
    try {
      return isLegacyPublicId(publicId);
    } catch {
      return false;
    }
  });

  console.log(
    `${candidates.length} invoice(s) have a stored Cloudinary PDF; ` +
      `${legacy.length} predate the .pdf extension fix.\n`,
  );

  if (legacy.length === 0) {
    console.log('Nothing to do.');
    await disconnectFromDatabase();
    return;
  }

  if (!confirm) {
    for (const invoice of legacy) {
      console.log(`  would copy invoice #${invoice.invoiceNumber}`);
      console.log(`    from : ${invoice.pdfStorage!.publicId}`);
      console.log(`    to   : ${invoicePublicId(invoice.invoiceNumber ?? 0, String(invoice._id))}`);
    }
    console.log('\nDry run. Nothing was changed. Re-run with --confirm to proceed.');
    await disconnectFromDatabase();
    return;
  }

  let done = 0;
  let failed = 0;

  for (const invoice of legacy) {
    const oldPublicId = invoice.pdfStorage!.publicId!;
    const label = `invoice #${invoice.invoiceNumber}`;
    try {
      const existing = await downloadInvoicePdf(oldPublicId);
      if (!existing) throw new Error('the existing asset could not be fetched');
      if (existing.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new Error('the existing asset is not a PDF');
      }
      const expectedMd5 = createHash('md5').update(existing).digest('hex');

      const newPublicId = invoicePublicId(invoice.invoiceNumber ?? 0, String(invoice._id));
      if (newPublicId === oldPublicId) throw new Error('the new id matches the old one');

      // uploadInvoicePdf verifies the byte count and the etag for us.
      const upload = await uploadInvoicePdf(newPublicId, existing, {
        invoice_number: invoice.invoiceNumber ?? 0,
        invoice_id: String(invoice._id),
        migrated_from: oldPublicId,
      });

      // Read it back before trusting it with the invoice's only pointer.
      const readBack = await downloadInvoicePdf(newPublicId);
      if (!readBack) throw new Error('the new asset could not be fetched back');
      if (createHash('md5').update(readBack).digest('hex') !== expectedMd5) {
        throw new Error('the new asset does not match the original bytes');
      }

      invoice.set({
        'pdfStorage.publicId': upload.publicId,
        'pdfStorage.secureUrl': upload.secureUrl,
        'pdfStorage.etag': upload.etag,
      });
      await invoice.save();

      console.log(`  OK   ${label}: now points at ${upload.publicId}`);
      console.log(`       the original ${oldPublicId} was left in place`);
      done += 1;
    } catch (err) {
      console.log(`  FAIL ${label}: ${err instanceof Error ? err.message : String(err)}`);
      console.log(`       it still points at ${oldPublicId}, so nothing was lost`);
      failed += 1;
    }
  }

  console.log(`\n${done} migrated, ${failed} failed. No asset was renamed, overwritten or deleted.`);
  if (failed > 0) process.exitCode = 1;
  await disconnectFromDatabase();
}

main().catch((err) => {
  console.error('migration failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
