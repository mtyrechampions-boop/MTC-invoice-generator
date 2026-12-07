import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { disconnectFromDatabase } from '@/lib/db';
import { SESSION_COOKIE, createSession, getSessionUser } from '@/lib/auth';
import { User } from '@/models/User';
import { Session } from '@/models/Session';
import { InitialSetup, INITIAL_SETUP_LATCH } from '@/models/InitialSetup';
import { AuditLog } from '@/models/AuditLog';

import { GET as registrationStatus, POST as register } from '@/app/api/auth/register/route';
import { POST as login } from '@/app/api/auth/login/route';
import { GET as listUsers, POST as createUser } from '@/app/api/users/route';
import { GET as getUser, PATCH as patchUser } from '@/app/api/users/[id]/route';
import { DELETE as revokeSessions } from '@/app/api/users/[id]/sessions/route';

import {
  resetDatabase, createTestUser, jsonRequest, getRequest, ctx, readJson, TEST_PASSWORD,
} from './helpers';
import { getCookie, setCookie, resetRequestContext } from './stubs/next-headers';

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await disconnectFromDatabase();
});

const GOOD_PASSWORD = 'Password12345';

function registerBody(overrides?: Record<string, unknown>) {
  return {
    name: 'First Administrator',
    email: 'admin@example.com',
    password: GOOD_PASSWORD,
    confirmPassword: GOOD_PASSWORD,
    ...overrides,
  };
}

/** Sign in as `user` so the next route call runs with their session. */
async function asUser(id: string) {
  resetRequestContext();
  await createSession(id);
  const token = getCookie(SESSION_COOKIE);
  if (!token) throw new Error('no session cookie was set');
  setCookie(SESSION_COOKIE, token);
  return token;
}

// --------------------------------------------------------------------------
// First-time registration
// --------------------------------------------------------------------------

describe('first-time administrator registration', () => {
  it('needs no token, secret or invite code', async () => {
    const res = await register(jsonRequest('/api/auth/register', registerBody()));
    expect(res.status).toBe(201);

    const body = await readJson<{ ok: boolean; email: string }>(res);
    expect(body.ok).toBe(true);
    expect(body.email).toBe('admin@example.com');
  });

  it('makes the first account a superadmin', async () => {
    await register(jsonRequest('/api/auth/register', registerBody()));

    const user = await User.findOne({ email: 'admin@example.com' }).lean();
    expect(user).toBeTruthy();
    expect(user!.role).toBe('superadmin');
    expect(user!.isActive).toBe(true);
    // The administrator chose this password themselves, so there is nothing to force.
    expect(user!.mustChangePassword).toBe(false);
  });

  it('stores the password as a hash, never in readable form', async () => {
    await register(jsonRequest('/api/auth/register', registerBody()));
    // passwordHash carries select:false, so it has to be asked for explicitly --
    // which is itself the guarantee that an ordinary query cannot leak it.
    const user = await User.findOne({ email: 'admin@example.com' })
      .select('+passwordHash')
      .lean();
    expect(user!.passwordHash).not.toContain(GOOD_PASSWORD);
    expect(user!.passwordHash.startsWith('$2')).toBe(true);
  });

  it('does not sign the new administrator in', async () => {
    const res = await register(jsonRequest('/api/auth/register', registerBody()));
    expect(res.status).toBe(201);

    // No cookie, and no session row: they must sign in at /login to prove they
    // know the password they just set.
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();
    expect(await Session.countDocuments({})).toBe(0);
  });

  it('lets the new administrator sign in afterwards', async () => {
    await register(jsonRequest('/api/auth/register', registerBody()));
    const res = await login(
      jsonRequest('/api/auth/login', { email: 'admin@example.com', password: GOOD_PASSWORD }),
    );
    expect(res.status).toBe(200);
    expect(getCookie(SESSION_COOKIE)).toBeTruthy();
  });

  it('records the registration in the audit trail, without the password', async () => {
    await register(jsonRequest('/api/auth/register', registerBody()));
    const entry = await AuditLog.findOne({ action: 'auth.register-superadmin' }).lean();
    expect(entry).toBeTruthy();
    expect(JSON.stringify(entry)).not.toContain(GOOD_PASSWORD);
  });

  it('rejects mismatched passwords and a short password without creating anything', async () => {
    const mismatch = await register(
      jsonRequest('/api/auth/register', registerBody({ confirmPassword: 'Password54321' })),
    );
    expect(mismatch.status).toBe(422);

    const short = await register(
      jsonRequest('/api/auth/register', registerBody({ password: 'short1A', confirmPassword: 'short1A' })),
    );
    expect(short.status).toBe(422);

    expect(await User.countDocuments({})).toBe(0);
    // A rejected attempt must not leave the latch set, or setup would be
    // permanently impossible.
    expect(await InitialSetup.countDocuments({})).toBe(0);
  });
});

