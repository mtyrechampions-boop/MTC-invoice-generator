/**
 * Walk the draft-editor route's guard chain for a given invoice id, against the
 * configured database, and report what the page would do.
 *
 * This exists because of a reported 404 on
 * /invoices/<id>/edit. The cause was a stale link -- the listing pointed at
 * /invoices/... instead of /dashboard/invoices/... -- so the page was never
 * reached. The page itself was fine, but "the page is fine" is a claim worth
 * checking against the actual record rather than by reading the code, which is
 * what this does: the same checks, in the same order, on the same data.
 *
 * It is read-only. It opens no session, writes nothing, and touches no invoice.
 *
 *   npm run check:draft -- 6b12380363d4695641bbe31a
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
  const id = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!id) {
    console.error('Usage: npm run check:draft -- <invoiceId>');
    process.exit(1);
  }

  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  const { objectId } = await import('@/lib/validation');
  await connectToDatabase();

  const { Invoice } = await import('@/models/Invoice');
  const { User } = await import('@/models/User');
  const { canEditDraft } = await import('@/lib/permissions');
  const { formatGBP, formatAmount, formatQuantity } = await import('@/lib/money');

  console.log(`Checking /dashboard/invoices/${id}/edit`);
  console.log('');

  // 1. The page validates the id before it touches the database, so a hand-typed
  //    URL cannot reach a query.
  const validId = objectId.safeParse(id).success;
  console.log(`  1. id is a valid ObjectId        ${validId ? 'yes' : 'NO -> 404'}`);
  if (!validId) {
    await disconnectFromDatabase();
    process.exit(1);
  }

  // 2. The record must exist.
  const invoice = await Invoice.findById(id).lean();
  console.log(`  2. record exists                 ${invoice ? 'yes' : 'NO -> 404'}`);
  if (!invoice) {
    const total = await Invoice.countDocuments({});
    console.log('');
    console.log(`     The database holds ${total} invoice(s). Ids present:`);
    for (const row of await Invoice.find({}).select('_id status invoiceNumber').lean()) {
      console.log(`       ${String(row._id)}  ${row.status}  ${row.invoiceNumber ?? 'no number'}`);
    }
    await disconnectFromDatabase();
    process.exit(1);
  }

  // 3. A finalised invoice is immutable: the editor redirects to the read-only
  //    view rather than offering a Save the API would refuse.
  console.log(
    `  3. status                        ${invoice.status}${invoice.status === 'draft' ? '' : ` -> redirects to /dashboard/invoices/${id}`}`,
  );

  // 4. Another employee's draft is refused, so the answer depends on who asks.
  const users = await User.find({}).select('name email role').lean();
  console.log('  4. who may edit it:');
  for (const u of users) {
    const may = canEditDraft(
      { id: String(u._id), name: u.name, email: u.email, role: u.role } as never,
      String(invoice.createdBy),
    );
    console.log(`       ${may ? 'yes' : 'no '}  ${u.email} (${u.role})`);
  }

  // 5. What the editor would be populated with -- the point of the exercise is
  //    that the saved values actually arrive in the form.
  console.log('');
  console.log('  Fields the editor would load:');
  console.log(`    invoice date       ${new Date(invoice.invoiceDate).toISOString().slice(0, 10)}`);
  console.log(`    registration       ${invoice.vehicleDetails?.registrationNumber || '(empty)'}`);
  console.log(`    vehicle model      ${invoice.vehicleDetails?.vehicleModel || '(empty)'}`);
  console.log(`    colour             ${invoice.vehicleDetails?.colour || '(empty)'}`);
  console.log(`    customer           ${invoice.customerDetails?.name || '(empty)'}`);
  console.log(
    `    address            ${(invoice.customerDetails?.address || '(empty)').replace(/\n/g, ' / ')}`,
  );
  console.log(`    amount paid        ${formatAmount(invoice.amountPaidPence ?? 0)}`);
  console.log(`    lines              ${invoice.items?.length ?? 0}`);
  for (const [i, item] of (invoice.items ?? []).entries()) {
    console.log(
      `      ${i + 1}. part=${item.partNumber || '-'} desc=${item.description || '-'} qty=${formatQuantity(item.quantity ?? '0')} price=${formatAmount(item.pricePence ?? 0)} value=${formatGBP(item.valuePence ?? 0)} gross=${formatGBP(item.grossPence ?? 0)}`,
    );
  }
  console.log(`    total              ${formatGBP(invoice.totalAmountPence ?? 0)}`);
  console.log(`    balance due        ${formatGBP(invoice.balanceDuePence ?? 0)}`);
  console.log(`    last updated       ${new Date(invoice.updatedAt).toISOString()}`);

  console.log('');
  console.log(
    invoice.status === 'draft'
      ? 'RESULT: the editor renders this draft. A 404 here could only come from a link that omits the /dashboard prefix.'
      : 'RESULT: not a draft, so the editor redirects to the read-only view (not a 404).',
  );

  await disconnectFromDatabase();
}

main().catch((err) => {
  console.error(`check-draft-route failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
