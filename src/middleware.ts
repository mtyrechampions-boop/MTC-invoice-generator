import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, PATHNAME_HEADER } from '@/lib/request-headers';

/**
 * PRELIMINARY ROUTING ONLY
 * ========================
 *
 * This middleware is a convenience, not a security control. It looks for the
 * presence of a session cookie and nothing more: it does not and cannot check
 * whether the session is valid, unexpired, unrevoked, or belongs to an active
 * account, because middleware runs on the edge runtime with no database.
 *
 * The authoritative checks are:
 *   - src/app/dashboard/layout.tsx, which resolves the session server-side and
 *     redirects to /login if it does not resolve to an active user;
 *   - src/app/(auth)/login/page.tsx and src/app/(auth)/register/page.tsx, which
 *     resolve the session server-side and redirect to /dashboard only when the
 *     session is actually valid in MongoDB;
 *   - requireUser / requirePermission in every API route handler and on every
 *     page that exposes privileged data.
 *
 * Notice what this middleware deliberately does NOT do: it does NOT redirect
 * /login or /register to /dashboard just because a session cookie exists. If a
 * browser carries a stale, expired, or revoked cookie (for example across
 * isolated dev restarts), middleware cannot verify it against MongoDB;
 * bouncing /login -> /dashboard here while DashboardLayout bounces
 * /dashboard -> /login creates an infinite ERR_TOO_MANY_REDIRECTS loop.
 *
 * So a forged or stale cookie gets past middleware on /dashboard and is then
 * rejected by the layout/page (redirecting cleanly to /login, which renders).
 */

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasCookie = request.cookies.has(SESSION_COOKIE);

  // Obviously-anonymous visitor heading for a protected page: send them to sign
  // in, remembering where they were going.
  if (pathname.startsWith('/dashboard') && !hasCookie) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    if (pathname !== '/dashboard') {
      url.searchParams.set('next', `${pathname}${search}`);
    }
    return NextResponse.redirect(url);
  }

  // Do NOT bounce /login or /register -> /dashboard based solely on cookie
  // presence: a stale, expired, or revoked cookie would immediately be sent
  // back to /login by DashboardLayout, creating an infinite redirect loop.
  // LoginPage and RegisterPage check getSessionUser() against MongoDB and
  // redirect to /dashboard only when the session is genuinely valid.

  const forwarded = new Headers(request.headers);
  forwarded.set(PATHNAME_HEADER, pathname);
  return NextResponse.next({ request: { headers: forwarded } });
}

export const config = {
  /**
   * Deliberately excludes /api: API routes must answer a bad request with a JSON
   * 401, not an HTML redirect, or every fetch() in the application would get a
   * login page where it expected data.
   */
  matcher: ['/dashboard/:path*', '/login', '/register'],
};
