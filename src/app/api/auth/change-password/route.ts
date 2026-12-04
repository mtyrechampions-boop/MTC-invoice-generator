import { route, parseBody, ok, fail } from '@/lib/api';
import { changePasswordSchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import {
  hashPassword, verifyPassword, validatePasswordStrength, revokeAllSessionsForUser, createSession,
} from '@/lib/auth';
import { requireUser } from '@/lib/permissions';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(async (request) => {
  const sessionUser = await requireUser();
  const { currentPassword, newPassword } = await parseBody(request, changePasswordSchema);

  const weak = validatePasswordStrength(newPassword);
  if (weak) return fail(weak, 422, { newPassword: weak });

  await connectToDatabase();
  const user = await User.findById(sessionUser.id).select('+passwordHash');
  if (!user) return fail('Account not found.', 404);

  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    return fail('Your current password is not correct.', 401, {
      currentPassword: 'Incorrect password.',
    });
  }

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
