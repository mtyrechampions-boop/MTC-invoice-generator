import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  isAtlasMongoUri,
  validateAtlasDevDatabaseConfig,
  disconnectFromDatabase,
} from '@/lib/db';
import {
  isLocalDevTargetingProduction,
  isProductionReadOnlyMode,
  areBackgroundWorkersDisabled,
  assertScopedBulkMutation,
  assertMaintenanceScriptAllowed,
} from '@/lib/write-guard';
import { Session, LocalSession } from '@/models/Session';
import { LoginAttempt } from '@/models/LoginAttempt';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { CompanySettings } from '@/models/CompanySettings';
import {
  SESSION_COOKIE,
  createSession,
  getSessionUser,
  destroySession,
  revokeAllSessionsForUser,
  clearLoginRateLimit,
} from '@/lib/auth';
import { getCompanySettings } from '@/features/invoice/service';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { POST as register } from '@/app/api/auth/register/route';
import { GET as listInvoicesRoute, POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice, DELETE as deleteInvoice } from '@/app/api/invoices/[id]/route';
import { PUT as putSettings } from '@/app/api/settings/route';
import { GET as listUsers } from '@/app/api/users/route';
import {
  resetDatabase,
  createTestUser,
  jsonRequest,
  getRequest,
  ctx,
  readJson,
  draftPayload,
  TEST_PASSWORD,
} from './helpers';
import { getCookie, setCookie, resetRequestContext } from './stubs/next-headers';

beforeEach(async () => {
  await resetDatabase();
  await LocalSession.deleteMany({});
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await LocalSession.deleteMany({});
  await disconnectFromDatabase();
});

