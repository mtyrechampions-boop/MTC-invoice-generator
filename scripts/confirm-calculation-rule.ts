/**
 * Record the business's confirmation of the VALUE/Gross calculation rule.
 *
 * This is the one decision the application refused to make for itself: the
 * supplied Word template has both a VALUE and a Gross column but every cell is
 * blank, so nothing in the source material says how the two relate. Until it was
 * confirmed, finalisation was blocked (see docs/OPEN-QUESTIONS.md item 1).
 *
 * Normally an administrator does this in Settings, which is the audited path.
 * This script exists for the same action performed out-of-band -- a confirmation
 * given in writing rather than clicked -- and it writes the same audit entry, so
 * the trail records who confirmed it and when either way.
 *
 * It touches the single company-settings document and the audit trail. It never
 * reads or writes an invoice.
 *
 *   npm run confirm:rule -- --rule gross-equals-value --by someone@example.com
 *
 * Options:
 *   --rule <id>     Rule to confirm. Required; there is deliberately no default,
 *                   because the whole point is that the choice is explicit.
 *   --by <email>    Account to record as the confirmer. Defaults to the sole
 *                   administrator when there is exactly one.
 *   --note <text>   Free text stored in the audit metadata.
 *   --force         Allow confirming a rule DIFFERENT from the stored one.
 *   --dry-run       Report what would change and write nothing.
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
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main(): Promise<void> {
  const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
  const { CALCULATION_RULES, CALCULATION_ENGINE_VERSION } = await import(
    '@/features/calculations/engine'
  );
  type RuleId = keyof typeof CALCULATION_RULES;

  const ruleId = arg('rule');
  if (!ruleId || !(ruleId in CALCULATION_RULES)) {
    console.error('--rule is required and must be one of:');
    for (const r of Object.values(CALCULATION_RULES)) {
      console.error(`  ${r.id}\n      ${r.label}`);
    }
    process.exit(1);
  }
  const rule = CALCULATION_RULES[ruleId as RuleId];
  const dryRun = flag('dry-run');

  const { assertMaintenanceScriptAllowed } = await import('../src/lib/write-guard');
  assertMaintenanceScriptAllowed('confirm-calculation-rule', dryRun);

  await connectToDatabase();
  const { CompanySettings } = await import('@/models/CompanySettings');
  const { User } = await import('@/models/User');
  const { Invoice } = await import('@/models/Invoice');
  const { recordAudit } = await import('@/lib/audit');

  // Who to credit. An out-of-band confirmation still belongs to a person.
  const byEmail = arg('by')?.trim().toLowerCase();
  let confirmer;
  if (byEmail) {
    confirmer = await User.findOne({ email: byEmail }).select('name email role').lean();
    if (!confirmer) {
      console.error(`No account found for ${byEmail}.`);
      process.exit(1);
    }
    if (confirmer.role !== 'superadmin') {
      console.error(`${byEmail} is not an administrator, so cannot confirm the calculation rule.`);
      process.exit(1);
    }
  } else {
    const admins = await User.find({ role: 'superadmin' }).select('name email').lean();
    if (admins.length !== 1) {
      console.error(
        `There ${admins.length === 0 ? 'is no administrator' : `are ${admins.length} administrators`} on this installation, so --by <email> is required.`,
      );
      process.exit(1);
    }
    confirmer = admins[0]!;
  }

  const before = await CompanySettings.findOne({ singleton: 'company' }).lean();

  console.log('BEFORE');
  console.log(`  rule                   ${before?.calculationRuleId ?? '(no settings document yet)'}`);
  console.log(`  confirmed              ${before?.calculationRuleConfirmed ?? false}`);
  console.log(`  vat rate (basis pts)   ${before?.vatRateBasisPoints ?? '(default)'}`);
  console.log('');

  // Confirming a rule is one thing; silently switching to a different one is
  // another, because every invoice already finalised was calculated with the old
  // one. That needs a deliberate --force.
  if (before && before.calculationRuleId !== ruleId && !flag('force')) {
    const finalised = await Invoice.countDocuments({ status: 'finalised' });
    console.error(
      `The stored rule is "${before.calculationRuleId}" but you asked to confirm "${ruleId}".\n` +
        `That changes how NEW invoices are calculated. ${finalised} invoice(s) have already been issued under the stored rule and will keep their own figures.\n` +
        'Re-run with --force if that is intended.',
    );
    process.exit(1);
  }

  if (dryRun) {
    console.log('AFTER (dry run -- nothing written)');
    console.log(`  rule                   ${ruleId}`);
    console.log('  confirmed              true');
    console.log(`  confirmed by           ${confirmer.email}`);
    await disconnectFromDatabase();
    return;
  }

  const now = new Date();
  // The VAT rate is left exactly as it is: this rule does not read it
  // (usesVatRate is false), and overwriting an unused field would only make the
  // record harder to read later.
  const after = await CompanySettings.findOneAndUpdate(
    { singleton: 'company' },
    {
      $set: {
        calculationRuleId: ruleId,
        calculationRuleConfirmed: true,
        calculationRuleConfirmedBy: confirmer._id,
        calculationRuleConfirmedAt: now,
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();

  await recordAudit({
    action: 'settings.calculation-rule-confirm',
    userEmail: confirmer.email,
    metadata: {
      ruleId,
      ruleLabel: rule.label,
      usesVatRate: rule.usesVatRate,
      grossIsManual: rule.grossIsManual,
      engineVersion: CALCULATION_ENGINE_VERSION,
      previousRuleId: before?.calculationRuleId ?? null,
      previousConfirmed: before?.calculationRuleConfirmed ?? false,
      confirmedVia: 'scripts/confirm-calculation-rule.ts',
      note: arg('note') ?? 'Confirmed by the business in writing.',
    },
  });

  console.log('AFTER');
  console.log(`  rule                   ${after!.calculationRuleId}`);
  console.log(`  label                  ${rule.label}`);
  console.log(`  confirmed              ${after!.calculationRuleConfirmed}`);
  console.log(`  confirmed by           ${confirmer.email}`);
  console.log(`  confirmed at           ${after!.calculationRuleConfirmedAt?.toISOString()}`);
  console.log(`  vat rate (basis pts)   ${after!.vatRateBasisPoints} (not read by this rule)`);
  console.log(`  engine version         ${CALCULATION_ENGINE_VERSION} (unchanged -- the arithmetic did not change)`);
  console.log('');
  console.log('Finalisation is now enabled. No invoice was read or written by this script.');

  await disconnectFromDatabase();
}

main().catch((err) => {
  console.error(`confirm-calculation-rule failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
