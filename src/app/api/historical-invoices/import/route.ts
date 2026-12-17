import { route, ok, parseBody } from '@/lib/api';
import { requirePermission } from '@/lib/permissions';
import { historicalInvoiceImportSchema } from '@/features/historical-invoice/validation';
import { importReviewedHistoricalInvoices } from '@/features/historical-invoice/service';

export const dynamic = 'force-dynamic';

export const POST = route(async (request: Request) => {
  const user = await requirePermission('historical-invoice:upload');
  const body = await parseBody(request, historicalInvoiceImportSchema);
  const summary = await importReviewedHistoricalInvoices({
    ids: body.ids,
    confirmDuplicates: body.confirmDuplicates,
    user,
  });
  return ok(summary);
});
