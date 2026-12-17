import { route, parseBody, parseQuery, ok } from '@/lib/api';
import { invoiceDraftSchema, invoiceQuerySchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { createDraft } from '@/features/invoice/service';
import { listInvoices, listUnifiedInvoices } from '@/features/invoice/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async (request) => {
  const user = await requirePermission('invoice:read-own');
  const query = parseQuery(request, invoiceQuerySchema);
  const url = new URL(request.url);
  const includeHistorical = url.searchParams.get('includeHistorical') === '1';
  const page = includeHistorical
    ? await listUnifiedInvoices(query, user.id, user)
    : await listInvoices(query, user.id, user);
  return ok(page);
});

export const POST = route(async (request) => {
  const user = await requirePermission('invoice:create');
  const input = await parseBody(request, invoiceDraftSchema);
  const invoice = await createDraft(user, input);
  return ok({ id: String(invoice._id) }, 201);
});
