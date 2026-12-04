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
 *   - requireUser / requirePermission in every API route handler and on every
 *     page that exposes privileged data.
 *
 * So a forged or stale cookie gets past middleware and is then rejected, which
 * is the intended behaviour. The only thing this saves is a pointless render of
 * the dashboard shell for a visitor who is obviously not signed in.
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

  // Someone who looks signed in has no business on the sign-in or setup pages.
  // The page itself re-checks and will clear a dead cookie.
  if ((pathname === '/login' || pathname === '/register') && hasCookie) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    url.search = '';
    return NextResponse.redirect(url);
  }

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
