/**
 * Reconcile the Cloudinary invoice folder against the invoice records.
 *
 * Lists every asset under the invoice folder and marks each one REFERENCED (an
 * invoice record names it) or ORPHAN (no record does). An orphan in this folder
 * can only have come from a run against a throwaway database -- a smoke or
 * screenshot run that pointed at the real Cloudinary account -- because the
 * application never unlinks an asset without deleting it.
 *
 * It is READ-ONLY by default and prints what it would remove. Deleting requires
 * --confirm, and it will only ever delete an ORPHAN: a referenced asset is a
 * customer's invoice document and is never touched.
 *
 *   npm run reconcile:cloudinary
 *   npm run reconcile:cloudinary -- --confirm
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

const CONFIRM = process.argv.includes('--confirm');

async function main(): Promise<void> {
  const { CLOUDINARY_FOLDER, isCloudinaryConfigured, deleteInvoicePdf } = await import(
    '@/lib/cloudinary'
  );
  if (!isCloudinaryConfigured()) {
    console.log('Cloudinary is not configured, so there is nothing to reconcile.');
    return;
  }

  const { assertMaintenanceScriptAllowed } = await import('../src/lib/write-guard');
  assertMaintenanceScriptAllowed('reconcile-cloudinary', !CONFIRM);

  const { connectToDatabase } = await import('@/lib/db');
  const { Invoice } = await import('@/models/Invoice');
  await connectToDatabase();

  // Every record, including soft-deleted ones: a soft-deleted invoice may still
  // name an asset, and it is not an orphan.
  const records = await Invoice.find(
    {},
    { invoiceNumber: 1, status: 1, deletedAt: 1, 'pdfStorage.publicId': 1 },
  ).lean();

  const referenced = new Map<string, string>();
  for (const r of records as unknown as {
    invoiceNumber: number | null;
    status: string;
    deletedAt: Date | null;
    pdfStorage?: { publicId?: string | null };
  }[]) {
    const pid = r.pdfStorage?.publicId;
    if (pid) {
      referenced.set(
        pid,
        `#${r.invoiceNumber ?? '(draft)'} ${r.status}${r.deletedAt ? ' (soft-deleted)' : ''}`,
      );
    }
  }

  console.log(`database     : ${records.length} invoice record(s)`);
  console.log(`of which     : ${referenced.size} name a Cloudinary asset\n`);

  const sdk = (await import('cloudinary')).v2;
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
  }[];

  /**
   * For a referenced asset, also read it back the way the download endpoint
   * does and report the filename the browser would be given.
   *
   * This is the Part 1.6 check on real data: a pre-extension asset is still
   * named `invoice-1022-<id>` in Cloudinary, and the point of the fix is that
   * this no longer decides what the customer's file is called. The read path
   * below is the same `readInvoicePdf` the endpoint uses, so if it returns the
   * bytes and `pdfFilename` produces `MTC-Invoice-1022.pdf`, the download is
   * correct for that invoice. Reading is all it does.
   */
  const { readInvoicePdf } = await import('@/features/invoice/pdf-storage');
  const { pdfFilename } = await import('@/lib/utils');
  const byPublicId = new Map<
    string,
    { invoiceNumber: number | null; gridFsFileId: unknown }
  >();
  for (const r of records as unknown as {
    invoiceNumber: number | null;
    pdfFileId?: unknown;
    pdfStorage?: { publicId?: string | null };
  }[]) {
    if (r.pdfStorage?.publicId) {
      byPublicId.set(r.pdfStorage.publicId, {
        invoiceNumber: r.invoiceNumber,
        gridFsFileId: r.pdfFileId,
      });
    }
  }

  const orphans: typeof assets = [];
  console.log(`${CLOUDINARY_FOLDER}: ${assets.length} raw authenticated asset(s)\n`);
  for (const a of assets.sort((x, y) => x.created_at.localeCompare(y.created_at))) {
    const owner = referenced.get(a.public_id);
    if (owner) {
      console.log(`  REFERENCED  ${a.public_id}\n              ${owner}, ${a.bytes} bytes, ${a.created_at}`);
      const rec = byPublicId.get(a.public_id);
      try {
        const { pdf, from } = await readInvoicePdf({
          publicId: a.public_id,
          gridFsFileId: rec?.gridFsFileId as never,
        });
        const sig = pdf.subarray(0, 5).toString('latin1');
        const name = pdfFilename(rec?.invoiceNumber ?? 0);
        const ok = sig === '%PDF-' && name.toLowerCase().endsWith('.pdf');
        console.log(
          `              download: ${ok ? 'OK' : 'BROKEN'} -- ${pdf.length} bytes from ${from}, signature ${JSON.stringify(sig)}, served as "${name}"`,
        );
      } catch (e) {
        console.log(
          `              download: UNREADABLE -- ${e instanceof Error ? e.message : e}`,
        );
      }
    } else {
      orphans.push(a);
      console.log(`  ORPHAN      ${a.public_id}\n              no invoice record names it, ${a.bytes} bytes, ${a.created_at}`);
    }
  }

  console.log(`\n--- summary ---`);
  console.log(`  referenced : ${assets.length - orphans.length}`);
  console.log(`  orphaned   : ${orphans.length}`);

  if (orphans.length === 0) {
    console.log('\nNothing to remove.');
    return;
  }

  if (!CONFIRM) {
    console.log('\nDRY RUN. Re-run with --confirm to delete the orphans listed above.');
    console.log('Referenced assets are never touched, with or without --confirm.');
    return;
  }

  console.log('\n--- deleting orphans ---');
  for (const a of orphans) {
    // Belt and braces: re-check against the map immediately before the delete.
    if (referenced.has(a.public_id)) {
      console.log(`  SKIP   ${a.public_id} -- referenced`);
      continue;
    }
    const ok = await deleteInvoicePdf(a.public_id);
    console.log(`  ${ok ? 'DELETED' : 'FAILED '} ${a.public_id}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('FAILED:', e instanceof Error ? e.message : e);
    process.exit(1);
  });
