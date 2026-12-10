import { route, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { deliveryDetail } from '@/features/email/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * One delivery, with the context needed to explain it.
 *
 * Read-only by design. The detail panel documents what was sent; changing a
 * past attempt is not an operation this feature has, and resending is a
 * separate act that goes through the invoice's own send route so that the
 * throttle, the duplicate protection and the audit entry all still apply.
 */
export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('invoice:email');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Delivery not found.', 404);

  const detail = await deliveryDetail(id);
  if (!detail) return fail('Delivery not found.', 404);

  return ok(detail);
});
