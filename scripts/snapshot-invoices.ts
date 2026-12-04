/**
 * Print a stable fingerprint of every invoice record, so a change made elsewhere
 * can be proved not to have touched them. Read-only.
 *
 *   npm run snapshot:invoices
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

async function main(): Promise<void> {
  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  await connectToDatabase();
  const { Invoice } = await import('@/models/Invoice');

  const invoices = await Invoice.find({}).sort({ createdAt: 1 }).lean();
  console.log(`invoices: ${invoices.length}`);
  for (const i of invoices) {
    // updatedAt is included on purpose: it is the field that would move if
    // anything wrote to the document.
    console.log(
      [
        `  _id=${String(i._id)}`,
        `number=${i.invoiceNumber ?? 'null'}`,
        `status=${i.status}`,
        `items=${i.items.length}`,
        `total=${i.totalAmountPence}`,
        `value=${i.totalValuePence}`,
        `tax=${i.totalTaxPence}`,
        `paid=${i.amountPaidPence}`,
        `balance=${i.balanceDuePence}`,
        `rule=${i.calculationRuleId}`,
        `engine=${i.calculationVersion}`,
        `updatedAt=${new Date(i.updatedAt).toISOString()}`,
      ].join('  '),
    );
  }

  const fingerprint = createHash('sha256')
    .update(JSON.stringify(invoices, Object.keys(invoices[0] ?? {}).sort()))
    .digest('hex');
  console.log(`fingerprint: ${fingerprint}`);

  await disconnectFromDatabase();
}

main().catch((err) => {
  console.error(`snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
