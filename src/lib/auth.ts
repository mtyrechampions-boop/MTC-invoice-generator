import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import bcrypt from 'bcryptjs';
import { connectToDatabase } from '@/lib/db';
import { Session, LocalSession } from '@/models/Session';
import { User, type UserRole } from '@/models/User';
import { LoginAttempt } from '@/models/LoginAttempt';
import { SESSION_COOKIE } from '@/lib/request-headers';
import { BASE_PATH } from '@/lib/base-path';
import {
  assertProductionWritesAllowed,
  isLocalDevTargetingProduction,
  isProductionReadOnlyMode,
} from '@/lib/write-guard';

/**
 * Use an isolated session collection (`sessions_local`) when local
 * development targets the production database so local sign-ins and logouts
 * never touch or invalidate live production sessions.
 */
function activeSessionModel() {
  return isLocalDevTargetingProduction() ? LocalSession : Session;
}

// Re-exported for the many callers that already import it from here; the single
// definition lives in request-headers.ts so the edge middleware can share it.
export { SESSION_COOKIE };
const BCRYPT_ROUNDS = 12;
const TOKEN_BYTES = 32;

/** Sessions last eight hours: about a working day, so a forgotten browser on a
 *  shared office machine does not stay signed in overnight. */
export const SESSION_TTL_HOURS_DEFAULT = 8;

function sessionTtlMs(): number {
  const hours = Number(process.env.SESSION_TTL_HOURS ?? SESSION_TTL_HOURS_DEFAULT);
  const safe =
    Number.isFinite(hours) && hours > 0 && hours <= 24 * 30 ? hours : SESSION_TTL_HOURS_DEFAULT;
  return safe * 60 * 60 * 1000;
}

function requireSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error(
      'SESSION_SECRET is missing or shorter than 32 characters. Set it in .env.local.',
    );
  }
  return secret;
}

/** Tokens are hashed with the server secret so a DB dump cannot be replayed. */
function hashToken(token: string): string {
  return createHash('sha256').update(`${requireSecret()}:${token}`).digest('hex');
}

export function hashIp(ip: string): string {
  if (!ip) return '';
  return createHash('sha256').update(`${requireSecret()}:ip:${ip}`).digest('hex').slice(0, 32);
}

// --------------------------------------------------------------------------
// Passwords
// --------------------------------------------------------------------------

export const PASSWORD_MIN_LENGTH = 12;

export function validatePasswordStrength(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > 200) return 'Password must be 200 characters or fewer.';
  if (!/[a-z]/.test(password)) return 'Password must contain a lower-case letter.';
  if (!/[A-Z]/.test(password)) return 'Password must contain an upper-case letter.';
  if (!/[0-9]/.test(password)) return 'Password must contain a digit.';
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// --------------------------------------------------------------------------
// Request context
// --------------------------------------------------------------------------

/**
 * Both of these return '' rather than throwing when there is no request to read
 * -- a maintenance script writing to the audit trail has no headers, and losing
 * the audit entry would be a worse outcome than losing the IP hash.
 */
export async function clientIp(): Promise<string> {
  try {
    const h = await headers();
    const forwarded = h.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0]!.trim();
    return h.get('x-real-ip') ?? '';
  } catch {
    return '';
  }
}

export async function userAgent(): Promise<string> {
  try {
    const h = await headers();
    return (h.get('user-agent') ?? '').slice(0, 400);
  } catch {
    return '';
  }
}

// --------------------------------------------------------------------------
// Sessions
// --------------------------------------------------------------------------

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  mustChangePassword: boolean;
}

/**
 * Issue a session and set the cookie.
 *
 * `rotateFrom` revokes the caller's previous session in the same breath. Signing
 * in always rotates: a session identifier that existed before authentication must
 * not survive it, or an attacker who fixed the cookie value beforehand would be
 * holding a valid session afterwards (session fixation).
 */
