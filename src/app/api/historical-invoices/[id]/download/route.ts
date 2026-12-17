import { route } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { serveHistoricalInvoicePdf } from '@/features/historical-invoice/serve-pdf';

export const dynamic = 'force-dynamic';

export const GET = route(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    objectId.parse(id);
    const url = new URL(request.url);
    const disposition = url.searchParams.get('inline') === '1' ? 'inline' : 'attachment';
    return serveHistoricalInvoicePdf(id, disposition);
  },
);
