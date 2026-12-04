/**
 * Live verification of the Cloudinary PDF integration.
 *
 * This answers one question: does the code that stores issued invoice PDFs
 * actually work against the real Cloudinary account? The test suite drives an
 * in-memory double of the SDK, which proves the logic and the failure paths but
 * cannot prove the service accepts these calls. See docs/OPEN-QUESTIONS.md
 * item 6.
 *
 * WHAT IT TOUCHES. It uploads two small test PDFs, reads them back, and deletes
 * them. It creates no invoice, reads no customer record, and connects to no
 * database. It deletes only the two public ids it created itself, and it checks
 * each id against what it generated before asking Cloudinary to remove it.
 *
 * WHAT IT NEVER PRINTS. No credential, no signed URL, no API response verbatim.
 * Signed URLs carry an authentication signature in the query string, so the
 * script reports whether a fetch succeeded rather than the URL it fetched.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/verify-cloudinary.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

/** Load .env.local without adding a dotenv dependency. */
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

const results: { label: string; ok: boolean; detail: string }[] = [];

function record(label: string, ok: boolean, detail: string): void {
  results.push({ label, ok, detail });
  // eslint-disable-next-line no-console
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` -- ${detail}` : ''}`);
}

async function main(): Promise<void> {
  // -----------------------------------------------------------------------
  // 1. Configuration audit. Presence and shape only; never a value.
  // -----------------------------------------------------------------------
  console.log('--- configuration ---');

  const required = [
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET',
  ] as const;

  let configComplete = true;
  for (const key of required) {
    const value = process.env[key]?.trim() ?? '';
    const ok = value.length > 0;
    if (!ok) configComplete = false;
    record(
      `${key} is readable by the backend`,
      ok,
      ok ? `set, ${value.length} characters` : 'missing or empty',
    );
  }

  // A NEXT_PUBLIC_ copy would be compiled into the browser bundle.
  const exposed = Object.keys(process.env).filter(
    (key) => key.startsWith('NEXT_PUBLIC_') && key.toUpperCase().includes('CLOUDINARY'),
  );
  record(
    'no NEXT_PUBLIC_ copy of a Cloudinary variable exists',
    exposed.length === 0,
    exposed.length === 0 ? 'none' : `found ${exposed.join(', ')}`,
  );

  const { isCloudinaryConfigured, CLOUDINARY_FOLDER, invoicePublicId, assertOwnedPublicId,
    uploadInvoicePdf, downloadInvoicePdf, deleteInvoicePdf } = await import('@/lib/cloudinary');

  record(
    'the integration reports itself configured',
    isCloudinaryConfigured() === configComplete && configComplete,
    `isCloudinaryConfigured() === ${isCloudinaryConfigured()}`,
  );

  if (!configComplete) {
    console.log('\nConfiguration is incomplete, so no upload was attempted.');
    process.exitCode = 1;
    return;
  }

  // -----------------------------------------------------------------------
  // 2. The test document. One A4 page, one line of text, nothing else.
  // -----------------------------------------------------------------------
  console.log('\n--- test document ---');

  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const { PAGE } = await import('@/features/invoice/template-geometry');

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([PAGE.width, PAGE.height]);
  page.drawText('Mobile Tyre Champions - Cloudinary Upload Test', {
    x: PAGE.marginLeft,
    y: PAGE.height - 120,
    size: 14,
    font,
  });
  const testPdf = Buffer.from(await doc.save({ useObjectStreams: true }));
  const testPdfMd5 = createHash('md5').update(testPdf).digest('hex');

  record(
    'a test PDF was produced',
    testPdf.subarray(0, 5).toString('latin1') === '%PDF-',
    `${testPdf.length} bytes, one A4 page (${PAGE.width} x ${PAGE.height} pt)`,
  );

  // The application's own validator, for information. A real invoice is ~260 KB;
  // this document is deliberately tiny, so the minimum-size guard rejects it.
  // That is the guard working, not a fault, and it is reported rather than hidden.
  const { validatePdf } = await import('@/features/invoice/pdf-compress');
  const verdict = await validatePdf(testPdf);
  console.log(
    `INFO  the invoice validator ${verdict.ok ? 'accepts' : 'rejects'} this test document` +
      (verdict.ok ? '' : ` -- ${verdict.reason} (expected: it is not an invoice)`),
  );

  // -----------------------------------------------------------------------
  // 3. Upload through the real integration, unchanged.
  //
  // This is the path a finalised invoice takes. The public id is built by the
  // application's own function; invoice number 9999 and a random object id
  // ensure it cannot collide with a real invoice's asset.
  // -----------------------------------------------------------------------
  console.log('\n--- upload through the production code path ---');

  const syntheticInvoiceId = randomBytes(12).toString('hex');
  const productionPublicId = invoicePublicId(9999, syntheticInvoiceId);
  const created: string[] = [];

  let uploadOk = false;
  try {
    const upload = await uploadInvoicePdf(productionPublicId, testPdf, {
      purpose: 'integration-verification',
      created_by: 'scripts/verify-cloudinary.ts',
    });
    created.push(upload.publicId);
    uploadOk = true;

    record('upload accepted by Cloudinary', true, `public id ${upload.publicId}`);
    record(
      'secure URL returned over HTTPS',
      upload.secureUrl.startsWith('https://'),
      `${upload.secureUrl.length} characters, https`,
    );
    record('resource type is raw', upload.resourceType === 'raw', upload.resourceType);
    record('format recorded as pdf', upload.format === 'pdf', upload.format);
    // The whole extensionless-download fix, checked at the source.
    record(
      'public id ends in .pdf',
      upload.publicId.toLowerCase().endsWith('.pdf'),
      upload.publicId.slice(-4),
    );
    record(
      'the delivery URL ends in .pdf',
      upload.secureUrl.toLowerCase().split('?')[0].endsWith('.pdf'),
      'secure_url path ends .pdf',
    );
    record(
      'stored size matches the bytes sent',
      upload.bytes === testPdf.length,
      `${upload.bytes} bytes stored, ${testPdf.length} sent`,
    );
    record(
      'etag is the MD5 of the bytes sent',
      upload.etag === testPdfMd5,
      upload.etag ? 'etag matches' : 'no etag returned',
    );
  } catch (err) {
    record(
      'upload accepted by Cloudinary',
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // -----------------------------------------------------------------------
  // 4. Retrieval, and the privacy property the whole design rests on.
  // -----------------------------------------------------------------------
  if (uploadOk) {
    console.log('\n--- retrieval ---');
    try {
      const fetched = await downloadInvoicePdf(productionPublicId);
      record(
        'the stored PDF can be fetched back',
        fetched !== null,
        fetched ? `${fetched.length} bytes` : 'Cloudinary returned 404',
      );
      if (fetched) {
        record(
          'the bytes come back byte-for-byte identical',
          fetched.equals(testPdf),
          createHash('md5').update(fetched).digest('hex') === testPdfMd5
            ? 'MD5 matches'
            : 'MD5 DIFFERS -- Cloudinary re-encoded the file',
        );
      }
    } catch (err) {
      record(
        'the stored PDF can be fetched back',
        false,
        err instanceof Error ? err.message : String(err),
      );
    }

    // Cloudinary's own labelling of the asset. This is what a download straight
    // from the Media Library or a direct URL gets, and it is what was wrong
    // before: an id without .pdf is served as application/octet-stream with an
    // extensionless filename, which is the file Windows could not open.
    try {
      const { v2: probe } = await import('cloudinary');
      probe.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME!.trim(),
        api_key: process.env.CLOUDINARY_API_KEY!.trim(),
        api_secret: process.env.CLOUDINARY_API_SECRET!.trim(),
        secure: true,
      });
      const signed = probe.utils.private_download_url(productionPublicId, 'pdf', {
        resource_type: 'raw',
        type: 'authenticated',
        expires_at: Math.floor(Date.now() / 1000) + 120,
      });
      const headers = await fetch(signed, { cache: 'no-store' });
      const contentType = headers.headers.get('content-type') ?? '';
      const disposition = headers.headers.get('content-disposition') ?? '';
      record(
        'Cloudinary serves it as application/pdf',
        contentType.includes('application/pdf'),
        contentType || 'no content-type',
      );
      record(
        'Cloudinary names the file with a .pdf extension',
        /filename="[^"]*\.pdf"/i.test(disposition),
        disposition || 'no content-disposition',
      );
      void (await headers.arrayBuffer());
    } catch (err) {
      record(
        'Cloudinary serves it as application/pdf',
        false,
        err instanceof Error ? err.message : String(err),
      );
    }

    // The unsigned delivery URL must NOT serve the file. If it does, every
    // invoice URL is readable by anyone who sees it, and the access model is
    // broken regardless of what the application does.
    const unsigned =
      `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME!.trim()}` +
      `/raw/authenticated/${productionPublicId}`;
    try {
      const response = await fetch(unsigned, { cache: 'no-store' });
      record(
        'the unsigned public URL refuses to serve the PDF',
        !response.ok,
        `HTTP ${response.status}`,
      );
    } catch (err) {
      record(
        'the unsigned public URL refuses to serve the PDF',
        true,
        `request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // -----------------------------------------------------------------------
  // 5. The requested test subfolder, and presence in the account.
  //
  // The integration's own guard refuses any public id outside
  // <folder>/invoice-<number>-<id>, so the requested
  // mobiletyrechampions/invoices/test/... path cannot go through
  // uploadInvoicePdf. Weakening that guard to make a test pass would remove the
  // control that stops an arbitrary id reaching a delete call, so instead this
  // uses the SDK directly with the same options the integration uses.
  // -----------------------------------------------------------------------
  console.log('\n--- requested test subfolder, and Media Library presence ---');

  const testFolder = `${CLOUDINARY_FOLDER}/test`;
  const testPublicId = `${testFolder}/upload-check-${Date.now()}-${randomBytes(4).toString('hex')}`;

  let guardRefused = false;
  try {
    assertOwnedPublicId(testPublicId);
  } catch {
    guardRefused = true;
  }
  record(
    'the integration guard refuses an id outside the invoice pattern',
    guardRefused,
    `${testPublicId.replace(/-\d+-[a-f0-9]+$/, '-<unique>')} rejected, as designed`,
  );

  const { v2: sdk } = await import('cloudinary');
  sdk.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME!.trim(),
    api_key: process.env.CLOUDINARY_API_KEY!.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET!.trim(),
    secure: true,
  });

  let testFolderOk = false;
  try {
    const response = await new Promise<Record<string, unknown>>((done, reject) => {
      const stream = sdk.uploader.upload_stream(
        {
          public_id: testPublicId,
          resource_type: 'raw',
          type: 'authenticated',
          overwrite: false,
          invalidate: false,
          tags: ['mtc-verification'],
        },
        (error, result) => {
          if (error || !result) {
            reject(new Error(error?.message ?? 'no result'));
            return;
          }
          done(result as unknown as Record<string, unknown>);
        },
      );
      stream.end(testPdf);
    });
    created.push(String(response.public_id));
    testFolderOk = true;
    record(
      `upload to ${testFolder} succeeded`,
      true,
      `${response.bytes} bytes, resource_type ${response.resource_type}`,
    );
  } catch (err) {
    record(
      `upload to ${testFolder} succeeded`,
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // Presence in the account, via the Admin API. This is what can be checked
  // from here; the Media Library web interface cannot be observed by a script,
  // so this is reported as an Admin API confirmation and nothing more.
  for (const publicId of created) {
    try {
      const resource = await sdk.api.resource(publicId, {
        resource_type: 'raw',
        type: 'authenticated',
      });
      record(
        'the asset is present in the account (Admin API)',
        true,
        `${publicId} -- ${resource.bytes} bytes, created ${resource.created_at}`,
      );
    } catch (err) {
      record(
        'the asset is present in the account (Admin API)',
        false,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // What else is in the invoice folder, so the report can state plainly that
  // nothing pre-existing was touched.
  try {
    const listing = await sdk.api.resources({
      type: 'authenticated',
      resource_type: 'raw',
      prefix: CLOUDINARY_FOLDER,
      max_results: 500,
    });
    const all = (listing.resources ?? []) as { public_id: string }[];
    const preExisting = all.filter((item) => !created.includes(item.public_id));
    console.log(
      `INFO  ${CLOUDINARY_FOLDER} holds ${all.length} raw authenticated asset(s): ` +
        `${created.length} created by this test, ${preExisting.length} pre-existing ` +
        '(none of which this script touches)',
    );
  } catch (err) {
    console.log(
      `INFO  could not list the folder: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // -----------------------------------------------------------------------
  // 6. Cleanup. Only the ids this script created.
  // -----------------------------------------------------------------------
  console.log('\n--- cleanup ---');

  for (const publicId of created) {
    const isOurs =
      publicId === productionPublicId || publicId === testPublicId;
    if (!isOurs) {
      record('refusing to delete an id this script did not create', false, publicId);
      continue;
    }
    try {
      if (publicId === productionPublicId) {
        // Through the integration, which re-checks the id before deleting.
        const removed = await deleteInvoicePdf(publicId);
        record('deleted via the integration', removed, publicId);
      } else {
        const result = await sdk.uploader.destroy(publicId, {
          resource_type: 'raw',
          type: 'authenticated',
          invalidate: true,
        });
        record('deleted the test-subfolder asset', result.result === 'ok', `${publicId} -- ${result.result}`);
      }
    } catch (err) {
      record('deleted', false, `${publicId} -- ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // And confirm they are actually gone, rather than assuming the call worked.
  for (const publicId of created) {
    try {
      await sdk.api.resource(publicId, { resource_type: 'raw', type: 'authenticated' });
      record('the test asset is gone', false, `${publicId} still exists`);
    } catch {
      record('the test asset is gone', true, publicId);
    }
  }

  void testFolderOk;

  // -----------------------------------------------------------------------
  console.log('\n--- summary ---');
  const failures = results.filter((entry) => !entry.ok);
  console.log(`${results.length - failures.length}/${results.length} checks passed`);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.log(`  FAILED: ${failure.label} -- ${failure.detail}`);
    }
    process.exitCode = 1;
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('verify-cloudinary failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
