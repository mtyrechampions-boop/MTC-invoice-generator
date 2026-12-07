import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import {
  SESSION_COOKIE, hashPassword, verifyPassword, validatePasswordStrength,
  getSessionUser, createSession, destroySession, revokeAllSessionsForUser,
  checkLoginRateLimit, recordFailedLogin, clearLoginRateLimit,
  checkPasswordChangeRateLimit, recordFailedPasswordChange, clearPasswordChangeRateLimit,
  RATE_LIMIT_MAX_ATTEMPTS,
} from '@/lib/auth';
import { roleHas, userHas, canEditDraft, requireUser, requirePermission, AuthError } from '@/lib/permissions';
import { Session } from '@/models/Session';
import { User } from '@/models/User';
import { LoginAttempt } from '@/models/LoginAttempt';
import { disconnectFromDatabase } from '@/lib/db';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { POST as changePassword } from '@/app/api/auth/change-password/route';
import {
  resetDatabase, createTestUser, jsonRequest, readJson, TEST_PASSWORD,
} from './helpers';
import { getCookie, setCookie, setHeader, resetRequestContext } from './stubs/next-headers';

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('password hashing', () => {
  it('produces a bcrypt hash that does not contain the password', async () => {
    const hash = await hashPassword('CorrectHorse123');
    expect(hash.startsWith('$2')).toBe(true);
    expect(hash).not.toContain('CorrectHorse123');
    // Cost factor 12.
    expect(hash.split('$')[2]).toBe('12');
  });

  it('salts: the same password hashes differently each time', async () => {
    const a = await hashPassword('CorrectHorse123');
    const b = await hashPassword('CorrectHorse123');
    expect(a).not.toBe(b);
    expect(await verifyPassword('CorrectHorse123', a)).toBe(true);
    expect(await verifyPassword('CorrectHorse123', b)).toBe(true);
  });

  it('rejects a wrong password and an invalid hash without throwing', async () => {
    const hash = await hashPassword('CorrectHorse123');
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('enforces the password policy', () => {
    expect(validatePasswordStrength('short')).toMatch(/at least 12/);
    expect(validatePasswordStrength('alllowercase123')).toMatch(/upper-case/);
    expect(validatePasswordStrength('ALLUPPERCASE123')).toMatch(/lower-case/);
    expect(validatePasswordStrength('NoDigitsInHere')).toMatch(/digit/);
    expect(validatePasswordStrength('ValidPassword1')).toBeNull();
  });
});

describe('sign in', () => {
  it('signs in with correct details and sets an HTTP-only session cookie', async () => {
    const user = await createTestUser();

    const res = await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );
    expect(res.status).toBe(200);

    const body = await readJson<{ user: { id: string; role: string } }>(res);
    expect(body.user.id).toBe(String(user._id));
    expect(body.user.role).toBe('employee');

    const token = getCookie(SESSION_COOKIE);
    expect(token).toBeTruthy();

    // The cookie value must be an opaque token, never the user id or e-mail.
    expect(token).not.toContain('employee@example.com');
    expect(token).not.toContain(String(user._id));

    // And the stored session must hold only a hash of it.
    const stored = await Session.findOne({ userId: user._id }).lean();
    expect(stored).toBeTruthy();
    expect(stored!.sessionTokenHash).not.toBe(token);
    expect(stored!.sessionTokenHash).toHaveLength(64);
  });

  it('records the sign-in time', async () => {
    const user = await createTestUser();
    await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );
    const fresh = await User.findById(user._id).lean();
    expect(fresh!.lastLoginAt).toBeInstanceOf(Date);
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    await createTestUser();

    const wrongPassword = await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: 'WrongPassword1' }),
    );
    const noSuchUser = await login(
      jsonRequest('/api/auth/login', { email: 'nobody@example.com', password: 'WrongPassword1' }),
    );

    expect(wrongPassword.status).toBe(401);
    expect(noSuchUser.status).toBe(401);
    expect((await readJson<{ error: string }>(wrongPassword)).error).toBe(
      (await readJson<{ error: string }>(noSuchUser)).error,
    );
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();
  });

  it('refuses a deactivated account', async () => {
    await createTestUser({ isActive: false });
    const res = await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );
    expect(res.status).toBe(401);
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();
  });

  it('validates the request body', async () => {
    const res = await login(jsonRequest('/api/auth/login', { email: 'not-an-email', password: '' }));
    expect(res.status).toBe(422);
    const body = await readJson<{ fields: Record<string, string> }>(res);
    expect(body.fields.email).toBeTruthy();
  });
});

