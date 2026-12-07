import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware, config } from '@/middleware';
import { SESSION_COOKIE, PATHNAME_HEADER } from '@/lib/request-headers';
import { safeNextPath, DEFAULT_NEXT_PATH } from '@/lib/safe-next';

/**
 * THE MIDDLEWARE IS A CONVENIENCE, AND THESE TESTS SAY SO
 * ======================================================
 *
 * It looks for the PRESENCE of a session cookie and nothing else. It cannot do
 * more: it runs on the edge runtime, with no database, so it has no way to learn
 * whether a token is valid, unexpired, unrevoked, or belongs to an account that
 * still exists. The real checks are the dashboard layout and the
 * requireUser/requirePermission call in every handler, which tests/security.test.ts
 * and tests/auth.test.ts cover.
 *
 * So these tests do two jobs. They pin the redirects, which were untested and
 * are what a signed-out visitor actually experiences. And they pin the LIMIT —
 * that a forged cookie sails straight through here — so that nobody later reads
 * this file as evidence that the middleware is protecting anything.
 */

function request(path: string, options?: { cookie?: string }): NextRequest {
  const headers = new Headers();
  if (options?.cookie !== undefined) {
    headers.set('cookie', `${SESSION_COOKIE}=${options.cookie}`);
  }
  return new NextRequest(new Request(`https://invoices.example${path}`, { headers }));
}

/** Where a redirecting response points, as a URL. */
function destination(res: Response): URL {
  const location = res.headers.get('location');
  expect(location, 'expected a redirect').not.toBeNull();
  return new URL(location!);
}

const SIGNED_IN = { cookie: 'a-token-shaped-string' };

describe('an anonymous visitor heading for the dashboard', () => {
  it('is sent to the sign-in page', () => {
    const res = middleware(request('/dashboard'));
    const url = destination(res);
    expect(url.pathname).toBe('/login');
    // No ?next= on the dashboard root: it is already where sign-in lands.
    expect(url.search).toBe('');
  });

  it('keeps the page they were going to, so sign-in returns them to it', () => {
    const url = destination(middleware(request('/dashboard/invoices/new')));
    expect(url.pathname).toBe('/login');
    expect(url.searchParams.get('next')).toBe('/dashboard/invoices/new');
  });

  it('keeps the query string with it', () => {
    const url = destination(middleware(request('/dashboard/history?status=draft&page=2')));
    expect(url.searchParams.get('next')).toBe('/dashboard/history?status=draft&page=2');
  });

  it('carries nothing else over from the original URL', () => {
    // Only `next` is added. A parameter the visitor arrived with must not be
    // replayed onto the sign-in page, where it could collide with the ones that
    // page reads (registered, setup, next).
    const url = destination(middleware(request('/dashboard/settings?setup=complete')));
    expect([...url.searchParams.keys()]).toEqual(['next']);
  });

  it('is redirected on every path under /dashboard, not only the root', () => {
    for (const path of [
      '/dashboard',
      '/dashboard/history',
      '/dashboard/drafts',
      '/dashboard/users',
      '/dashboard/settings/password',
      '/dashboard/invoices/507f1f77bcf86cd799439011/edit',
    ]) {
      const res = middleware(request(path));
      expect(destination(res).pathname, path).toBe('/login');
    }
  });

});

