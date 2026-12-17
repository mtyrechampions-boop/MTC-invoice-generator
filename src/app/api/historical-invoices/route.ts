import { route, ok, parseQuery } from '@/lib/api';
import { requirePermission } from '@/lib/permissions';
import { historicalInvoiceQuerySchema } from '@/features/historical-invoice/validation';
import {
  getHistoricalOverviewStats,
  listImportedHistoricalInvoices,
  listPendingHistoricalInvoices,
} from '@/features/historical-invoice/queries';

export const dynamic = 'force-dynamic';

export const GET = route(async (request: Request) => {
  await requirePermission('historical-invoice:read');
  const query = parseQuery(request, historicalInvoiceQuerySchema);
  const [overview, pending, archive] = await Promise.all([
    getHistoricalOverviewStats(),
    listPendingHistoricalInvoices(),
    listImportedHistoricalInvoices(query),
  ]);
  return ok({ overview, pending, archive });
});
