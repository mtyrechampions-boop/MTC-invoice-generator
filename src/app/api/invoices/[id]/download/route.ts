import { route } from '@/lib/api';
import { serveStoredInvoicePdf, parseRevisionQueryParam } from '@/features/invoice/serve-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Download an issued invoice PDF as a file.
 *
 * Always an attachment, always named `MTC-Invoice-<number>.pdf`. The companion
 * route `/api/invoices/[id]/pdf?inline=1` serves the same stored bytes for
 * viewing in the browser instead; both read the one stored document and neither
 * re-renders it.
 *
 * This exists as its own path because a download link is the thing most likely
 * to be copied into a button, an email or a bookmark, and `…/download` says what
 * it does. The permission check, the audit entry and the headers all live in
 * serveStoredInvoicePdf, shared with the preview route.
 */
export const GET = route(async (request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const revision = parseRevisionQueryParam(request.url);
  return serveStoredInvoicePdf(id, 'attachment', revision);
});