export async function createSession(
  userId: string,
  options?: { rotateFrom?: string | null; reason?: string },
): Promise<void> {
  assertProductionWritesAllowed('auth:create-session');
  await connectToDatabase();
  const SessionModel = activeSessionModel();
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionTtlMs());
  const now = new Date();

  if (options?.rotateFrom) {
    await SessionModel.updateOne(
      { sessionTokenHash: hashToken(options.rotateFrom), revokedAt: null },
      { $set: { revokedAt: now, revokedReason: options.reason ?? 'rotation' } },
    );
  }

  await SessionModel.create({
    sessionTokenHash: hashToken(token),
    userId,
    expiresAt,
    lastActivityAt: now,
    userAgent: await userAgent(),
    ipHash: hashIp(await clientIp()),
  });

  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    /**
     * Scoped to where the application actually lives, not to the whole site.
     *
     * This application is served at mobiletyrechampions.com/invoice, a domain
     * it shares with the public marketing site. A cookie on '/' would be sent
     * with every request to that domain -- every marketing page, and every
     * request to the site's own proxy routes, one of which forwards the
     * incoming Cookie header verbatim to a third-party deployment. The session
     * token has no business on any of those requests.
     *
     * BASE_PATH is '' in development and when the application is served at a
     * domain root, where '/' is correct and is what this becomes.
     */
    path: BASE_PATH || '/',
    expires: expiresAt,
  });
}

/** The raw session token from the request cookie, if there is one. */
export async function currentSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE)?.value ?? null;
}

/**
 * Resolve the signed-in user, or null. Every protected route and API handler
 * calls this on the server; nothing relies on the client reporting who it is.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  const token = await currentSessionToken();
  if (!token) return null;

  await connectToDatabase();
  const SessionModel = activeSessionModel();
  const tokenHash = hashToken(token);
  const session = await SessionModel.findOne({
    sessionTokenHash: tokenHash,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!session) return null;

  const user = await User.findById(session.userId).lean();
  // A deactivated account loses access immediately, without waiting for expiry.
  if (!user || !user.isActive) return null;

  // Record activity, but not on every single request: one write per minute is
  // enough for an administrator to see who is active, and avoids turning every
  // page view into a database write.
  const stale = Date.now() - new Date(session.lastActivityAt).getTime() > 60_000;
  if (stale && !isProductionReadOnlyMode()) {
    await SessionModel.updateOne({ _id: session._id }, { $set: { lastActivityAt: new Date() } });
  }

  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role as UserRole,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token && !isProductionReadOnlyMode()) {
    await connectToDatabase();
    const SessionModel = activeSessionModel();
    await SessionModel.updateOne(
      { sessionTokenHash: hashToken(token) },
      { $set: { revokedAt: new Date(), revokedReason: 'logout' } },
    );
  }
  /**
   * Deleted with the same path it was set with. A cookie is identified by name
   * AND path: a delete on '/' would leave a cookie scoped to BASE_PATH sitting
   * in the browser, and the session would look signed in until it expired.
   */
  store.delete({ name: SESSION_COOKIE, path: BASE_PATH || '/' });
}

/**
 * Revoke every session for a user. Used on deactivation, role change, password
 * reset, and when an administrator revokes access explicitly.
 *
 * Returns how many sessions were revoked, so the caller can tell the
 * administrator what actually happened.
 */