describe('sessions', () => {
  it('resolves the signed-in user from the cookie', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const resolved = await getSessionUser();
    expect(resolved?.id).toBe(String(user._id));
    expect(resolved?.email).toBe('employee@example.com');
  });

  it('returns null with no cookie, a forged cookie, or a revoked session', async () => {
    const user = await createTestUser();

    resetRequestContext();
    expect(await getSessionUser()).toBeNull();

    setCookie(SESSION_COOKIE, 'this-token-was-never-issued');
    expect(await getSessionUser()).toBeNull();

    resetRequestContext();
    await createSession(String(user._id));
    expect(await getSessionUser()).not.toBeNull();

    await revokeAllSessionsForUser(String(user._id));
    expect(await getSessionUser()).toBeNull();
  });

  it('expires eight hours after it is issued', async () => {
    const user = await createTestUser();
    const before = Date.now();
    await createSession(String(user._id));

    const stored = await Session.findOne({ userId: user._id }).lean();
    const lifetimeHours = (stored!.expiresAt.getTime() - before) / 3_600_000;

    // Eight hours, about a working day, so a forgotten browser on a shared
    // office machine does not stay signed in overnight.
    expect(lifetimeHours).toBeGreaterThan(7.99);
    expect(lifetimeHours).toBeLessThan(8.01);
  });

  it('rotates the session identifier on sign-in, so a planted cookie is useless', async () => {
    const user = await createTestUser();

    // An attacker plants a session they control, then the victim signs in.
    await createSession(String(user._id));
    const planted = getCookie(SESSION_COOKIE)!;

    const res = await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );
    expect(res.status).toBe(200);

    const issued = getCookie(SESSION_COOKIE)!;
    expect(issued).not.toBe(planted);

    // The planted token is dead, not merely replaced in this browser.
    setCookie(SESSION_COOKIE, planted);
    expect(await getSessionUser()).toBeNull();
  });

  it('returns null for an expired session', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    await Session.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await getSessionUser()).toBeNull();
  });

  it('drops access the moment the account is deactivated', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    expect(await getSessionUser()).not.toBeNull();

    await User.updateOne({ _id: user._id }, { $set: { isActive: false } });
    expect(await getSessionUser()).toBeNull();
  });

  it('signing out revokes the session server-side, not just in the browser', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    const token = getCookie(SESSION_COOKIE)!;

    const res = await logout(jsonRequest('/api/auth/logout'));
    expect(res.status).toBe(200);
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    // Replaying the stolen cookie must not work.
    setCookie(SESSION_COOKIE, token);
    expect(await getSessionUser()).toBeNull();

    const stored = await Session.findOne({ userId: user._id }).lean();
    expect(stored!.revokedAt).toBeInstanceOf(Date);
  });

  it('destroySession is safe when nobody is signed in', async () => {
    await expect(destroySession()).resolves.toBeUndefined();
  });
});

describe('login rate limiting', () => {
  it('locks out after the configured number of failures and clears on success', async () => {
    await createTestUser();
    const email = 'employee@example.com';

    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS; i += 1) {
      const res = await login(jsonRequest('/api/auth/login', { email, password: 'WrongPassword1' }));
      expect(res.status).toBe(401);
    }

    const limited = await login(
      jsonRequest('/api/auth/login', { email, password: TEST_PASSWORD }),
    );
    expect(limited.status).toBe(429);
    expect((await readJson<{ error: string }>(limited)).error).toMatch(/Too many sign-in attempts/);

    // Even the correct password is refused while locked out.
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    await clearLoginRateLimit(email, '');
    const after = await login(jsonRequest('/api/auth/login', { email, password: TEST_PASSWORD }));
    expect(after.status).toBe(200);
  });

  it('counts down the remaining attempts', async () => {
    const before = await checkLoginRateLimit('someone@example.com', '203.0.113.5');
    expect(before.allowed).toBe(true);
    expect(before.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS);

    await recordFailedLogin('someone@example.com', '203.0.113.5');
    const after = await checkLoginRateLimit('someone@example.com', '203.0.113.5');
    expect(after.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS - 1);
    expect(after.allowed).toBe(true);
  });
});

