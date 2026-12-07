/**
 * Set the company DISPLAY name on the single company-settings document.
 *
 * This is the name the application shows and stamps onto each invoice as it is
 * issued. It deliberately does not touch the footer address line, the company
 * registration number, the bank details or the telephone number: those are
 * registered business details, and the footer line in particular is the legal
 * name disclosure a limited company must carry on its business documents.
 *
 * Drafts are not rewritten and do not need to be: a draft has no company
 * snapshot (one is taken at finalisation), so it already renders from these
 * live settings. Finalised invoices keep the snapshot they were issued with and
 * are never touched.
 *
 *   npm run set:company-name -- --name "Mobile Tyre Champions"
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

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const name = arg('name')?.trim();
  if (!name) {
    console.error('--name "Mobile Tyre Champions" is required.');
    process.exit(1);
  }

  const dryRun = arg('dry-run') !== undefined || process.argv.includes('--dry-run');
  const { assertMaintenanceScriptAllowed } = await import('../src/lib/write-guard');
  assertMaintenanceScriptAllowed('set-company-name', dryRun);

  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  await connectToDatabase();

  const { CompanySettings } = await import('@/models/CompanySettings');
  const { Invoice } = await import('@/models/Invoice');

  const before = await CompanySettings.findOne({ singleton: 'company' }).lean();
  console.log(`BEFORE  companyName = ${JSON.stringify(before?.companyName ?? null)}`);

  if (arg('dry-run') !== undefined || process.argv.includes('--dry-run')) {
    console.log(`AFTER   companyName = ${JSON.stringify(name)}  (dry run, nothing written)`);
    await disconnectFromDatabase();
    return;
  }

  const after = await CompanySettings.findOneAndUpdate(
    { singleton: 'company' },
    { $set: { companyName: name } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();

  console.log(`AFTER   companyName = ${JSON.stringify(after!.companyName)}`);
  console.log('');
  console.log(`  footer address line  ${after!.footerAddressLine}`);
  console.log('    (unchanged on purpose: it carries the full registered name,');
  console.log('     which a limited company must disclose on its invoices)');
  console.log(`  registration number  ${after!.companyRegistration} (unchanged)`);
  console.log('');

  // Report, but do not modify, what carries a company snapshot.
  const [drafts, snapshotted] = await Promise.all([
    Invoice.countDocuments({ status: 'draft' }),
    Invoice.countDocuments({ companyDetailsSnapshot: { $ne: null } }),
  ]);
  console.log(`  drafts                       ${drafts} — render from these live settings`);
  console.log(`  invoices with a snapshot     ${snapshotted} — keep the name they were issued with`);

  await disconnectFromDatabase();
}

main().catch((err) => {
  console.error(`set-company-name failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