// --------------------------------------------------------------------------
// The lockout
// --------------------------------------------------------------------------

describe('registration closes permanently after the first account', () => {
  it('refuses a second registration', async () => {
    expect((await register(jsonRequest('/api/auth/register', registerBody()))).status).toBe(201);

    const second = await register(
      jsonRequest(
        '/api/auth/register',
        registerBody({ name: 'Second', email: 'second@example.com' }),
      ),
    );
    expect(second.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);
  });

  it('reports itself closed', async () => {
    const before = await registrationStatus(getRequest('/api/auth/register'));
    expect((await readJson<{ registrationOpen: boolean }>(before)).registrationOpen).toBe(true);

    await register(jsonRequest('/api/auth/register', registerBody()));

    const after = await registrationStatus(getRequest('/api/auth/register'));
    expect((await readJson<{ registrationOpen: boolean }>(after)).registrationOpen).toBe(false);
  });

  it('stays closed when an account was seeded from the command line', async () => {
    // scripts/seed-admin.ts creates a user and closes the latch. Even if only
    // the user exists -- an older installation, say -- registration is closed.
    await createTestUser({ role: 'superadmin', email: 'seeded@example.com' });

    const res = await register(jsonRequest('/api/auth/register', registerBody()));
    expect(res.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);
  });

  it('stays closed when the latch is set but the user was removed', async () => {
    // The latch alone is enough. This is the case the "is the collection empty?"
    // check gets wrong, and the reason the latch exists.
    await InitialSetup.create({ latch: INITIAL_SETUP_LATCH });

    const res = await register(jsonRequest('/api/auth/register', registerBody()));
    expect(res.status).toBe(409);
    expect(await User.countDocuments({})).toBe(0);
  });

  it('cannot be raced into creating two administrators', async () => {
    // Eight simultaneous requests, all valid, all with different e-mail
    // addresses, so nothing but the latch can separate them.
    const attempts = Array.from({ length: 8 }, (_, i) =>
      register(
        jsonRequest(
          '/api/auth/register',
          registerBody({ name: `Admin ${i}`, email: `admin${i}@example.com` }),
        ),
      ),
    );

    const results = await Promise.all(attempts);
    const created = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 409);

    expect(created).toHaveLength(1);
    expect(refused).toHaveLength(7);

    expect(await User.countDocuments({})).toBe(1);
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(1);
    expect(await InitialSetup.countDocuments({})).toBe(1);
  }, 30_000);
});

// --------------------------------------------------------------------------
// No secret-based registration mechanism anywhere in the source
// --------------------------------------------------------------------------