describe('changing a password', () => {
  it('requires the current password and revokes other sessions', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    const firstToken = getCookie(SESSION_COOKIE)!;

    const wrong = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: 'NotMyPassword1',
        newPassword: 'BrandNewPassword1',
      }),
    );
    expect(wrong.status).toBe(401);

    const res = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'BrandNewPassword1',
      }),
    );
    expect(res.status).toBe(200);

    // The person who changed it keeps a working session...
    const newToken = getCookie(SESSION_COOKIE)!;
    expect(newToken).not.toBe(firstToken);
    expect(await getSessionUser()).not.toBeNull();

    // ...but the old cookie no longer works anywhere.
    setCookie(SESSION_COOKIE, firstToken);
    expect(await getSessionUser()).toBeNull();

    // And the new password is the one that works.
    resetRequestContext();
    const relogin = await login(
      jsonRequest('/api/auth/login', {
        email: 'employee@example.com',
        password: 'BrandNewPassword1',
      }),
    );
    expect(relogin.status).toBe(200);
  });

  it('refuses a weak new password', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const res = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'alllowercase1234',
      }),
    );
    expect(res.status).toBe(422);
  });

  it('refuses when nobody is signed in', async () => {
    const res = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'BrandNewPassword1',
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe('proving the current password is rate-limited', () => {
  /**
   * WHY THIS ENDPOINT NEEDS A CEILING OF ITS OWN
   * ============================================
   *
   * /api/auth/change-password compares a password, so it can be guessed at. The
   * attacker has to hold a session first, which makes it a narrower problem than
   * sign-in -- but "narrower" is not "none": a session borrowed from an unlocked
   * machine is exactly the situation where someone would try to discover the
   * password itself, so that they can come back later.
   *
   * Three properties are what these tests are for, and each is a decision that
   * could plausibly have gone the other way:
   *
   *   - the counter is keyed on the USER, so changing IP address does not reset
   *     it, and one person's failures never touch another's;
   *   - it is a SEPARATE counter from sign-in's, so forgetting your current
   *     password cannot lock you out of logging in;
   *   - if the counter cannot be read, the request FAILS rather than proceeding.
   */
  async function signedInUser(email = 'employee@example.com') {
    const user = await createTestUser({ email });
    await createSession(String(user._id));
    return user;
  }

  const attempt = (currentPassword: string) =>
    changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword,
        newPassword: 'BrandNewPassword1',
      }),
    );

  it('counts a wrong current password', async () => {
    const user = await signedInUser();

    const before = await checkPasswordChangeRateLimit(String(user._id));
    expect(before.allowed).toBe(true);
    expect(before.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS);

    expect((await attempt('NotMyPassword1')).status).toBe(401);

    const after = await checkPasswordChangeRateLimit(String(user._id));
    expect(after.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS - 1);
    expect(after.allowed).toBe(true);
  });

  it('answers 429 once the limit is reached, and says nothing about the password', async () => {
    const user = await signedInUser();

    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS; i += 1) {
      expect((await attempt('NotMyPassword1')).status, `attempt ${i + 1}`).toBe(401);
    }

    const limited = await attempt('NotMyPassword1');
    expect(limited.status).toBe(429);
    const body = await readJson<{ error: string }>(limited);
    expect(body.error).toMatch(/Too many password attempts/);

    /**
     * And the CORRECT password gets the same 429, not a 200.
     *
     * This is the property that stops the endpoint being an oracle. If a locked
     * caller got a different answer for the right password, the lockout would
     * leak the very thing it exists to protect -- so the password is checked
     * only after the ceiling, and the refusal is identical either way.
     */
    const withRightPassword = await attempt(TEST_PASSWORD);
    expect(withRightPassword.status).toBe(429);
    expect((await readJson<{ error: string }>(withRightPassword)).error).toBe(body.error);

    // Nothing was changed while locked out: the old password still signs in.
    const fresh = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(TEST_PASSWORD, fresh!.passwordHash)).toBe(true);
  });

  it('lets the change through when the right password arrives before the limit', async () => {
    await signedInUser();

    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS - 1; i += 1) {
      expect((await attempt('NotMyPassword1')).status).toBe(401);
    }

    expect((await attempt(TEST_PASSWORD)).status).toBe(200);
  });

  it('clears the counter on success, so a run of typos does not follow you', async () => {
    const user = await signedInUser();

    await attempt('NotMyPassword1');
    await attempt('AlsoNotIt123');
    expect((await checkPasswordChangeRateLimit(String(user._id))).remaining).toBe(
      RATE_LIMIT_MAX_ATTEMPTS - 2,
    );

    expect((await attempt(TEST_PASSWORD)).status).toBe(200);

    const after = await checkPasswordChangeRateLimit(String(user._id));
    expect(after.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS);
    expect(after.allowed).toBe(true);
  });

  it('keys on the user, so one account cannot lock out another', async () => {
    const victim = await createTestUser({ email: 'victim@example.com' });

    // The cookie jar is one browser, so the attacker signs in last and is who
    // the handler sees.
    const attacker = await createTestUser({ email: 'attacker@example.com' });
    await createSession(String(attacker._id));

    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS + 2; i += 1) {
      await attempt('NotMyPassword1');
    }

    expect((await checkPasswordChangeRateLimit(String(attacker._id))).allowed).toBe(false);
    // The other account is untouched, and could change its password right now.
    const other = await checkPasswordChangeRateLimit(String(victim._id));
    expect(other.allowed).toBe(true);
    expect(other.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS);
  });

  it('is a different counter from sign-in, in both directions', async () => {
    const user = await signedInUser();
    const id = String(user._id);
    const email = 'employee@example.com';

    // Exhaust the password-change limit...
    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS; i += 1) await attempt('NotMyPassword1');
    expect((await checkPasswordChangeRateLimit(id)).allowed).toBe(false);

    // ...and signing in is unaffected. Somebody who cannot recall the password
    // they are replacing must not thereby be locked out of the application.
    expect((await checkLoginRateLimit(email, '')).allowed).toBe(true);
    resetRequestContext();
    expect(
      (await login(jsonRequest('/api/auth/login', { email, password: TEST_PASSWORD }))).status,
    ).toBe(200);

    // And the other way round: failed sign-ins do not consume password-change
    // attempts.
    await clearPasswordChangeRateLimit(id);
    for (let i = 0; i < RATE_LIMIT_MAX_ATTEMPTS; i += 1) await recordFailedLogin(email, '');
    expect((await checkLoginRateLimit(email, '')).allowed).toBe(false);
    expect((await checkPasswordChangeRateLimit(id)).allowed).toBe(true);
  });

  it('ignores the IP address, so moving host does not reset or share the limit', async () => {
    const user = await signedInUser();
    const id = String(user._id);

    await recordFailedPasswordChange(id);
    await recordFailedPasswordChange(id);

    // The counter is a function of the user id alone: these two reads come from
    // "different hosts" as far as the request context is concerned and must
    // agree, which is also why a colleague behind the same office connection
    // cannot be locked out by somebody else's typing.
    setHeader('x-forwarded-for', '203.0.113.5');
    const fromOneHost = await checkPasswordChangeRateLimit(id);
    setHeader('x-forwarded-for', '198.51.100.9');
    const fromAnother = await checkPasswordChangeRateLimit(id);

    expect(fromOneHost.remaining).toBe(RATE_LIMIT_MAX_ATTEMPTS - 2);
    expect(fromAnother.remaining).toBe(fromOneHost.remaining);
  });

  it('stores no password, address or id that could be read back', async () => {
    const user = await signedInUser();
    await attempt('NotMyPassword1');

    const rows = await LoginAttempt.find({}).lean();
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows);
    expect(text).not.toContain('NotMyPassword1');
    expect(text).not.toContain(TEST_PASSWORD);
    expect(text).not.toContain('employee@example.com');
    expect(text).not.toContain(String(user._id));
  });

  it('fails the request rather than skipping the limit when the counter cannot be read', async () => {
    /**
     * FAILING CLOSED
     * ==============
     *
     * A rate limit that cannot be consulted has to stop the request. The
     * tempting alternative -- catch the error, assume no attempts, carry on --
     * turns a transient database fault into an unlimited guessing window, and
     * it would do so silently, which is the worst property a security control
     * can have.
     *
     * So the read is deliberately not wrapped, and this test breaks a storage
     * read to prove the request does not proceed.
     */
    const user = await signedInUser();
    const spy = vi.spyOn(LoginAttempt, 'find').mockImplementation(
      () => { throw new Error('counter store unavailable'); },
    );

    try {
      const res = await attempt(TEST_PASSWORD);
      expect(res.status).not.toBe(200);
      expect(res.status).toBeGreaterThanOrEqual(500);
      // Generic: the storage fault is not described to the caller.
      const body = await readJson<{ error: string }>(res);
      expect(body.error).not.toContain('counter store unavailable');
    } finally {
      spy.mockRestore();
    }

    // The correct password was supplied, and the password is STILL unchanged.
    const fresh = await User.findById(user._id).select('+passwordHash');
    expect(await verifyPassword(TEST_PASSWORD, fresh!.passwordHash)).toBe(true);
  });

  it('still refuses an unauthenticated caller before any of this', async () => {
    resetRequestContext();
    const res = await attempt(TEST_PASSWORD);
    expect(res.status).toBe(401);
    // And recorded nothing: there is no user to count against.
    expect(await LoginAttempt.countDocuments({})).toBe(0);
  });
});

