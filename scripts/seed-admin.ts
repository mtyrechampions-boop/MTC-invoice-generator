/**
 * CREATE THE FIRST ADMINISTRATOR
 * ==============================
 *
 * There are two ways to create the first account:
 *
 *   1. The /register page, which is open until the first account exists and then
 *      closes permanently. Preferred on a hosted deployment, where there is no
 *      shell. No token or secret is involved.
 *   2. This script, for local development and for recovering an installation
 *      whose only administrator has been locked out.
 *
 * Creating the administrator here also closes /register, so the two cannot both
 * be used.
 *
 * Both refuse to create a second administrator this way: once any user exists,
 * accounts are managed in the application by a superadmin, where every change is
 * written to the audit trail.
 *
 * Usage:
 *   npm run seed:admin -- --email you@example.com --name "Your Name"
 *   npm run seed:admin -- --email you@example.com --name "Your Name" --password "..."
 *   npm run seed:admin -- --reset-password --email you@example.com
 *
 * With no --password, one is generated and printed. It must be changed at first
 * sign-in either way.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Minimal .env reader.
 *
 * Next loads .env.local by itself; a plain tsx process does not. This is the
 * whole of what the script needs, which is cheaper than adding dotenv as a
 * dependency for one call.
 */
function loadEnvFile(file: string): void {
  let text: string;
  try {
    text = readFileSync(path.resolve(process.cwd(), file), 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    if (process.env[key] !== undefined) continue; // A real env var always wins.
    let value = match[2]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

if ((process.env.NODE_ENV ?? 'development') === 'development') {
  loadEnvFile('.env.development.local');
}
loadEnvFile('.env.local');
loadEnvFile('.env');

async function main(): Promise<void> {
  // Imported after the environment is loaded, because these modules read it.
  // connectToDatabase builds every declared index on first connect.
  const { connectToDatabase } = await import('../src/lib/db');
  const { User } = await import('../src/models/User');
  const { InitialSetup, INITIAL_SETUP_LATCH } = await import('../src/models/InitialSetup');
  const { hashPassword, validatePasswordStrength } = await import('../src/lib/auth');
  const { recordAudit } = await import('../src/lib/audit');
  const { assertMaintenanceScriptAllowed } = await import('../src/lib/write-guard');

  assertMaintenanceScriptAllowed('seed-admin');

  const email = arg('email')?.trim().toLowerCase();
  const name = arg('name')?.trim();
  const resetMode = process.argv.includes('--reset-password');
  let password = arg('password');

  if (!email) {
    fatal('Missing --email.\n\nUsage:\n  npm run seed:admin -- --email you@example.com --name "Your Name"');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) fatal(`"${email}" is not a valid e-mail address.`);
  if (!resetMode && !name) fatal('Missing --name.');

  if (!password) {
    // 18 random bytes in base64url, plus a guaranteed upper-case letter and a
    // digit so it satisfies the password policy whatever the random draw gives.
    password = `${randomBytes(18).toString('base64url')}A7`;
  }

  const weak = validatePasswordStrength(password);
  if (weak) fatal(`That password is not acceptable: ${weak}`);

  await connectToDatabase();

  const existing = await User.findOne({ email });

  if (resetMode) {
    if (!existing) fatal(`No account exists for ${email}.`);
    existing!.passwordHash = await hashPassword(password);
    existing!.mustChangePassword = true;
    existing!.isActive = true;
    existing!.role = 'superadmin';
    await existing!.save();

    // Any session opened with the old password is no longer valid.
    const { revokeAllSessionsForUser } = await import('../src/lib/auth');
    await revokeAllSessionsForUser(String(existing!._id));

    await recordAudit({
      action: 'user.password-reset',
      userEmail: 'cli:seed-admin',
      targetUserId: String(existing!._id),
      metadata: { via: 'scripts/seed-admin.ts' },
    });

    report('Password reset', email!, password!);
    return;
  }

  if (existing) {
    fatal(
      `An account already exists for ${email}.\n` +
        'Manage accounts in the application, or re-run with --reset-password to reset this one.',
    );
  }

  const userCount = await User.countDocuments({});
  if (userCount > 0) {
    fatal(
      `This installation already has ${userCount} account(s).\n\n` +
        'Further accounts must be created in the application by a superadmin, so that\n' +
        'the audit trail records who created them. To recover a locked-out administrator,\n' +
        're-run with --reset-password.',
    );
  }

  const user = await User.create({
    name,
    email,
    passwordHash: await hashPassword(password),
    role: 'superadmin',
    isActive: true,
    mustChangePassword: true,
  });

  // Close public registration, exactly as the /register endpoint would. Without
  // this, creating the first administrator from the shell would leave /register
  // open to whoever found it.
  await InitialSetup.updateOne(
    { latch: INITIAL_SETUP_LATCH },
    {
      $setOnInsert: {
        latch: INITIAL_SETUP_LATCH,
        completedAt: new Date(),
        superadminUserId: user._id,
        superadminEmail: user.email,
      },
    },
    { upsert: true },
  );

  await recordAudit({
    action: 'auth.register-superadmin',
    userEmail: 'cli:seed-admin',
    targetUserId: String(user._id),
    metadata: { via: 'scripts/seed-admin.ts', email },
  });

  report('Administrator created', email!, password!);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fatal(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function report(headline: string, email: string, password: string): void {
  console.log('');
  console.log(`  ${headline}`);
  console.log('  ' + '-'.repeat(headline.length));
  console.log(`  E-mail   : ${email}`);
  console.log(`  Password : ${password}`);
  console.log('');
  console.log('  This password must be changed at first sign-in.');
  console.log('  Pass it on directly; do not e-mail it and do not commit it.');
  console.log('');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nFailed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
