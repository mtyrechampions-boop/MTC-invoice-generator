import { route, ok, fail, parseBody } from '@/lib/api';
import { requirePermission } from '@/lib/permissions';
import { objectId } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { serializeHistoricalInvoices } from '@/features/historical-invoice/queries';
import { historicalInvoiceUpdateSchema } from '@/features/historical-invoice/validation';
import {
  deleteHistoricalInvoiceRecord,
  updateHistoricalInvoiceMetadata,
} from '@/features/historical-invoice/service';

export const dynamic = 'force-dynamic';

export const GET = route(
  async (_request: Request, context: { params: Promise<{ id: string }> }) => {
    await requirePermission('historical-invoice:read');
    const { id } = await context.params;
    objectId.parse(id);

    await connectToDatabase();
    const doc = await HistoricalInvoice.findById(id).lean();
    if (!doc) return fail('Historical invoice not found.', 404);

    const [record] = await serializeHistoricalInvoices([doc]);
    return ok({ record });
  },
);

export const PATCH = route(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const user = await requirePermission('historical-invoice:read');
    const { id } = await context.params;
    objectId.parse(id);
    const body = await parseBody(request, historicalInvoiceUpdateSchema);
    const record = await updateHistoricalInvoiceMetadata(id, body, user);
    return ok({ record });
  },
);

export const DELETE = route(
  async (_request: Request, context: { params: Promise<{ id: string }> }) => {
    const user = await requirePermission('historical-invoice:read');
    const { id } = await context.params;
    objectId.parse(id);
    const result = await deleteHistoricalInvoiceRecord(id, user);
    return ok(result);
  },
);
