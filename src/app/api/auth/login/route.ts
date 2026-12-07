import { route, parseBody, ok, fail } from '@/lib/api';
import { loginSchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import {
  verifyPassword, createSession, clientIp, currentSessionToken,
  checkLoginRateLimit, recordFailedLogin, clearLoginRateLimit,
} from '@/lib/auth';
import { recordAudit } from '@/lib/audit';
import {
  assertProductionWritesAllowed,
  isProductionReadOnlyMode,
} from '@/lib/write-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(async (request) => {
  const { email, password } = await parseBody(request, loginSchema);
  const ip = await clientIp();

  const limit = await checkLoginRateLimit(email, ip);
  if (!limit.allowed) {
    return fail(
      `Too many sign-in attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minute(s).`,
      429,
    );
  }

  await connectToDatabase();
  // sanitizeFilter here as a second line of defence: `email` is the one value
  // in this handler that comes straight from the client into a filter. Zod has
  // already proved it is a string, so there is nothing for it to wrap.
  const user = await User.findOne({ email })
    .setOptions({ sanitizeFilter: true })
    .select('+passwordHash');

  // Always run a comparison so a missing account and a wrong password take the
  // same time, and never say which of the two it was.
  const hash = user?.passwordHash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
  const passwordMatches = await verifyPassword(password, hash);

  if (!user || !passwordMatches || !user.isActive) {
    if (!isProductionReadOnlyMode()) {
      await recordFailedLogin(email, ip);
      await recordAudit({
        action: 'auth.login-failed',
        userEmail: email,
        metadata: { reason: !user ? 'no-account' : !passwordMatches ? 'bad-password' : 'inactive' },
      });
    }
    return fail('Those sign-in details were not recognised.', 401);
  }

  assertProductionWritesAllowed('auth:login-session');
  await clearLoginRateLimit(email, ip);

  // Rotate: whatever session identifier the browser arrived with is revoked and
  // a fresh one issued. An identifier that existed before authentication must
  // not survive it, or a pre-set cookie would become a valid session (session
  // fixation).
  const previousToken = await currentSessionToken();
  await createSession(String(user._id), { rotateFrom: previousToken, reason: 'login-rotation' });
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });

  await recordAudit({
    action: 'auth.login',
    user: { id: String(user._id), name: user.name, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword },
  });

  return ok({
    user: { id: String(user._id), name: user.name, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword },
  });
});
