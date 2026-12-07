import { route, parseBody, ok, fail } from '@/lib/api';
import { registerSchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import { InitialSetup, INITIAL_SETUP_LATCH } from '@/models/InitialSetup';
import { hashPassword, validatePasswordStrength } from '@/lib/auth';
import { recordAudit } from '@/lib/audit';
import { isRegistrationOpen } from '@/lib/registration';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * FIRST-TIME ADMINISTRATOR REGISTRATION
 * =====================================
 *
 * The only public write endpoint in the application, and it can succeed exactly
 * once. No setup token, no bootstrap secret, no invite code.
 *
 * HOW IT IS MADE SAFE
 * -------------------
 * The obvious implementation is wrong:
 *
 *   if ((await User.countDocuments()) === 0) await User.create({ role: 'superadmin' })
 *
 * Two requests arriving together both read zero and both create an administrator.
 * So instead the handler *claims* the right to register by inserting the
 * InitialSetup latch first. A unique index on that document means the second
 * concurrent claim is rejected by MongoDB with E11000 -- a database guarantee,
 * not an application check, and one that holds on a standalone server as well as
 * a replica set.
 *
 * Sequence:
 *   1. cheap pre-check, so the common "already set up" case is a clean 409;
 *   2. validate the body and the password strength BEFORE claiming, so a rejected
 *      attempt does not burn the one-and-only registration;
 *   3. claim the latch (atomic);
 *   4. create the superadmin;
 *   5. if step 4 fails, release the latch so the administrator can try again --
 *      otherwise a transient database error would leave the application with no
 *      way in at all.
 *
 * The new account is NOT signed in. Registration redirects to /login, so the
 * password is proved to work before anyone depends on it.
 */

export const GET = route(async () => {
  const open = await isRegistrationOpen();
  // Deliberately says nothing else: not how many accounts exist, not who they are.
  return ok({ registrationOpen: open });
});

export const POST = route(async (request) => {
  assertProductionWritesAllowed('auth:register');
  await connectToDatabase();

  // 1. Cheap pre-check.
  if (!(await isRegistrationOpen())) {
    return fail(
      'Initial setup is already complete. Sign in, or ask an administrator to create an account for you.',
      409,
    );
  }

  // 2. Validate before claiming.
  const body = await parseBody(request, registerSchema);

  const weak = validatePasswordStrength(body.password);
  if (weak) return fail(weak, 422, { password: weak });

  // 3. Claim the latch. This is the race-safe step.
  let claimId: string;
  try {
    const latch = await InitialSetup.create({
      latch: INITIAL_SETUP_LATCH,
      completedAt: new Date(),
      superadminEmail: body.email,
    });
    claimId = String(latch._id);
  } catch (err) {
    // 11000 = duplicate key: somebody else claimed it first, possibly in the
    // same millisecond. That is the mechanism working, not a failure.
    if ((err as { code?: number }).code === 11000) {
      return fail('Initial setup is already complete. Please sign in.', 409);
    }
    throw err;
  }

  // 4. Create the one superadmin.
  try {
    const admin = await User.create({
      name: body.name,
      email: body.email,
      passwordHash: await hashPassword(body.password),
      role: 'superadmin',
      isActive: true,
      // They chose this password themselves, so there is nothing to force.
      mustChangePassword: false,
    });

    await InitialSetup.updateOne(
      { _id: claimId },
      { $set: { superadminUserId: admin._id, superadminEmail: admin.email } },
    );

    await recordAudit({
      action: 'auth.register-superadmin',
      userEmail: admin.email,
      targetUserId: String(admin._id),
      metadata: { role: 'superadmin', via: 'first-run registration' },
    });

    // No session is created: the user is sent to /login to sign in properly.
    return ok(
      {
        ok: true,
        email: admin.email,
        message: 'Administrator account created. Please sign in.',
      },
      201,
    );
  } catch (err) {
    // 5. Creating the user failed -- a duplicate e-mail, a validation error, a
    // dropped connection. Release the latch, or the application would be left
    // permanently locked with no accounts and registration closed.
    await InitialSetup.deleteOne({ _id: claimId }).catch(() => undefined);

    if ((err as { code?: number }).code === 11000) {
      return fail('An account with that e-mail address already exists.', 409, {
        email: 'Already in use.',
      });
    }
    throw err;
  }
});