describe('Atlas development URI and database validation', () => {
  it('accepts valid Atlas SRV and non-loopback cluster URIs targeting mtc_invoice_generator', () => {
    expect(isAtlasMongoUri('mongodb+srv://user:pass@cluster0.abcde.mongodb.net/mtc_invoice_generator')).toBe(true);
    expect(isAtlasMongoUri('mongodb://shard0.abcde.mongodb.net:27017,shard1.abcde.mongodb.net:27017/mtc_invoice_generator')).toBe(true);

    const valid = validateAtlasDevDatabaseConfig({
      uri: 'mongodb+srv://local_dev:sup3rSecret@cluster0.abcde.mongodb.net/mtc_invoice_generator?retryWrites=true',
      dbName: 'mtc_invoice_generator',
      expectedHost: 'cluster0.abcde.mongodb.net',
    });
    expect(valid.dbName).toBe('mtc_invoice_generator');
  });

  it('rejects loopback/local MongoDB URIs, wrong dbNames, host mismatches, and never leaks credentials', () => {
    const cases = [
      { uri: '', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb://localhost:27017/mtc_invoice_generator', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb://[::1]:27017/mtc_invoice_generator', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb+srv://u:sup3rSecretPass@cluster0.abcde.mongodb.net/mtc_invoice_generator', dbName: 'mtc_invoice_generator_local' },
      { uri: 'mongodb+srv://u:sup3rSecretPass@cluster0.abcde.mongodb.net/mtc_invoice_generator_dev', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb+srv://u:sup3rSecretPass@other.abcde.mongodb.net/mtc_invoice_generator', dbName: 'mtc_invoice_generator', expectedHost: 'cluster0.abcde.mongodb.net' },
    ];

    for (const c of cases) {
      let msg = '';
      try {
        validateAtlasDevDatabaseConfig(c);
      } catch (err) {
        msg = err instanceof Error ? err.message : String(err);
      }
      expect(msg).toBeTruthy();
      expect(msg).not.toContain('sup3rSecretPass');
      expect(msg).not.toContain('mongodb+srv://');
    }
  });

  it('enforces Atlas validation in connectToDatabase when MTC_ATLAS_DEV=true', async () => {
    await disconnectFromDatabase();
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MONGODB_URI', 'mongodb://127.0.0.1:27017/mtc_invoice_generator');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    const { connectToDatabase: connectFresh, DatabaseConfigError: FreshConfigError } = await import('@/lib/db');
    await expect(connectFresh()).rejects.toBeInstanceOf(FreshConfigError);
  });
});

describe('authorized local Atlas mode (full Superadmin permissions, employee RBAC preserved)', () => {
  function enableAuthorizedAtlasEnv() {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');
    vi.stubEnv('MTC_DISABLE_WORKERS', 'true');
  }

  it('allows Superadmin login, session creation in sessions_local, and full invoice/settings/user ops', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'superadmin@example.com' });
    const emp = await createTestUser({ role: 'employee', email: 'employee@example.com' });

    // Seed a live production session to verify local login/logout never touches it
    const prodHash = createHash('sha256').update('live-prod-session').digest('hex');
    await Session.create({
      sessionTokenHash: prodHash,
      userId: admin._id,
      expiresAt: new Date(Date.now() + 3_600_000),
      lastActivityAt: new Date(),
    });

    enableAuthorizedAtlasEnv();
    expect(isLocalDevTargetingProduction()).toBe(true);
    expect(isProductionReadOnlyMode()).toBe(false);
    expect(areBackgroundWorkersDisabled()).toBe(true);

    // Superadmin login succeeds (no auth:login-session block!)
    const loginRes = await login(
      jsonRequest('/api/auth/login', { email: 'superadmin@example.com', password: TEST_PASSWORD }),
    );
    expect(loginRes.status).toBe(200);
    expect(getCookie(SESSION_COOKIE)).toBeTruthy();
    expect(await LocalSession.countDocuments({ userId: admin._id, revokedAt: null })).toBe(1);

    // Superadmin can create a draft, update settings, and list users
    const createRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    expect(createRes.status).toBe(201);
    const { id: adminDraftId } = await readJson<{ id: string }>(createRes);

    const currentSettings = await getCompanySettings();
    const settingsRes = await putSettings(
      jsonRequest(
        '/api/settings',
        {
          company: {
            companyName: 'Mobile Tyre Champions Ltd.',
            companyRegistration: currentSettings.companyRegistration,
            accountName: currentSettings.accountName,
            sortCode: currentSettings.sortCode,
            accountNumber: currentSettings.accountNumber,
            phoneNumber: currentSettings.phoneNumber,
            website: currentSettings.website,
            email: currentSettings.email,
            footerSafetyNotice: currentSettings.footerSafetyNotice,
            footerPromoLine: currentSettings.footerPromoLine,
            footerAddressLine: currentSettings.footerAddressLine,
          },
        },
        'PUT',
      ),
    );
    expect(settingsRes.status).toBe(200);

    const usersRes = await listUsers(getRequest('/api/users'));
    expect(usersRes.status).toBe(200);

    // Local logout revokes only sessions_local, leaving production `sessions` intact
    const outRes = await logout(jsonRequest('/api/auth/logout'));
    expect(outRes.status).toBe(200);
    const prodStillLive = await Session.findOne({ sessionTokenHash: prodHash }).lean();
    expect(prodStillLive?.revokedAt).toBeNull();

    // Employee permissions and draft ownership restrictions remain strictly enforced
    resetRequestContext();
    const empLogin = await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );
    expect(empLogin.status).toBe(200);
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(200);
    expect((await listUsers(getRequest('/api/users'))).status).toBe(403);
    expect(
      (
        await putSettings(
          jsonRequest('/api/settings', { company: { companyName: 'Unauthorized' } }, 'PUT'),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await updateInvoice(
          jsonRequest(`/api/invoices/${adminDraftId}`, draftPayload({ amountPaid: '5.00' }), 'PUT'),
          ctx({ id: adminDraftId }),
        )
      ).status,
    ).toBe(403);

    // Clean up test user id reference
    expect(emp._id).toBeTruthy();
  });
});

describe('optional MTC_ATLAS_READ_ONLY=true write guard', () => {
  function enableExplicitReadOnlyEnv() {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');
    vi.stubEnv('MTC_ATLAS_READ_ONLY', 'true');
    vi.stubEnv('MTC_DISABLE_WORKERS', 'true');
  }

  it('blocks writes when MTC_ATLAS_READ_ONLY=true while keeping reads functional', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'prod-admin@example.com' });
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');
    await createSession(String(admin._id));
    const token = getCookie(SESSION_COOKIE)!;

    enableExplicitReadOnlyEnv();
    setCookie(SESSION_COOKIE, token);
    expect(isProductionReadOnlyMode()).toBe(true);

    const listRes = await listInvoicesRoute(getRequest('/api/invoices'));
    expect(listRes.status).toBe(200);

    const settingsDoc = await getCompanySettings();
    expect(settingsDoc.singleton).toBe('company');
    expect(await CompanySettings.countDocuments({})).toBe(0);

    const createRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    expect(createRes.status).toBe(403);
    expect(await Invoice.countDocuments({})).toBe(0);

    const regRes = await register(
      jsonRequest('/api/auth/register', {
        name: 'Dup Admin',
        email: 'dup@example.com',
        password: TEST_PASSWORD,
        confirmPassword: TEST_PASSWORD,
      }),
    );
    expect(regRes.status).toBe(403);

    const loginRes = await login(
      jsonRequest('/api/auth/login', { email: 'prod-admin@example.com', password: TEST_PASSWORD }),
    );
    expect(loginRes.status).toBe(403);
    expect(await AuditLog.countDocuments({})).toBe(0);

    await expect(
      Invoice.create({
        status: 'draft',
        invoiceDate: new Date(),
        createdBy: admin._id,
        updatedBy: admin._id,
      }),
    ).rejects.toMatchObject({ name: 'WriteBlockedError', status: 403 });

    const resolved = await getSessionUser();
    expect(resolved?.email).toBe('prod-admin@example.com');
  });

  it('skips ensureIndexes() on connect when MTC_ATLAS_READ_ONLY=true', async () => {
    await disconnectFromDatabase();
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', '');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');
    vi.stubEnv('MTC_ATLAS_READ_ONLY', 'true');

    const { User } = await import('@/models/User');
    const syncSpy = vi.spyOn(User, 'syncIndexes');
    const { connectToDatabase: connectFresh, disconnectFromDatabase: disconnectFresh } = await import('@/lib/db');
    await connectFresh();
    expect(syncSpy).not.toHaveBeenCalled();
    await disconnectFresh();
  });
});