describe('role permissions', () => {
  it('gives a superadmin the privileged permissions and an employee not', () => {
    expect(roleHas('superadmin', 'user:manage')).toBe(true);
    expect(roleHas('superadmin', 'settings:update')).toBe(true);
    expect(roleHas('superadmin', 'invoice:void')).toBe(true);
    expect(roleHas('superadmin', 'invoice:pdf-regenerate')).toBe(true);

    expect(roleHas('employee', 'user:manage')).toBe(false);
    expect(roleHas('employee', 'settings:update')).toBe(false);
    expect(roleHas('employee', 'invoice:void')).toBe(false);
    expect(roleHas('employee', 'invoice:pdf-regenerate')).toBe(false);

    // Both can do the day job.
    for (const role of ['superadmin', 'employee'] as const) {
      expect(roleHas(role, 'invoice:create')).toBe(true);
      expect(roleHas(role, 'invoice:finalise')).toBe(true);
      expect(roleHas(role, 'invoice:download')).toBe(true);
    }
  });

  it('treats an anonymous visitor as having nothing', () => {
    expect(userHas(null, 'invoice:read-own')).toBe(false);
  });

  it('lets a superadmin edit anyone\'s draft, and an employee only their own', () => {
    const admin = { id: 'a', name: 'A', email: 'a@x.com', role: 'superadmin' as const, mustChangePassword: false };
    const emp = { id: 'b', name: 'B', email: 'b@x.com', role: 'employee' as const, mustChangePassword: false };

    expect(canEditDraft(admin, 'someone-else')).toBe(true);
    expect(canEditDraft(emp, 'b')).toBe(true);
    expect(canEditDraft(emp, 'someone-else')).toBe(false);
  });

  it('requireUser and requirePermission throw the right status', async () => {
    await expect(requireUser()).rejects.toBeInstanceOf(AuthError);
    await expect(requireUser()).rejects.toMatchObject({ status: 401 });

    const user = await createTestUser({ role: 'employee' });
    await createSession(String(user._id));

    await expect(requirePermission('invoice:create')).resolves.toMatchObject({ role: 'employee' });
    await expect(requirePermission('user:manage')).rejects.toMatchObject({ status: 403 });
  });
});
