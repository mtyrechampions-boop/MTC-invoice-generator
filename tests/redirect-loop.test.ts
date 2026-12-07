import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';

const redirectMock = vi.fn((url: string): never => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));
vi.mock('next/image', () => ({
  default: () => null,
}));
vi.mock('@/app/(auth)/login/LoginForm', () => ({
  LoginForm: () => null,
}));

import { middleware } from '@/middleware';
import { disconnectFromDatabase } from '@/lib/db';
import { SESSION_COOKIE, getSessionUser } from '@/lib/auth';
import { requireUser, requirePermission, canEditDraft, canReadInvoice } from '@/lib/permissions';
import { Session } from '@/models/Session';
import { POST as register } from '@/app/api/auth/register/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { GET as dashboardApi } from '@/app/api/dashboard/route';
import { GET as usersApi } from '@/app/api/users/route';
import DashboardLayout from '@/app/dashboard/layout';
import DashboardPage from '@/app/dashboard/page';
import LoginPage from '@/app/(auth)/login/page';
import RegisterPage from '@/app/(auth)/register/page';
import {
  resetDatabase, createTestUser, jsonRequest, getRequest, readJson, TEST_PASSWORD,
} from './helpers';
import { getCookie, setCookie, resetRequestContext } from './stubs/next-headers';

function nextReq(path: string, cookie?: string): NextRequest {
  const headers = new Headers();
  if (cookie !== undefined) {
    headers.set('cookie', `${SESSION_COOKIE}=${cookie}`);
  }
  return new NextRequest(new Request(`http://localhost:3000${path}`, { headers }));
}

async function captureRedirect(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('NEXT_REDIRECT:')) {
      return err.message.slice('NEXT_REDIRECT:'.length);
    }
    throw err;
  }
}

/**
 * Simulates the real HTTP redirect chain between middleware and the server
 * component pages (/dashboard, /login, /register) up to a hard hop limit.
 */
async function followNavigation(startPath: string, cookie?: string) {
  let current = startPath;
  const visited: string[] = [];

  for (let hop = 0; hop < 10; hop += 1) {
    visited.push(current);
    const url = new URL(current, 'http://localhost:3000');
    const mwRes = middleware(nextReq(`${url.pathname}${url.search}`, cookie));
    const mwLocation = mwRes.headers.get('location');
    if (mwLocation) {
      current = new URL(mwLocation).pathname + new URL(mwLocation).search;
      continue;
    }

    if (url.pathname === '/dashboard') {
      const layoutRedirect = await captureRedirect(() =>
        DashboardLayout({ children: null }),
      );
      const pageRedirect = await captureRedirect(() => DashboardPage());
      const nextTarget = layoutRedirect ?? pageRedirect;
      if (nextTarget) {
        current = nextTarget;
        continue;
      }
      return { status: 200, finalPath: url.pathname, visited };
    }

    if (url.pathname === '/login') {
      const searchParams = Promise.resolve(Object.fromEntries(url.searchParams.entries()));
      const pageRedirect = await captureRedirect(() => LoginPage({ searchParams }));
      if (pageRedirect) {
        current = pageRedirect;
        continue;
      }
      return { status: 200, finalPath: url.pathname, visited };
    }

    if (url.pathname === '/register') {
      const pageRedirect = await captureRedirect(() => RegisterPage());
      if (pageRedirect) {
        current = pageRedirect;
        continue;
      }
      return { status: 200, finalPath: url.pathname, visited };
    }

    throw new Error(`Unexpected path in test harness: ${current}`);
  }

  throw new Error(`Infinite redirect loop detected: ${visited.join(' -> ')}`);
}

