import { route, parseQuery, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { z } from 'zod';
import { requirePermission } from '@/lib/permissions';
import { vehicleInvoices } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (request, ctx: Ctx) => {
  await requirePermission('customer:read');
  await requirePermission('invoice:read-own');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Vehicle not found.', 404);

  const query = parseQuery(
    request,
    z.object({
      page: z.coerce.number().int().min(1).max(10_000).default(1),
      pageSize: z.coerce.number().int().min(5).max(100).default(25),
    }),
  );
  return ok(await vehicleInvoices(id, query));
});