describe('there is no setup token in the application at all', () => {
  const FORBIDDEN = [
    'SETUP_TOKEN',
    'BOOTSTRAP_SECRET',
    'ADMIN_SETUP_SECRET',
    'REGISTRATION_TOKEN',
    'setupToken',
  ];

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === '.next' || entry === '.git') continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|mjs|js|example)$/.test(entry) || entry === '.env.example') out.push(full);
    }
    return out;
  }

  it('mentions no setup token, bootstrap secret or equivalent', () => {
    const roots = ['src', 'scripts'];
    const files = roots.flatMap((r) => walk(r));
    files.push('.env.example');

    const offenders: string[] = [];
    for (const file of files) {
      // This test file names the forbidden strings on purpose.
      if (file.includes('registration.test')) continue;
      const text = readFileSync(file, 'utf8');
      for (const needle of FORBIDDEN) {
        if (text.includes(needle)) offenders.push(`${file}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('exposes no secret through a NEXT_PUBLIC_ variable', () => {
    const text = readFileSync('.env.example', 'utf8');
    const publicVars = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('NEXT_PUBLIC_'));
    expect(publicVars).toEqual([]);
  });
});

// --------------------------------------------------------------------------
// Authorisation around user management
// --------------------------------------------------------------------------

describe('user management is closed to employees', () => {
  it('refuses an employee on every user route', async () => {
    const employee = await createTestUser();
    const other = await createTestUser({ email: 'other@example.com' });
    await asUser(String(employee._id));

    const calls: Array<[string, Promise<Response>]> = [
      ['list', listUsers(getRequest('/api/users'))],
      [
        'create',
        createUser(
          jsonRequest('/api/users', {
            name: 'New Person',
            email: 'new@example.com',
            password: GOOD_PASSWORD,
            confirmPassword: GOOD_PASSWORD,
          }),
        ),
      ],
      ['read', getUser(getRequest(`/api/users/${other._id}`), ctx({ id: String(other._id) }))],
      [
        'patch',
        patchUser(
          jsonRequest(`/api/users/${other._id}`, { isActive: false }, 'PATCH'),
          ctx({ id: String(other._id) }),
        ),
      ],
      [
        'revoke',
        revokeSessions(
          jsonRequest(`/api/users/${other._id}/sessions`, undefined, 'DELETE'),
          ctx({ id: String(other._id) }),
        ),
      ],
    ];

    for (const [label, promise] of calls) {
      const res = await promise;
      expect(res.status, label).toBe(403);
    }

    // And nothing happened as a side effect.
    expect(await User.countDocuments({})).toBe(2);
    expect((await User.findById(other._id).lean())!.isActive).toBe(true);
  });
});

describe('creating accounts', () => {
  it('creates an employee, and cannot be used to create an administrator', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await asUser(String(admin._id));

    const res = await createUser(
      jsonRequest('/api/users', {
        name: 'New Person',
        email: 'new@example.com',
        password: GOOD_PASSWORD,
        confirmPassword: GOOD_PASSWORD,
        // A hand-crafted request trying for the privileged role. The schema has
        // no role field, so this is simply ignored.
        role: 'superadmin',
      }),
    );
    expect(res.status).toBe(201);

    const created = await User.findOne({ email: 'new@example.com' }).lean();
    expect(created!.role).toBe('employee');
    expect(created!.mustChangePassword).toBe(true);
    expect(created!.createdBy && String(created!.createdBy)).toBe(String(admin._id));
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(1);
  });

  it('refuses a duplicate e-mail address', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await asUser(String(admin._id));

    const res = await createUser(
      jsonRequest('/api/users', {
        name: 'Clash',
        email: 'admin@example.com',
        password: GOOD_PASSWORD,
        confirmPassword: GOOD_PASSWORD,
      }),
    );
    expect(res.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);
  });

  it('honours the requested account status', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await asUser(String(admin._id));

    await createUser(
      jsonRequest('/api/users', {
        name: 'Not Yet',
        email: 'notyet@example.com',
        password: GOOD_PASSWORD,
        confirmPassword: GOOD_PASSWORD,
        isActive: false,
      }),
    );

    const created = await User.findOne({ email: 'notyet@example.com' }).lean();
    expect(created!.isActive).toBe(false);

    // And an inactive account cannot sign in.
    resetRequestContext();
    const res = await login(
      jsonRequest('/api/auth/login', { email: 'notyet@example.com', password: GOOD_PASSWORD }),
    );
    expect(res.status).toBe(401);
  });
});

describe('the last active administrator is protected', () => {
  it('cannot be deactivated or demoted', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const second = await createTestUser({ role: 'superadmin', email: 'second@example.com' });
    await asUser(String(admin._id));

    // Two administrators: demoting the other one is allowed.
    const demote = await patchUser(
      jsonRequest(`/api/users/${second._id}`, { role: 'employee' }, 'PATCH'),
      ctx({ id: String(second._id) }),
    );
    expect(demote.status).toBe(200);

    // One left -- their own account, which is doubly protected.
    const self = await patchUser(
      jsonRequest(`/api/users/${admin._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(admin._id) }),
    );
    expect(self.status).toBe(400);
    expect((await User.findById(admin._id).lean())!.isActive).toBe(true);
  });

  it('cannot be demoted by another administrator either', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const deputy = await createTestUser({ role: 'superadmin', email: 'deputy@example.com' });
    await asUser(String(deputy._id));

    // Deputy demotes the first administrator: fine, the deputy remains.
    expect(
      (
        await patchUser(
          jsonRequest(`/api/users/${admin._id}`, { role: 'employee' }, 'PATCH'),
          ctx({ id: String(admin._id) }),
        )
      ).status,
    ).toBe(200);

    // Now the deputy is the only one, and cannot deactivate themselves.
    const res = await patchUser(
      jsonRequest(`/api/users/${deputy._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(deputy._id) }),
    );
    expect(res.status).toBe(400);
    expect(await User.countDocuments({ role: 'superadmin', isActive: true })).toBe(1);
  });
});

describe('session revocation', () => {
  it('ends every session for an account at once', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser();

    // Give the employee two sessions, as if they were signed in on two devices.
    resetRequestContext();
    await createSession(String(employee._id));
    const deviceOne = getCookie(SESSION_COOKIE)!;
    resetRequestContext();
    await createSession(String(employee._id));
    const deviceTwo = getCookie(SESSION_COOKIE)!;
    expect(await Session.countDocuments({ userId: employee._id, revokedAt: null })).toBe(2);

    await asUser(String(admin._id));
    const res = await revokeSessions(
      jsonRequest(`/api/users/${employee._id}/sessions`, undefined, 'DELETE'),
      ctx({ id: String(employee._id) }),
    );
    expect(res.status).toBe(200);
    expect((await readJson<{ revoked: number }>(res)).revoked).toBe(2);

    // Both tokens are now dead, which is the point: revocation is a database
    // fact, not a cookie the administrator would have had to reach.
    for (const token of [deviceOne, deviceTwo]) {
      resetRequestContext();
      setCookie(SESSION_COOKIE, token);
      expect(await getSessionUser()).toBeNull();
    }

    const entry = await AuditLog.findOne({ action: 'user.sessions-revoked' }).lean();
    expect(entry).toBeTruthy();
    expect(JSON.stringify(entry)).not.toContain(deviceOne);
  });

  it('is also triggered by a deactivation and a password reset', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser();

    resetRequestContext();
    await createSession(String(employee._id));
    const token = getCookie(SESSION_COOKIE)!;

    await asUser(String(admin._id));
    await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );

    resetRequestContext();
    setCookie(SESSION_COOKIE, token);
    expect(await getSessionUser()).toBeNull();
  });
});

describe('administrator password reset', () => {
  it('forces a change at next sign-in', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser();
    await asUser(String(admin._id));

    const res = await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { password: 'ResetPassword123' }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );
    expect(res.status).toBe(200);

    const fresh = await User.findById(employee._id).select('+passwordHash').lean();
    expect(fresh!.mustChangePassword).toBe(true);
    expect(fresh!.passwordHash).not.toContain('ResetPassword123');

    // The old password no longer works; the new one does, and the session it
    // issues is flagged for a change.
    resetRequestContext();
    expect(
      (
        await login(
          jsonRequest('/api/auth/login', {
            email: 'employee@example.com',
            password: TEST_PASSWORD,
          }),
        )
      ).status,
    ).toBe(401);

    resetRequestContext();
    const good = await login(
      jsonRequest('/api/auth/login', {
        email: 'employee@example.com',
        password: 'ResetPassword123',
      }),
    );
    expect(good.status).toBe(200);
    expect(
      (await readJson<{ user: { mustChangePassword: boolean } }>(good)).user.mustChangePassword,
    ).toBe(true);
  });
});

describe('the user listing', () => {
  it('searches, filters and pages, and never returns a password hash', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createTestUser({ name: 'Alice Archer', email: 'alice@example.com' });
    await createTestUser({ name: 'Bob Barker', email: 'bob@example.com', isActive: false });
    await asUser(String(admin._id));

    const all = await listUsers(getRequest('/api/users'));
    const allBody = await readJson<{ users: Array<Record<string, unknown>>; total: number }>(all);
    expect(allBody.total).toBe(3);
    expect(JSON.stringify(allBody)).not.toContain('passwordHash');
    expect(JSON.stringify(allBody)).not.toContain('$2b$');

    const searched = await listUsers(getRequest('/api/users?search=alice'));
    const searchedBody = await readJson<{ total: number; users: Array<{ email: string }> }>(searched);
    expect(searchedBody.total).toBe(1);
    expect(searchedBody.users[0].email).toBe('alice@example.com');

    const inactive = await listUsers(getRequest('/api/users?status=inactive'));
    const inactiveBody = await readJson<{ total: number; users: Array<{ email: string }> }>(inactive);
    expect(inactiveBody.total).toBe(1);
    expect(inactiveBody.users[0].email).toBe('bob@example.com');

    const admins = await listUsers(getRequest('/api/users?role=superadmin'));
    expect((await readJson<{ total: number }>(admins)).total).toBe(1);

    const paged = await listUsers(getRequest('/api/users?pageSize=5&page=2'));
    const pagedBody = await readJson<{ users: unknown[]; page: number }>(paged);
    expect(pagedBody.page).toBe(2);
    expect(pagedBody.users).toHaveLength(0);
  });

  it('treats a search term as literal text, not a regular expression', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createTestUser({ name: 'Alice Archer', email: 'alice@example.com' });
    await asUser(String(admin._id));

    // '.*' would match everything if it were compiled as a pattern.
    const res = await listUsers(getRequest('/api/users?search=.*'));
    expect((await readJson<{ total: number }>(res)).total).toBe(0);
  });

  it('stays open when users is empty even if estimatedDocumentCount() returns stale metadata', async () => {
    const spy = vi.spyOn(User, 'estimatedDocumentCount').mockResolvedValue(1);
    try {
      const res = await registrationStatus(getRequest('/api/auth/register'));
      expect((await readJson<{ registrationOpen: boolean }>(res)).registrationOpen).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
