import { route, parseQuery, ok } from '@/lib/api';
import { emailQuerySchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { listEmailDeliveries, emailStats } from '@/features/email/queries';
import { isEmailConfigured } from '@/lib/email/transport';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The Email Center's list.
 *
 * FILTERING AND PAGING HAPPEN HERE, NOT IN THE BROWSER
 * ===================================================
 *
 * Every row carries a customer's e-mail address. Sending the whole collection
 * to the page and filtering it there would hand every recipient address to
 * anyone who opened the network tab, and would get slower every month besides.
 * So the query string is validated into a known shape, turned into a filter
 * built entirely from server-side values, and only the page being displayed is
 * returned.
 *
 * The figures come from the same collection in the same request, so the cards
 * and the table can never disagree with each other. They are counts of actual
 * delivery records: an invoice with no e-mail address has no record and is
 * counted nowhere -- in particular it is NOT a failure, because it was never
 * meant to be e-mailed.
 */
export const GET = route(async (request) => {
  await requirePermission('invoice:email');
  const query = parseQuery(request, emailQuerySchema);

  const [page, stats] = await Promise.all([listEmailDeliveries(query), emailStats()]);

  return ok({
    ...page,
    stats,
    /** A boolean about this server's own setup; it reveals no part of the key. */
    emailConfigured: isEmailConfigured(),
  });
});
