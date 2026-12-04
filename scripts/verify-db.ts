/**
 * Read-only report on the configured MongoDB database.
 *
 * Confirms the connection banner, names the database, and prints the actual
 * record counts and aggregated figures the dashboard shows -- so the dashboard
 * can be checked against the database rather than taken on trust.
 *
 * It writes nothing. The only side effect is the index synchronisation the
 * application performs on every start, which is idempotent.
 *
 *   npm run verify:db
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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

async function main(): Promise<void> {
  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  const mongoose = (await import('mongoose')).default;

  await connectToDatabase();

  const { User } = await import('@/models/User');
  const { Invoice } = await import('@/models/Invoice');
  const { Session } = await import('@/models/Session');
  const { AuditLog } = await import('@/models/AuditLog');
  const { InitialSetup } = await import('@/models/InitialSetup');
  const { InvoiceCounter, INVOICE_NUMBER_COUNTER } = await import('@/models/InvoiceCounter');
  const { CompanySettings } = await import('@/models/CompanySettings');
  const { dashboardStats } = await import('@/features/invoice/queries');
  const { peekNextInvoiceNumber } = await import('@/features/invoice/service');
  const { formatGBP } = await import('@/lib/money');

  const dbName = mongoose.connection.name;
  console.log(`Database in use: ${dbName}`);
  console.log('');

  const collections = (await mongoose.connection.db!.listCollections().toArray())
    .map((c) => c.name)
    .sort();
  console.log(`Collections (${collections.length}): ${collections.join(', ') || 'none'}`);
  console.log('');

  const [users, superadmins, activeUsers, invoices, sessions, liveSessions, audit, latch, counter, settings] =
    await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ role: 'superadmin' }),
      User.countDocuments({ isActive: true }),
      Invoice.countDocuments({}),
      Session.countDocuments({}),
      Session.countDocuments({ revokedAt: null, expiresAt: { $gt: new Date() } }),
      AuditLog.countDocuments({}),
      InitialSetup.countDocuments({}),
      InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean(),
      CompanySettings.findOne({ singleton: 'company' }).lean(),
    ]);

  console.log('RECORD COUNTS');
  console.log(`  users                  ${users} (${superadmins} superadmin, ${activeUsers} active)`);
  console.log(`  invoices               ${invoices}`);
  console.log(`  sessions               ${sessions} (${liveSessions} live)`);
  console.log(`  auditlogs              ${audit}`);
  console.log(`  initialsetup           ${latch} (registration ${latch > 0 ? 'CLOSED' : 'OPEN'})`);
  console.log(
    `  invoice counter        ${counter ? counter.currentValue : 'not seeded yet (seeds at 1020 on first use)'}`,
  );
  console.log(`  next invoice number    #${await peekNextInvoiceNumber()}`);
  console.log(
    `  company settings       ${settings ? `present, rule ${settings.calculationRuleId}, confirmed ${settings.calculationRuleConfirmed}` : 'not created yet'}`,
  );
  console.log('');

  // Accounts, without password hashes: the field is select:false and is not
  // asked for here.
  const accounts = await User.find({})
    .select('name email role isActive mustChangePassword lastLoginAt createdAt')
    .sort({ createdAt: 1 })
    .lean();
  console.log('ACCOUNTS');
  for (const u of accounts) {
    console.log(
      `  ${u.email}  role=${u.role}  active=${u.isActive}  mustChangePassword=${u.mustChangePassword}  lastLogin=${u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : 'never'}`,
    );
  }
  if (accounts.length === 0) console.log('  (none)');
  console.log('');

  // The calculation rule is the one business decision the application refused to
  // make for itself, so its confirmation is reported explicitly.
  const confirmation = await AuditLog.findOne({ action: 'settings.calculation-rule-confirm' })
    .sort({ timestamp: -1 })
    .lean();
  console.log('CALCULATION RULE');
  console.log(`  rule                   ${settings?.calculationRuleId ?? '(no settings document)'}`);
  console.log(`  confirmed              ${settings?.calculationRuleConfirmed ?? false}`);
  console.log(
    `  confirmed at           ${settings?.calculationRuleConfirmedAt ? new Date(settings.calculationRuleConfirmedAt).toISOString() : 'never'}`,
  );
  console.log(
    `  finalisation           ${settings?.calculationRuleConfirmed ? 'ENABLED' : 'BLOCKED until confirmed'}`,
  );
  if (confirmation) {
    const meta = (confirmation.metadata ?? {}) as Record<string, unknown>;
    console.log(`  audit entry            ${new Date(confirmation.timestamp).toISOString()} by ${confirmation.userEmail || 'unknown'}`);
    console.log(`  audit note             ${String(meta.note ?? '')}`);
    console.log(`  previous state         rule=${String(meta.previousRuleId)} confirmed=${String(meta.previousConfirmed)}`);
  } else {
    console.log('  audit entry            none');
  }
  console.log('');

  const stats = await dashboardStats();
  console.log('DASHBOARD FIGURES (exactly what the dashboard shows)');
  console.log(`  invoices issued        ${stats.totalInvoices}`);
  console.log(`  drafts                 ${stats.totalDrafts}`);
  console.log(`  voided                 ${stats.totalVoided}`);
  console.log(`  all invoice records    ${stats.totalRecords}`);
  console.log(`  total invoiced         ${formatGBP(stats.totalInvoicedPence)}`);
  console.log(`  total paid             ${formatGBP(stats.totalPaidPence)}`);
  console.log(`  outstanding            ${formatGBP(stats.totalOutstandingPence)}`);
  console.log(`  paid in full           ${stats.paidCount}`);
  console.log(`  partially paid         ${stats.partiallyPaidCount}`);
  console.log(`  unpaid                 ${stats.unpaidCount}`);
  console.log(`  this month             ${stats.invoicesThisMonth} / ${formatGBP(stats.invoicedThisMonthPence)}`);
  console.log(`  monthly rows           ${stats.monthly.length}`);
  for (const m of stats.monthly) {
    console.log(`    ${m.month}  ${m.count} issued  ${formatGBP(m.invoicedPence)} invoiced  ${formatGBP(m.paidPence)} paid`);
  }

  await disconnectFromDatabase();
}

main().catch((err) => {
  // No connection string is printed: the banner in lib/db.ts already reported
  // the failure with the credentials omitted.
  console.error(`verify-db failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