export async function revokeAllSessionsForUser(
  userId: string,
  reason = 'revoked',
): Promise<number> {
  assertProductionWritesAllowed('auth:revoke-sessions');
  await connectToDatabase();
  const SessionModel = activeSessionModel();
  const result = await SessionModel.updateMany(
    { userId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
  return result.modifiedCount ?? 0;
}

/** Live sessions for a user, newest first -- shown on the user detail panel. */
export async function activeSessionsForUser(userId: string) {
  await connectToDatabase();
  const SessionModel = activeSessionModel();
  return SessionModel.find({ userId, revokedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ lastActivityAt: -1 })
    .select('createdAt lastActivityAt expiresAt userAgent')
    .lean();
}

// --------------------------------------------------------------------------
// Login rate limiting
// --------------------------------------------------------------------------

export const RATE_LIMIT_MAX_ATTEMPTS = 8;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_LOCKOUT_MS = 15 * 60 * 1000;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * One counter per (scope, value) pair, hashed with the server secret so the
 * collection holds no e-mail addresses, user ids or IP addresses in the clear.
 *
 * The scope is part of the hashed input, which is what keeps separate limits
 * separate: a key in the 'password-change-user' scope can never collide with one
 * in the 'email' scope for the same person, so failures at one endpoint cannot
 * lock them out of another.
 */
function rateKey(scope: string, value: string): string {
  return createHash('sha256').update(`${requireSecret()}:${scope}:${value.toLowerCase()}`).digest('hex');
}

/**
 * The three operations every rate limit needs, over a set of keys.
 *
 * Shared rather than duplicated per endpoint: one lockout window, one counting
 * rule, one place where the threshold is applied. A second endpoint gets a
 * limit by naming its keys, not by growing a second mechanism that could drift
 * out of step with this one.
 *
 * None of them swallows a database error. A failure to READ the counters must
 * reach the caller, because a rate limit that cannot be consulted has to fail
 * closed -- treating an unreadable counter as "no attempts yet" would turn a
 * transient storage fault into an unlimited guessing window.
 */
async function checkRateLimit(keys: string[]): Promise<RateLimitResult> {
  await connectToDatabase();
  const now = new Date();
  const records = await LoginAttempt.find({ key: { $in: keys } }).lean();

  let worstRetry = 0;
  let remaining = RATE_LIMIT_MAX_ATTEMPTS;
  for (const r of records) {
    if (r.lockedUntil && r.lockedUntil > now) {
      worstRetry = Math.max(worstRetry, Math.ceil((r.lockedUntil.getTime() - now.getTime()) / 1000));
    }
    remaining = Math.min(remaining, Math.max(0, RATE_LIMIT_MAX_ATTEMPTS - r.count));
  }
  return { allowed: worstRetry === 0, retryAfterSeconds: worstRetry, remaining };
}

async function recordRateLimitFailure(keys: string[]): Promise<void> {
  assertProductionWritesAllowed('auth:rate-limit-write');
  await connectToDatabase();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RATE_LIMIT_WINDOW_MS);

  for (const key of keys) {
    const doc = await LoginAttempt.findOneAndUpdate(
      { key },
      {
        $inc: { count: 1 },
        $setOnInsert: { firstAttemptAt: now },
        $set: { expiresAt },
      },
      { upsert: true, new: true },
    );
    if (doc && doc.count >= RATE_LIMIT_MAX_ATTEMPTS && (!doc.lockedUntil || doc.lockedUntil < now)) {
      await LoginAttempt.updateOne(
        { key },
        { $set: { lockedUntil: new Date(now.getTime() + RATE_LIMIT_LOCKOUT_MS) } },
      );
    }
  }
}

async function clearRateLimit(keys: string[]): Promise<void> {
  assertProductionWritesAllowed('auth:rate-limit-clear');
  if (keys.length === 0) return;
  await connectToDatabase();
  await LoginAttempt.deleteMany({ key: { $in: keys } });
}

// ---------------------------------------------------------------- sign-in
/**
 * Sign-in is limited by e-mail address AND by IP, so neither a single account
 * under attack from many hosts nor a single host working through many accounts
 * gets an unlimited run.
 */
function loginKeys(email: string, ip: string): string[] {
  return [rateKey('email', email), rateKey('ip', ip || 'unknown')];
}

/** Check (without consuming) whether a login may be attempted. */
export async function checkLoginRateLimit(email: string, ip: string): Promise<RateLimitResult> {
  return checkRateLimit(loginKeys(email, ip));
}

export async function recordFailedLogin(email: string, ip: string): Promise<void> {
  await recordRateLimitFailure(loginKeys(email, ip));
}

export async function clearLoginRateLimit(email: string, ip: string): Promise<void> {
  await clearRateLimit(loginKeys(email, ip));
}

// ------------------------------------------------- changing one's own password
/**
 * PROVING THE CURRENT PASSWORD
 * ============================
 *
 * The change-password endpoint verifies a password, so it can be guessed at, and
 * it needs its own ceiling. Three decisions worth recording:
 *
 * 1. The key is the USER ID, not the e-mail or the IP. An attacker holding a
 *    stolen session cannot move the counter by changing address, which is the
 *    bypass an IP-only limit would leave open.
 *
 * 2. There is deliberately no IP key here. Behind one office connection every
 *    employee shares an address -- and with no proxy header at all they share
 *    the 'unknown' fallback -- so an IP counter would let one person's typos
 *    lock out a colleague who is changing their own password. The requirement
 *    this satisfies is per-user protection; an IP layer was weighed and left
 *    out because on this deployment it would cost more than it buys.
 *
 * 3. The scope string differs from sign-in's, so the two counters are separate
 *    documents. Failing to recall your current password cannot lock you out of
 *    signing in, and vice versa.
 */
function passwordChangeKeys(userId: string): string[] {
  return [rateKey('password-change-user', userId)];
}

export async function checkPasswordChangeRateLimit(userId: string): Promise<RateLimitResult> {
  return checkRateLimit(passwordChangeKeys(userId));
}

export async function recordFailedPasswordChange(userId: string): Promise<void> {
  await recordRateLimitFailure(passwordChangeKeys(userId));
}

export async function clearPasswordChangeRateLimit(userId: string): Promise<void> {
  await clearRateLimit(passwordChangeKeys(userId));
}

