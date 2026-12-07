import fs from 'node:fs';
import path from 'node:path';
import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { assertMaintenanceScriptAllowed } from '@/lib/write-guard';
import { backfillInvoicePdfRevisions } from '@/features/invoice/pdf-revisions';

function loadEnvFile(filename: string) {
  const full = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(full)) return;
  for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

async function main() {
  loadEnvFile('.env.local');
  loadEnvFile('.env.development.local');

  const apply = process.argv.includes('--apply');
  const isDryRun = !apply;

  assertMaintenanceScriptAllowed('backfill-pdf-revisions', isDryRun);
  await connectToDatabase();

  try {
    const result = await backfillInvoicePdfRevisions({ dryRun: isDryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await disconnectFromDatabase();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