beforeEach(async () => {
  vi.unstubAllEnvs();
  await resetDatabase();
  redirectMock.mockClear();
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('auth flow and redirect loop prevention', () => {
  it('1-5: registers first superadmin, logs in, verifies session cookie, and renders dashboard', async () => {
    const reg = await register(
      jsonRequest('/api/auth/register', {
        name: 'Local Admin',
        email: 'admin@example.com',
        password: TEST_PASSWORD,
        confirmPassword: TEST_PASSWORD,
      }),
    );
    expect(reg.status).toBe(201);
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    // Development cookies must work on plain http://localhost:3000.
    vi.stubEnv('NODE_ENV', 'development');
    const loginRes = await login(
      jsonRequest('/api/auth/login', {
        email: 'admin@example.com',
        password: TEST_PASSWORD,
      }),
    );
    expect(loginRes.status).toBe(200);

    const token = getCookie(SESSION_COOKIE);
    expect(token).toBeTruthy();

    // Subsequent request verifies the session and reaches /dashboard cleanly.
    const verified = await getSessionUser();
    expect(verified).toMatchObject({
      email: 'admin@example.com',
      role: 'superadmin',
    });

    const nav = await followNavigation('/dashboard', token);
    expect(nav).toEqual({
      status: 200,
      finalPath: '/dashboard',
      visited: ['/dashboard'],
    });
  });

  it('6: redirects unauthenticated dashboard access to /login without errors', async () => {
    resetRequestContext();
    const nav = await followNavigation('/dashboard');
    expect(nav).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/dashboard', '/login'],
    });

    const apiRes = await dashboardApi(getRequest('/api/dashboard'));
    expect(apiRes.status).toBe(401);
  });

  it('7: redirects genuinely authenticated users on /login to /dashboard', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await login(
      jsonRequest('/api/auth/login', { email: 'admin@example.com', password: TEST_PASSWORD }),
    );
    const token = getCookie(SESSION_COOKIE)!;
    expect(token).toBeTruthy();

    const nav = await followNavigation('/login', token);
    expect(nav).toEqual({
      status: 200,
      finalPath: '/dashboard',
      visited: ['/login', '/dashboard'],
    });
    expect((await requireUser()).id).toBe(String(admin._id));
  });

  it('8: logout invalidates the session and subsequent /dashboard access redirects to /login', async () => {
    await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await login(
      jsonRequest('/api/auth/login', { email: 'admin@example.com', password: TEST_PASSWORD }),
    );
    const token = getCookie(SESSION_COOKIE)!;

    const out = await logout(jsonRequest('/api/auth/logout'));
    expect(out.status).toBe(200);
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    // Even if a client replays the old token, the server rejects it and lands cleanly on /login.
    setCookie(SESSION_COOKIE, token);
    expect(await getSessionUser()).toBeNull();
    const nav = await followNavigation('/dashboard', token);
    expect(nav).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/dashboard', '/login'],
    });
  });

  it('9: handles invalid or expired sessions cleanly without looping', async () => {
    await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await login(
      jsonRequest('/api/auth/login', { email: 'admin@example.com', password: TEST_PASSWORD }),
    );
    const token = getCookie(SESSION_COOKIE)!;

    await Session.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 60_000) } });
    expect(await getSessionUser()).toBeNull();

    const fromDashboard = await followNavigation('/dashboard', token);
    expect(fromDashboard).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/dashboard', '/login'],
    });

    const fromLogin = await followNavigation('/login', token);
    expect(fromLogin).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/login'],
    });
  });

  it('10: preserves employee authentication and existing permission restrictions', async () => {
    const emp = await createTestUser({ role: 'employee', email: 'emp@example.com' });
    await login(
      jsonRequest('/api/auth/login', { email: 'emp@example.com', password: TEST_PASSWORD }),
    );
    const token = getCookie(SESSION_COOKIE)!;

    const nav = await followNavigation('/dashboard', token);
    expect(nav.status).toBe(200);

    const sessionUser = await requireUser();
    expect(sessionUser.role).toBe('employee');

    // Employee can read all invoices and edit own drafts, but not another's draft or user:manage.
    expect(canReadInvoice(sessionUser, 'other-employee-id')).toBe(true);
    expect(canEditDraft(sessionUser, String(emp._id))).toBe(true);
    expect(canEditDraft(sessionUser, 'other-employee-id')).toBe(false);
    await expect(requirePermission('user:manage')).rejects.toMatchObject({ status: 403 });

    const usersRes = await usersApi(getRequest('/api/users'));
    expect(usersRes.status).toBe(403);
    const usersBody = await readJson<{ error: string }>(usersRes);
    expect(usersBody.error).toBeTruthy();
  });

  it('regression: stale cookie across /dashboard, /login, and /register never forms a redirect cycle', async () => {
    const staleToken = 'stale-token-from-previous-in-memory-db';
    setCookie(SESSION_COOKIE, staleToken);

    const fromDashboard = await followNavigation('/dashboard', staleToken);
    expect(fromDashboard).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/dashboard', '/login'],
    });

    const fromLogin = await followNavigation('/login', staleToken);
    expect(fromLogin).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/login'],
    });

    // When registration is open (empty DB), /register renders cleanly even with a stale cookie.
    const fromRegisterOpen = await followNavigation('/register', staleToken);
    expect(fromRegisterOpen).toEqual({
      status: 200,
      finalPath: '/register',
      visited: ['/register'],
    });

    // When setup is complete, /register -> /login?setup=complete -> 200 OK (no loop back to /dashboard).
    await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const fromRegisterClosed = await followNavigation('/register', staleToken);
    expect(fromRegisterClosed).toEqual({
      status: 200,
      finalPath: '/login',
      visited: ['/register', '/login?setup=complete'],
    });
  });

  it('does not show "Initial setup is complete / Registration is closed" on /login?setup=complete when registration is open', async () => {
    resetRequestContext();
    const openEl = await LoginPage({ searchParams: Promise.resolve({ setup: 'complete' }) });
    const openHtml = renderToStaticMarkup(openEl);
    expect(openHtml).not.toContain('Initial setup is complete');
    expect(openHtml).not.toContain('Registration is closed');
    expect(openHtml).toContain('Create the administrator account');

    await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const closedEl = await LoginPage({ searchParams: Promise.resolve({ setup: 'complete' }) });
    const closedHtml = renderToStaticMarkup(closedEl);
    expect(closedHtml).toContain('Initial setup is complete');
    expect(closedHtml).toContain('Registration is closed');
  });
});
