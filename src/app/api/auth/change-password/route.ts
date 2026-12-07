import { route, parseBody, ok, fail } from '@/lib/api';
import { changePasswordSchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import {
  hashPassword, verifyPassword, validatePasswordStrength, revokeAllSessionsForUser, createSession,
  checkPasswordChangeRateLimit, recordFailedPasswordChange, clearPasswordChangeRateLimit,
} from '@/lib/auth';
import { requireUser } from '@/lib/permissions';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(async (request) => {
  const sessionUser = await requireUser();
  assertProductionWritesAllowed('auth:change-password');
  const { currentPassword, newPassword } = await parseBody(request, changePasswordSchema);

  /**
   * The ceiling is checked BEFORE the password is compared, and before anything
   * else that depends on the password being right. Two reasons: a locked-out
   * caller never reaches the comparison, so the endpoint stops being a guessing
   * oracle; and the 429 is identical whether the password supplied was correct
   * or not, so the refusal itself leaks nothing.
   *
   * It is not wrapped in a try/catch. If the counters cannot be read the error
   * propagates and the request fails as a 500 with the password unchanged --
   * which is the safe direction. Swallowing the error here would mean a storage
   * fault quietly removed the limit.
   */
  const limit = await checkPasswordChangeRateLimit(sessionUser.id);
  if (!limit.allowed) {
    return fail(
      `Too many password attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minute(s).`,
      429,
    );
  }

  const weak = validatePasswordStrength(newPassword);
  if (weak) return fail(weak, 422, { newPassword: weak });

  await connectToDatabase();
  const user = await User.findById(sessionUser.id).select('+passwordHash');
  if (!user) return fail('Account not found.', 404);

  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    // Counted against this account only. The message is unchanged: the caller
    // has already proved they hold this account's session, so telling them
    // which field was wrong enumerates nothing they do not already know.
    await recordFailedPasswordChange(sessionUser.id);
    return fail('Your current password is not correct.', 401, {
      currentPassword: 'Incorrect password.',
    });
  }

  // Proved. Clear the counter, the same way a successful sign-in clears its own,
  // so a run of mistyped attempts does not follow someone who then got it right.
  await clearPasswordChangeRateLimit(sessionUser.id);

  user.passwordHash = await hashPassword(newPassword);
  user.mustChangePassword = false;
  await user.save();

  // Every other session for this account is dropped, then a fresh one is issued
  // so the person changing the password stays signed in here.
  await revokeAllSessionsForUser(sessionUser.id, 'password-changed');
  await createSession(sessionUser.id);

  await recordAudit({ action: 'user.password-reset', user: sessionUser, targetUserId: sessionUser.id });
  return ok({ ok: true });
});
