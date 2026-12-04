import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { getSessionUser } from '@/lib/auth';
import { AppShell } from '@/components/layout/AppShell';
import { PATHNAME_HEADER } from '@/lib/request-headers';

export const dynamic = 'force-dynamic';

/**
 * Server-side gate for every signed-in page. A page under this layout cannot
 * render for an anonymous visitor, regardless of what the client does -- and the
 * API routes re-check independently, so this is defence in depth rather than the
 * only control.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect('/login');

  /**
   * An account created or reset by an administrator holds a password that someone
   * else chose and has seen. Until it is replaced, the only page the session may
   * reach is the one that replaces it -- enforced here, on the server, so it
   * applies to a typed URL just as much as to a clicked link.
   */
  if (user.mustChangePassword) {
    const pathname = (await headers()).get(PATHNAME_HEADER) ?? '';
    if (!pathname.startsWith('/dashboard/settings/password')) {
      redirect('/dashboard/settings/password?required=1');
    }
  }

  return <AppShell user={user}>{children}</AppShell>;
}
