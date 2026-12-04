import { route, ok } from '@/lib/api';
import { destroySession, getSessionUser } from '@/lib/auth';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = route(async () => {
  const user = await getSessionUser();
  await destroySession();
  if (user) await recordAudit({ action: 'auth.logout', user });
  return ok({ ok: true });
});
