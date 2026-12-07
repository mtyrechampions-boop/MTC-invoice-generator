import { route, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import { revokeAllSessionsForUser } from '@/lib/auth';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Sign an account out everywhere.
 *
 * Revocation is a database fact, not a cookie deletion: every session row for
 * the account is marked revoked, so the next request on any device fails its
 * server-side session lookup. That is why this works even for a browser the
 * administrator has no access to.
 *
 * An administrator may revoke their own sessions as well -- it is a safe thing
 * to want after a lost laptop -- but doing so signs them out of the request they
 * are making, which the UI warns about.
 */
export const DELETE = route(async (_request, ctx: Ctx) => {
  const actor = await requirePermission('user:manage');
  assertProductionWritesAllowed('user:revoke-sessions');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const target = await User.findById(id).select('email').lean();
  if (!target) return fail('Account not found.', 404);

  const revoked = await revokeAllSessionsForUser(id, 'revoked');

  await recordAudit({
    action: 'user.sessions-revoked',
    user: actor,
    targetUserId: id,
    metadata: { email: target.email, sessionsRevoked: revoked, self: actor.id === id },
  });

  return ok({ revoked });
});