describe('local session isolation (`sessions_local` vs production `sessions`)', () => {
  it('stores, verifies, rotates, and revokes local sessions without touching production sessions', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });

    const prodHash = createHash('sha256').update('prod-live-token').digest('hex');
    await Session.create({
      sessionTokenHash: prodHash,
      userId: admin._id,
      expiresAt: new Date(Date.now() + 3_600_000),
      lastActivityAt: new Date(),
    });

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    await createSession(String(admin._id));
    expect(await LocalSession.countDocuments({ userId: admin._id, revokedAt: null })).toBe(1);
    expect(await Session.countDocuments({ userId: admin._id })).toBe(1);

    const localUser = await getSessionUser();
    expect(localUser?.email).toBe('admin@example.com');

    await destroySession();
    expect(await LocalSession.countDocuments({ userId: admin._id, revokedAt: null })).toBe(0);
    const prodStillLive = await Session.findOne({ sessionTokenHash: prodHash }).lean();
    expect(prodStillLive?.revokedAt).toBeNull();

    await createSession(String(admin._id));
    await revokeAllSessionsForUser(String(admin._id), 'local-cleanup');
    expect(await LocalSession.countDocuments({ userId: admin._id, revokedAt: null })).toBe(0);
    const prodAfterRevoke = await Session.findOne({ sessionTokenHash: prodHash }).lean();
    expect(prodAfterRevoke?.revokedAt).toBeNull();
  });
});

describe('scoped deleteMany/updateMany, maintenance script guards, and Superadmin delete RBAC', () => {
  it('blocks unscoped deleteMany({}) and updateMany({}) outside test env while allowing scoped rate-limit cleanup', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    expect(() => assertScopedBulkMutation('deleteMany', {})).toThrow();
    expect(() => assertScopedBulkMutation('updateMany', {})).toThrow();
    expect(() => assertScopedBulkMutation('deleteMany', null)).toThrow();
    expect(() => assertScopedBulkMutation('deleteMany', { key: { $in: ['abc'] } })).not.toThrow();

    await expect(LoginAttempt.deleteMany({})).rejects.toMatchObject({ name: 'WriteBlockedError' });
    await expect(clearLoginRateLimit('superadmin@example.com', '127.0.0.1')).resolves.toBeUndefined();
  });

  it('keeps maintenance/migration scripts blocked against production unless explicitly authorized', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');
    vi.stubEnv('MTC_ALLOW_MAINTENANCE_SCRIPT', '');

    expect(() => assertMaintenanceScriptAllowed('seed-admin', false)).toThrow();
    expect(() => assertMaintenanceScriptAllowed('confirm-calculation-rule', true)).not.toThrow();

    vi.stubEnv('MTC_ALLOW_MAINTENANCE_SCRIPT', 'true');
    expect(() => assertMaintenanceScriptAllowed('seed-admin', false)).not.toThrow();
  });

  it('allows Superadmin draft deletion and preserves anonymous/employee delete restrictions', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const emp = await createTestUser({ role: 'employee', email: 'emp@example.com' });

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_ATLAS_DEV', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    // Create a draft as superadmin
    await createSession(String(admin._id));
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    // Anonymous caller cannot delete
    resetRequestContext();
    const anonDel = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(anonDel.status).toBe(401);

    // Employee cannot delete superadmin's draft
    await createSession(String(emp._id));
    const empDel = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(empDel.status).toBe(403);

    // Superadmin can delete the draft
    await createSession(String(admin._id));
    const adminDel = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(adminDel.status).toBe(200);
    expect(await Invoice.findById(id)).toBeNull();
  });
});
