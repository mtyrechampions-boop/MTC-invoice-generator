import { route, parseQuery, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { z } from 'zod';
import { requirePermission } from '@/lib/permissions';
import { customerVehicles } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (request, ctx: Ctx) => {
  await requirePermission('customer:read');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Customer not found.', 404);

  const { includeArchived } = parseQuery(
    request,
    z.object({
      includeArchived: z
        .union([z.boolean(), z.string()])
        .default(false)
        .transform((v) => v === true || v === 'true' || v === '1' || v === 'on'),
    }),
  );
  return ok({ vehicles: await customerVehicles(id, { includeArchived }) });
});
