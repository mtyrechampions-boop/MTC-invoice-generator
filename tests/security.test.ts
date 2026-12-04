import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/lib/auth';
import { disconnectFromDatabase, redactUri } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { User } from '@/models/User';
import { closeBrowser } from '@/lib/pdf';

import { POST as login } from '@/app/api/auth/login/route';
import { POST as changePassword } from '@/app/api/auth/change-password/route';
import { GET as registrationStatus, POST as register } from '@/app/api/auth/register/route';
import { GET as listInvoicesRoute, POST as createInvoice } from '@/app/api/invoices/route';
import { GET as getInvoice, PUT as updateInvoice, DELETE as deleteInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { POST as voidRoute } from '@/app/api/invoices/[id]/void/route';
import { GET as downloadPdf, POST as regeneratePdf } from '@/app/api/invoices/[id]/pdf/route';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import { GET as getSettings, PUT as putSettings } from '@/app/api/settings/route';
import { GET as dashboardRoute } from '@/app/api/dashboard/route';
import { GET as listUsers, POST as createUser } from '@/app/api/users/route';
import { PATCH as patchUser } from '@/app/api/users/[id]/route';

import {
  resetDatabase, createTestUser, confirmCalculationRule, unconfirmCalculationRule,
  jsonRequest, getRequest,
  ctx, readJson, draftPayload, TEST_PASSWORD,
} from './helpers';
import { resetRequestContext, setCookie, getCookie } from './stubs/next-headers';

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

beforeEach(async () => {
  await resetDatabase();
});

const SOME_ID = '0123456789abcdef01234567';

describe('every API route refuses an anonymous caller', () => {
  it('returns 401, with no data in the body', async () => {
    const calls: Array<[string, Promise<Response>]> = [
      ['GET /invoices', listInvoicesRoute(getRequest('/api/invoices'))],
      ['POST /invoices', createInvoice(jsonRequest('/api/invoices', draftPayload()))],
      ['GET /invoices/:id', getInvoice(getRequest(`/api/invoices/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PUT /invoices/:id', updateInvoice(jsonRequest(`/api/invoices/${SOME_ID}`, draftPayload(), 'PUT'), ctx({ id: SOME_ID }))],
      ['DELETE /invoices/:id', deleteInvoice(jsonRequest(`/api/invoices/${SOME_ID}`, undefined, 'DELETE'), ctx({ id: SOME_ID }))],
      ['POST finalise', finaliseRoute(jsonRequest(`/api/invoices/${SOME_ID}/finalise`, { ...draftPayload(), confirmed: true }), ctx({ id: SOME_ID }))],
      ['POST void', voidRoute(jsonRequest(`/api/invoices/${SOME_ID}/void`, { reason: 'x' }), ctx({ id: SOME_ID }))],
      ['GET pdf', downloadPdf(getRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
      ['POST pdf', regeneratePdf(jsonRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
      ['POST calculate', calculateRoute(jsonRequest('/api/invoices/calculate', draftPayload()))],
      ['GET settings', getSettings(getRequest('/api/settings'))],
      ['PUT settings', putSettings(jsonRequest('/api/settings', {}, 'PUT'))],
      ['GET dashboard', dashboardRoute(getRequest('/api/dashboard'))],
      ['GET users', listUsers(getRequest('/api/users'))],
      ['POST users', createUser(jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'employee', password: 'Password1234' }))],
      ['PATCH users/:id', patchUser(jsonRequest(`/api/users/${SOME_ID}`, { name: 'X' }, 'PATCH'), ctx({ id: SOME_ID }))],
    ];

    for (const [label, promise] of calls) {
      const res = await promise;
      expect(res.status, label).toBe(401);
      const text = await res.text();
      expect(text, label).not.toContain('mongodb');
      expect(text, label).not.toContain('passwordHash');
    }

    // Nothing was written.
    expect(await Invoice.countDocuments({})).toBe(0);
  }, 120_000);

  it('refuses a forged or revoked session cookie', async () => {
    const user = await createTestUser();

    resetRequestContext();
    setCookie(SESSION_COOKIE, 'forged-token-that-was-never-issued');
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);

    // A valid token for a now-deactivated account is equally useless.
    resetRequestContext();
    await createSession(String(user._id));
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(200);

    await User.updateOne({ _id: user._id }, { $set: { isActive: false } });
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });
});

describe('an employee cannot reach a superadmin capability', () => {
  beforeEach(async () => {
    const employee = await createTestUser({ role: 'employee' });
    await createSession(String(employee._id));
  });

  it('is refused with 403 on the server, whatever the UI shows', async () => {
    const forbidden: Array<[string, Promise<Response>]> = [
      ['GET users', listUsers(getRequest('/api/users'))],
      ['POST users', createUser(jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'superadmin', password: 'Password1234' }))],
      ['PATCH users/:id', patchUser(jsonRequest(`/api/users/${SOME_ID}`, { role: 'superadmin' }, 'PATCH'), ctx({ id: SOME_ID }))],
      ['PUT settings', putSettings(jsonRequest('/api/settings', { calculation: { calculationRuleId: 'gross-equals-value', vatRatePercent: 0, calculationRuleConfirmed: true } }, 'PUT'))],
      ['POST void', voidRoute(jsonRequest(`/api/invoices/${SOME_ID}/void`, { reason: 'x' }), ctx({ id: SOME_ID }))],
      ['POST regenerate pdf', regeneratePdf(jsonRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
    ];

    for (const [label, promise] of forbidden) {
      const res = await promise;
      expect(res.status, label).toBe(403);
    }

    // In particular, the privilege escalation attempt changed nothing.
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(0);
  });

  it('cannot confirm the calculation rule and so cannot unblock finalisation', async () => {
    // Start from the blocked state, so the test is about whether an employee can
    // lift the block rather than about what the default happens to be.
    await unconfirmCalculationRule();

    const res = await putSettings(
      jsonRequest('/api/settings', {
        calculation: {
          calculationRuleId: 'gross-is-value-plus-vat',
          vatRatePercent: 20,
          calculationRuleConfirmed: true,
        },
      }, 'PUT'),
    );
    expect(res.status).toBe(403);

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    const finalise = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(finalise.status).toBe(409);
  });

  it('may read settings, because the company details pre-fill every invoice', async () => {
    const res = await getSettings(getRequest('/api/settings'));
    expect(res.status).toBe(200);
  });
});

describe("one employee cannot overwrite another's draft", () => {
  it('refuses the edit and the delete with 403, but a superadmin may', async () => {
    const alice = await createTestUser({ email: 'alice@example.com' });
    const bob = await createTestUser({ email: 'bob@example.com' });
    const admin = await createTestUser({ email: 'admin@example.com', role: 'superadmin' });

    await createSession(String(alice._id));
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    await createSession(String(bob._id));
    const edit = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '999.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edit.status).toBe(403);

    const remove = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(remove.status).toBe(403);

    const untouched = await Invoice.findById(id).lean();
    expect(untouched!.amountPaidPence).toBe(0);

    // Bob may still read it: employees are authorised to see the invoice record.
    expect((await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }))).status).toBe(200);

    await createSession(String(admin._id));
    const adminEdit = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '10.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(adminEdit.status).toBe(200);
  });
});

describe('NoSQL injection', () => {
  it('rejects operator objects in a login body instead of matching any user', async () => {
    await createTestUser({ email: 'victim@example.com' });

    const payloads = [
      { email: { $ne: null }, password: { $ne: null } },
      { email: { $gt: '' }, password: 'anything' },
      { email: 'victim@example.com', password: { $regex: '.*' } },
      { email: { $where: '1 == 1' }, password: 'x' },
    ];

    for (const body of payloads) {
      const res = await login(jsonRequest('/api/auth/login', body));
      expect([401, 422]).toContain(res.status);
      expect(res.status, JSON.stringify(body)).not.toBe(200);
    }
  });

  it('rejects operator objects in an invoice body', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const bodies = [
      draftPayload({ amountPaid: { $ne: null } }),
      draftPayload({ customer: { name: { $gt: '' }, address: 'x' } }),
      draftPayload({ items: [{ partNumber: 'x', description: 'y', quantity: { $ne: 1 }, price: '1' }] }),
      draftPayload({ invoiceDate: { $ne: null } }),
    ];

    for (const body of bodies) {
      const res = await createInvoice(jsonRequest('/api/invoices', body));
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await Invoice.countDocuments({})).toBe(0);
  });

  it('treats an injected search term as text, not as a query', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));

    for (const term of ['{"$ne":null}', '$where', '.*', '{"$gt":""}', "'; return true; //"]) {
      const res = await listInvoicesRoute(
        getRequest(`/api/invoices?search=${encodeURIComponent(term)}`),
      );
      expect(res.status, term).toBe(200);
      const page = await readJson<{ total: number }>(res);
      // The invoice exists, but none of these terms is in its text.
      expect(page.total, term).toBe(0);
    }
  });

  it('rejects a malformed id rather than passing it to a query', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    for (const id of ['../../etc/passwd', '{"$ne":null}', 'null', 'x'.repeat(200), '']) {
      const res = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
      expect([404, 422], id).toContain(res.status);
    }
  });
});

describe('input validation limits', () => {
  it('refuses a body that is not JSON', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const res = await createInvoice(
      new Request('http://localhost:3000/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'this is not json',
      }),
    );
    expect(res.status).toBe(422);
  });

  it('refuses over-long text and too many lines', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const longName = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: 'x'.repeat(5_000), address: 'y' } })),
    );
    expect(longName.status).toBe(422);

    const tooManyLines = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: Array.from({ length: 500 }, () => ({
          partNumber: 'P', description: 'D', quantity: '1', price: '1.00',
        })),
      })),
    );
    expect(tooManyLines.status).toBe(422);
  });

  it('stores typed text as text, so a script tag cannot become markup', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const payload = '<script>alert(1)</script>';
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: payload, address: 'x' } })),
    );
    expect(created.status).toBe(201);

    const { id } = await readJson<{ id: string }>(created);
    const invoice = await Invoice.findById(id).lean();
    // Kept verbatim in the database -- React escapes it on output, and the PDF
    // renderer uses the same React template, so it is never interpreted.
    expect(invoice!.customerDetails!.name).toBe(payload);

    // The API answers as JSON, which a browser will not execute as markup.
    const res = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    expect(res.headers.get('content-type')).toContain('application/json');

    // And the invoice template escapes it, so it reaches neither the preview nor
    // the PDF as markup. This is the assertion that matters: the same React
    // component renders both.
    const { renderInvoiceHtml } = await import('@/features/invoice/render-html');
    const { invoiceToRenderModel } = await import('@/features/invoice/service');
    const model = await invoiceToRenderModel((await Invoice.findById(id))!);
    const html = await renderInvoiceHtml(model);

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  }, 60_000);
});

describe('first-run registration cannot be used as a back door', () => {
  it('is open only while the installation has no accounts, and needs no token', async () => {
    const open = await registrationStatus(getRequest('/api/auth/register'));
    expect(open.status).toBe(200);
    expect((await readJson<{ registrationOpen: boolean }>(open)).registrationOpen).toBe(true);

    const created = await register(
      jsonRequest('/api/auth/register', {
        name: 'First Admin',
        email: 'admin@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(created.status).toBe(201);
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(1);

    // Registering does not sign anyone in: the first administrator has to prove
    // they know the password they just chose.
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    // The door closes behind it, and stays closed.
    const again = await register(
      jsonRequest('/api/auth/register', {
        name: 'Second Admin',
        email: 'second@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(again.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);

    const closed = await registrationStatus(getRequest('/api/auth/register'));
    expect((await readJson<{ registrationOpen: boolean }>(closed)).registrationOpen).toBe(false);
  });

  it('refuses once any account exists, even before the latch is written', async () => {
    // Seeding an administrator from the command line creates a user without
    // going through the endpoint. Registration must still be closed: the
    // endpoint checks for existing users as well as for the latch.
    await createTestUser({ role: 'superadmin', email: 'seeded@example.com' });

    const res = await register(
      jsonRequest('/api/auth/register', {
        name: 'Intruder',
        email: 'intruder@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(res.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);
  });
});

describe('nothing sensitive leaks to the browser', () => {
  it('redacts credentials from a connection string', () => {
    const redacted = redactUri('mongodb+srv://user:sup3rSecret@cluster0.abcde.mongodb.net/db');
    expect(redacted).not.toContain('sup3rSecret');
    expect(redacted).not.toContain('user:');
  });

  it('never returns a password hash', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const res = await listUsers(getRequest('/api/users'));
    const body = await res.text();
    expect(body).not.toContain('passwordHash');
    expect(body).not.toContain('$2a$');
    expect(body).not.toContain('$2b$');
  });

  it('never returns the session secret, the Mongo URI or a GridFS path', async () => {
    await confirmCalculationRule();
    const user = await createTestUser();
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const detail = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    const body = await detail.text();

    expect(body).not.toContain(process.env.SESSION_SECRET!);
    expect(body).not.toContain('mongodb://');
    expect(body).not.toContain('mongodb+srv://');
    // The PDF is addressed only through the authenticated route, never by a
    // storage path or a public URL.
    expect(body).not.toContain('invoicePdfs');
    expect(body).not.toContain('pdfFileId');
  }, 120_000);

  it('reports an internal failure as a generic 500', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    // A deliberately impossible id length throws inside the handler.
    const res = await getInvoice(getRequest('/api/invoices/zzz'), ctx({ id: 'zzz' }));
    const body = await res.text();
    expect(body).not.toMatch(/at \w+ \(/); // No stack frames.
    expect(body).not.toContain('node_modules');
    expect(body).not.toContain('C:\\');
  });
});

describe('session cookie hardening', () => {
  it('is HTTP-only, same-site and path-scoped', async () => {
    await createTestUser();
    await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );

    const { cookieStore } = await import('./stubs/next-headers');
    const cookie = cookieStore.get(SESSION_COOKIE);
    expect(cookie).toBeTruthy();

    const options = cookie!.options as Record<string, unknown>;
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options.expires).toBeInstanceOf(Date);
    // `secure` follows NODE_ENV so local HTTP development still works.
    expect(options.secure).toBe(process.env.NODE_ENV === 'production');
  });
});

describe('administrators cannot lock the company out', () => {
  it('refuses to remove the last active superadmin', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const other = await createTestUser({ role: 'superadmin', email: 'other@example.com' });
    await createSession(String(admin._id));

    // Cannot deactivate or demote yourself.
    expect(
      (await patchUser(jsonRequest(`/api/users/${admin._id}`, { isActive: false }, 'PATCH'), ctx({ id: String(admin._id) }))).status,
    ).toBe(400);
    expect(
      (await patchUser(jsonRequest(`/api/users/${admin._id}`, { role: 'employee' }, 'PATCH'), ctx({ id: String(admin._id) }))).status,
    ).toBe(400);

    // Demoting the other admin is fine while you are still one...
    expect(
      (await patchUser(jsonRequest(`/api/users/${other._id}`, { role: 'employee' }, 'PATCH'), ctx({ id: String(other._id) }))).status,
    ).toBe(200);

    expect(await User.countDocuments({ role: 'superadmin', isActive: true })).toBe(1);
  });

  it('signs out every session of an account it deactivates', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser({ email: 'employee@example.com' });

    // The employee is signed in.
    await createSession(String(employee._id));
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(200);
    const employeeCookie = (await import('./stubs/next-headers')).getCookie(SESSION_COOKIE)!;

    // The administrator deactivates them.
    await createSession(String(admin._id));
    const res = await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );
    expect(res.status).toBe(200);

    // The employee's cookie stops working at once.
    resetRequestContext();
    setCookie(SESSION_COOKIE, employeeCookie);
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });

  it('signs out every session when a password is reset', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser({ email: 'employee@example.com' });

    await createSession(String(employee._id));
    const employeeCookie = (await import('./stubs/next-headers')).getCookie(SESSION_COOKIE)!;

    await createSession(String(admin._id));
    await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { password: 'BrandNewPassword1' }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );

    resetRequestContext();
    setCookie(SESSION_COOKIE, employeeCookie);
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });

  it('will not let a new account be created with a weak password', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const res = await createUser(
      jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'employee', password: 'short' }),
    );
    expect(res.status).toBe(422);
    expect(await User.countDocuments({ email: 'x@y.com' })).toBe(0);
  });

  it('will not create two accounts with the same e-mail address', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    const first = await createUser(
      jsonRequest('/api/users', { name: 'X', email: 'dup@example.com', role: 'employee', password: 'Password1234' }),
    );
    expect(first.status).toBe(201);

    const second = await createUser(
      jsonRequest('/api/users', { name: 'Y', email: 'DUP@example.com', role: 'employee', password: 'Password1234' }),
    );
    expect(second.status).toBe(409);
    expect(await User.countDocuments({ email: 'dup@example.com' })).toBe(1);
  });

  it('requires an administrator-set password to be changed at first sign-in', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    await createUser(
      jsonRequest('/api/users', { name: 'New Person', email: 'new@example.com', role: 'employee', password: 'TempPassword1' }),
    );

    resetRequestContext();
    const res = await login(
      jsonRequest('/api/auth/login', { email: 'new@example.com', password: 'TempPassword1' }),
    );
    expect(res.status).toBe(200);
    const body = await readJson<{ user: { mustChangePassword: boolean } }>(res);
    expect(body.user.mustChangePassword).toBe(true);

    const changed = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: 'TempPassword1',
        newPassword: 'ChosenPassword1',
      }),
    );
    expect(changed.status).toBe(200);
    const after = await User.findOne({ email: 'new@example.com' }).lean();
    expect(after!.mustChangePassword).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Credentials must never reach a URL.
// ---------------------------------------------------------------------------

describe('the sign-in and registration forms', () => {
  /**
   * A form element with no `method` defaults to GET. These forms submit through
   * React, so in normal use the default never applies -- but a submit that
   * happens before hydration, or after a hydration error, falls back to it, and
   * then the password is sent as a query parameter: into the address bar, the
   * browser history, the Referer header and every access log on the way.
   *
   * This was found by a screenshot script clicking the button a fraction too
   * early, which is exactly the real-world case. It is asserted on the source
   * because that is where the mistake is made.
   */
  it('declare method="post", so an early submit cannot put a password in the URL', async () => {
    const { readFile } = await import('node:fs/promises');

    for (const path of [
      'src/app/(auth)/login/LoginForm.tsx',
      'src/app/(auth)/register/RegisterForm.tsx',
    ]) {
      const source = await readFile(path, 'utf8');
      const forms = source.match(/<form[^>]*>/g) ?? [];
      expect(forms.length, `${path} should contain a form`).toBeGreaterThan(0);
      for (const form of forms) {
        expect(form, `${path}: ${form}`).toMatch(/method=("|'|\{")post/i);
      }
    }
  });

  it('never put a password field in a GET form anywhere in the application', async () => {
    const { readdir, readFile } = await import('node:fs/promises');

    async function walk(dir: string): Promise<string[]> {
      const entries = await readdir(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) files.push(...(await walk(full)));
        else if (/\.tsx$/.test(entry.name)) files.push(full);
      }
      return files;
    }

    const offenders: string[] = [];
    for (const file of await walk('src')) {
      const source = await readFile(file, 'utf8');
      if (!/type="password"/.test(source)) continue;
      for (const form of source.match(/<form[^>]*>/g) ?? []) {
        if (!/method=("|'|\{")post/i.test(form)) offenders.push(`${file}: ${form}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