describe('a visitor who appears to be signed in', () => {
  it('is let through to the dashboard, with the path forwarded', () => {
    const res = middleware(request('/dashboard/history', SIGNED_IN));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('does not blindly bounce /login to /dashboard on cookie presence alone', () => {
    // A browser carrying a stale, expired, or revoked cookie after a dev restart
    // or logout would otherwise loop between middleware (/login -> /dashboard)
    // and DashboardLayout (/dashboard -> /login). LoginPage validates the
    // session against MongoDB and redirects to /dashboard only when valid.
    const res = middleware(request('/login', SIGNED_IN));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('does not blindly bounce /register to /dashboard on cookie presence alone', () => {
    const res = middleware(request('/register', SIGNED_IN));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });

  it('preserves /login?next=... when an unverified cookie is present', () => {
    const res = middleware(request('/login?next=/dashboard/users', SIGNED_IN));
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200);
  });
});

describe('an anonymous visitor on a public page', () => {
  it('reaches the sign-in page', () => {
    const res = middleware(request('/login'));
    expect(res.headers.get('location')).toBeNull();
  });

  it('reaches the first-run setup page', () => {
    const res = middleware(request('/register'));
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('the path header the server components read', () => {
  it('is set on every request that passes through', () => {
    const res = middleware(request('/dashboard/settings/password', SIGNED_IN));
    // Next returns the forwarded request headers on the response under
    // x-middleware-request-*, which is how a server component comes to see them.
    const forwarded = res.headers.get(`x-middleware-request-${PATHNAME_HEADER}`);
    expect(forwarded).toBe('/dashboard/settings/password');
  });

  it('is overwritten, so a client cannot forge the path', () => {
    const headers = new Headers();
    headers.set('cookie', `${SESSION_COOKIE}=token`);
    headers.set(PATHNAME_HEADER, '/dashboard/somewhere-else');
    const res = middleware(
      new NextRequest(new Request('https://invoices.example/dashboard/users', { headers })),
    );
    expect(res.headers.get(`x-middleware-request-${PATHNAME_HEADER}`)).toBe('/dashboard/users');
  });
});

describe('what the middleware deliberately does not do', () => {
  it('does not try to validate the session, and must not be read as if it did', () => {
    // Obvious nonsense, accepted here and rejected by the layout and every
    // handler. This is the documented design: middleware cannot reach the
    // database, so a forged cookie HAS to get past it.
    for (const forged of ['forged', 'null', '../../etc/passwd', '{"role":"superadmin"}']) {
      const res = middleware(request('/dashboard/users', { cookie: forged }));
      expect(res.headers.get('location'), forged).toBeNull();
    }
  });

  it('counts an EMPTY cookie as presence, and lets that through too', () => {
    /**
     * `mtc_session=` with no value gets past, because `cookies.has()` asks
     * whether the cookie was sent, not whether it says anything. Recorded
     * because it is a fact about the behaviour and not an obvious one -- and
     * because it is harmless for exactly the reason this whole describe exists:
     * the layout then resolves no session and sends the visitor to /login, one
     * hop later. The security does not live here.
     *
     * If that ever stops being true -- if some page starts treating "got past
     * middleware" as "is signed in" -- this test is the one that explains why
     * that is unsafe.
     */
    const res = middleware(request('/dashboard/users', { cookie: '' }));
    expect(res.headers.get('location')).toBeNull();
  });

  it('does not run on the API, which must answer with JSON rather than a redirect', () => {
    // Every fetch() in the application would otherwise receive a login page
    // where it expected data.
    expect(config.matcher).not.toContain('/api/:path*');
    for (const pattern of config.matcher) {
      expect(pattern.startsWith('/api')).toBe(false);
    }
  });

  it('does not run on public pages or static assets', () => {
    expect(config.matcher).toEqual(['/dashboard/:path*', '/login', '/register']);

    /**
     * Read as: nothing else is matched. The matcher is an allow-list of three
     * entries, so the root page, /assets/*, /_next/*, the favicon and every
     * other public file are never seen by this function and cannot be blocked
     * by it. Checked against the real paths the application serves.
     */
    const untouched = [
      '/',
      '/assets/mtc-logo.png',
      '/assets/watermark.png',
      '/_next/static/chunks/main.js',
      '/favicon.ico',
      '/api/dashboard',
      '/api/auth/login',
    ];
    for (const path of untouched) {
      const matched = config.matcher.some((pattern: string) => {
        if (pattern.endsWith('/:path*')) {
          const base = pattern.slice(0, -'/:path*'.length);
          return path === base || path.startsWith(`${base}/`);
        }
        return path === pattern;
      });
      expect(matched, path).toBe(false);
    }
  });
});

describe('the ?next= destination cannot be turned into an open redirect', () => {
  /**
   * The middleware writes this parameter and the sign-in form navigates to it,
   * so between them they are a redirect an attacker can put a value into. A
   * crafted /login?next=https://not-really-mtc.example would, unvalidated, use
   * our own sign-in page as the believable first hop of a phishing chain.
   *
   * safeNextPath is the guard. It validates rather than repairs: anything that
   * is not a plain in-application dashboard path is replaced wholesale.
   */
  it('accepts the paths the middleware itself writes', () => {
    for (const good of [
      '/dashboard',
      '/dashboard/history',
      '/dashboard/history?status=draft&page=2',
      '/dashboard/invoices/507f1f77bcf86cd799439011/edit',
      '/dashboard/settings#cloudinary',
    ]) {
      expect(safeNextPath(good), good).toBe(good);
    }
  });

  it('refuses anything that could leave the site', () => {
    for (const hostile of [
      'https://not-really-mtc.example/dashboard',
      'http://not-really-mtc.example',
      '//not-really-mtc.example',
      '//not-really-mtc.example/dashboard',
      '/\\not-really-mtc.example',
      '\\\\not-really-mtc.example',
      'javascript:alert(document.cookie)',
      'JavaScript:alert(1)',
      'data:text/html,<script>fetch("https://x.example")</script>',
      'https://not-really-mtc.example/login?next=/dashboard',
    ]) {
      expect(safeNextPath(hostile), hostile).toBe(DEFAULT_NEXT_PATH);
    }
  });

  it('refuses a path that is not a dashboard page', () => {
    for (const elsewhere of ['/login', '/register', '/', '/api/users', '/dashboard-elsewhere']) {
      expect(safeNextPath(elsewhere), elsewhere).toBe(DEFAULT_NEXT_PATH);
    }
  });

  it('refuses a value carrying a newline or a control character', () => {
    for (const nasty of [
      '/dashboard\nLocation: https://not-really-mtc.example',
      '/dashboard\r\nSet-Cookie: x=1',
      '/dashboard\u0000',
    ]) {
      expect(safeNextPath(nasty), JSON.stringify(nasty)).toBe(DEFAULT_NEXT_PATH);
    }
  });

  it('falls back when there is no value at all', () => {
    expect(safeNextPath(null)).toBe(DEFAULT_NEXT_PATH);
    expect(safeNextPath(undefined)).toBe(DEFAULT_NEXT_PATH);
    expect(safeNextPath('')).toBe(DEFAULT_NEXT_PATH);
  });

  it('accepts every destination the middleware can actually produce', () => {
    /**
     * The two halves have to agree, or signing in silently dumps people on the
     * dashboard root instead of the page they asked for. So the values are not
     * made up here: each one is taken from the middleware's own redirect.
     */
    for (const path of [
      '/dashboard/history',
      '/dashboard/drafts',
      '/dashboard/users',
      '/dashboard/invoices/new',
      '/dashboard/settings/password',
      '/dashboard/history?status=finalised&sort=total&dir=asc',
    ]) {
      const produced = destination(middleware(request(path))).searchParams.get('next');
      expect(produced, path).toBe(path);
      expect(safeNextPath(produced), path).toBe(path);
    }
  });
});
