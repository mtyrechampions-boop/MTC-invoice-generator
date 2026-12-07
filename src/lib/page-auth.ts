import 'server-only';
import { redirect } from 'next/navigation';
import { AuthError } from '@/lib/permissions';

/**
 * Run a page-level auth guard (`requireUser` or `requirePermission`) and
 * convert an expected unauthenticated 401 into a clean redirect to `/login`.
 *
 * Next.js renders layouts and pages concurrently, so a request with a missing,
 * expired, or stale session cookie reaches the page at the same time as
 * `DashboardLayout`. Letting `AuthError(401)` escape a Server Component page
 * causes Next.js to log `Error: You must sign in to continue.` even though the
 * layout simultaneously issues a 307 redirect to `/login`.
 *
 * Only `AuthError` with status `401` is converted to `redirect('/login')`;
 * `403` (forbidden for an authenticated user) and all unexpected errors
 * propagate normally so genuine failures are never hidden.
 */
export async function withPageAuth<T>(guard: () => Promise<T>): Promise<T> {
  try {
    return await guard();
  } catch (err) {
    if (err instanceof AuthError && err.status === 401) {
      redirect('/login');
    }
    throw err;
  }
}
