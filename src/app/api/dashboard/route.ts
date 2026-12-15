import { route, ok } from '@/lib/api';
import { requirePermission, userHas } from '@/lib/permissions';
import {
  dashboardStats,
  listInvoices,
  recentActivity,
  toDashboardRange,
} from '@/features/invoice/queries';
import { peekNextInvoiceNumber } from '@/features/invoice/service';
import { provisionalInvoiceNumber } from '@/features/invoice/invoice-number';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The dashboard's live figures.
 *
 * Polled by the dashboard every thirty seconds. Everything is aggregated in
 * MongoDB and nothing is cached, so the numbers are the database's, as of the
 * moment of the request.
 *
 * The `range` parameter narrows every figure to a window of whole months. It is
 * narrowed to a known key rather than parsed, so an unexpected value falls back
 * to the default instead of reaching the aggregation.
 *
 * The activity feed is included only for a caller who may read the audit trail.
 * The permission is checked here, server-side; the client is not asked and is not
 * trusted to hide it.
 */
export const GET = route(async (request) => {
  const user = await requirePermission('invoice:read-own');
  const canViewActivity = userHas(user, 'invoice:view-audit');
  const range = toDashboardRange(new URL(request.url).searchParams.get('range'));

  const [stats, recent, nextNumber, activity] = await Promise.all([
    dashboardStats(range),
    listInvoices(
      { status: 'all', payment: 'all', page: 1, pageSize: 8, mine: false },
      user.id,
      user,
    ),
    peekNextInvoiceNumber(),
    canViewActivity ? recentActivity(8) : Promise.resolve([]),
  ]);

  return ok({
    stats,
    recent: recent.rows,
    activity,
    canViewActivity,
    nextInvoiceNumber: nextNumber,
    nextInvoiceNumberLabel: provisionalInvoiceNumber(nextNumber),
  });
});
