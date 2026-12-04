import 'server-only';
import type { FilterQuery } from 'mongoose';
import { connectToDatabase } from '@/lib/db';
import { Invoice, type InvoiceDoc } from '@/models/Invoice';
import { User } from '@/models/User';
import type { InvoiceListRow } from './types';
import type { z } from 'zod';
import type { invoiceQuerySchema } from '@/lib/validation';

export type InvoiceQuery = z.infer<typeof invoiceQuerySchema>;

/** Escape a user string so it cannot act as a regular expression. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build the Mongo filter for the history page.
 *
 * Only values this function constructs ever reach the query, and any user text
 * is escaped before it becomes a regex, so a search term cannot turn into an
 * operator or a catastrophic pattern.
 */
export function buildInvoiceFilter(query: InvoiceQuery, viewerId?: string): FilterQuery<InvoiceDoc> {
  const filter: FilterQuery<InvoiceDoc> = {};

  if (query.status !== 'all') filter.status = query.status;
  if (query.mine && viewerId) filter.createdBy = viewerId;

  const search = query.search?.trim();
  if (search) {
    const safe = escapeRegex(search.toLowerCase());
    const asNumber = Number(search.replace(/^#/, ''));
    const or: FilterQuery<InvoiceDoc>[] = [
      { searchCustomerName: { $regex: safe } },
      { searchRegistration: { $regex: safe.replace(/\s+/g, '') } },
    ];
    if (Number.isInteger(asNumber) && asNumber > 0) or.push({ invoiceNumber: asNumber });
    filter.$or = or;
  }

  const dateFilter: Record<string, Date> = {};
  if (query.from) dateFilter.$gte = new Date(`${query.from}T00:00:00.000Z`);
  if (query.to) dateFilter.$lte = new Date(`${query.to}T23:59:59.999Z`);

  if (query.year && query.month) {
    dateFilter.$gte = new Date(Date.UTC(query.year, query.month - 1, 1));
    dateFilter.$lte = new Date(Date.UTC(query.year, query.month, 0, 23, 59, 59, 999));
  } else if (query.year) {
    dateFilter.$gte = new Date(Date.UTC(query.year, 0, 1));
    dateFilter.$lte = new Date(Date.UTC(query.year, 11, 31, 23, 59, 59, 999));
  } else if (query.month) {
    // A month with no year means that month in the current year.
    const y = new Date().getUTCFullYear();
    dateFilter.$gte = new Date(Date.UTC(y, query.month - 1, 1));
    dateFilter.$lte = new Date(Date.UTC(y, query.month, 0, 23, 59, 59, 999));
  }
  if (Object.keys(dateFilter).length) filter.invoiceDate = dateFilter;

  switch (query.payment) {
    case 'paid':
      filter.balanceDuePence = { $lte: 0 };
      filter.totalAmountPence = { $gt: 0 };
      break;
    case 'partially-paid':
      filter.amountPaidPence = { $gt: 0 };
      filter.balanceDuePence = { $gt: 0 };
      break;
    case 'outstanding':
      filter.balanceDuePence = { $gt: 0 };
      break;
    default:
      break;
  }

  return filter;
}

export interface InvoicePage {
  rows: InvoiceListRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export async function listInvoices(query: InvoiceQuery, viewerId?: string): Promise<InvoicePage> {
  await connectToDatabase();
  const filter = buildInvoiceFilter(query, viewerId);

  const [total, docs] = await Promise.all([
    Invoice.countDocuments(filter),
    Invoice.find(filter)
      // Finalised invoices sort by number; drafts have none, so createdAt breaks the tie.
      .sort({ invoiceDate: -1, invoiceNumber: -1, createdAt: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
  ]);

  const creatorIds = [...new Set(docs.map((d) => String(d.createdBy)))];
  const creators = await User.find({ _id: { $in: creatorIds } })
    .select('name')
    .lean();
  const nameById = new Map(creators.map((u) => [String(u._id), u.name]));

  return {
    rows: docs.map((d) => ({
      id: String(d._id),
      invoiceNumber: d.invoiceNumber ?? null,
      invoiceDateISO: new Date(d.invoiceDate).toISOString(),
      customerName: d.customerDetails?.name ?? '',
      registrationNumber: d.vehicleDetails?.registrationNumber ?? '',
      totalAmountPence: d.totalAmountPence,
      amountPaidPence: d.amountPaidPence,
      balanceDuePence: d.balanceDuePence,
      status: d.status as 'draft' | 'finalised' | 'void',
      createdAtISO: new Date(d.createdAt as unknown as Date).toISOString(),
      hasPdf: Boolean(d.pdfFileId),
      createdByName: nameById.get(String(d.createdBy)) ?? 'Unknown',
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    pageCount: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export interface MonthlyStat {
  /** First day of the month, UTC, as YYYY-MM. */
  month: string;
  count: number;
  invoicedPence: number;
  paidPence: number;
}

/**
 * The periods the dashboard can be narrowed to.
 *
 * `months` counts back from the first day of the current month inclusive, so
 * "last 3 months" means this month and the two before it -- whole months, which
 * is how the business reads its own figures. `null` means every record ever.
 */
export const DASHBOARD_RANGES = {
  '3m': { months: 3, label: 'Last 3 months' },
  '6m': { months: 6, label: 'Last 6 months' },
  '12m': { months: 12, label: 'Last 12 months' },
  all: { months: null, label: 'All time' },
} as const satisfies Record<string, { months: number | null; label: string }>;

export type DashboardRangeKey = keyof typeof DASHBOARD_RANGES;

export const DEFAULT_DASHBOARD_RANGE: DashboardRangeKey = '12m';

/** Narrow an untrusted string to a range key, falling back to the default. */
export function toDashboardRange(value: unknown): DashboardRangeKey {
  return typeof value === 'string' && value in DASHBOARD_RANGES
    ? (value as DashboardRangeKey)
    : DEFAULT_DASHBOARD_RANGE;
}

/** First day of the month `back` months before the month `from` falls in, UTC. */
function monthStartUTC(from: Date, back = 0): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - back, 1));
}

/** 'YYYY-MM' for a date, in UTC -- the basis the aggregation groups on. */
function monthKeyUTC(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface DashboardStats {
  /** Finalised invoices only -- the same population the money totals cover. */
  totalInvoices: number;
  totalDrafts: number;
  totalVoided: number;
  /** Every invoice record of any status, so the figures above can be reconciled. */
  totalRecords: number;
  totalInvoicedPence: number;
  totalPaidPence: number;
  totalOutstandingPence: number;
  invoicesThisMonth: number;
  invoicedThisMonthPence: number;
  /** Payment state, finalised invoices only. The three are mutually exclusive. */
  paidCount: number;
  partiallyPaidCount: number;
  unpaidCount: number;
  /** Most recent months first, finalised invoices only. */
  monthly: MonthlyStat[];
  /** The period every figure above covers, so the UI can label it honestly. */
  rangeKey: DashboardRangeKey;
  rangeLabel: string;
  /** Start of the window, or null when the figures cover every record. */
  rangeStartISO: string | null;
  /** When these figures were read, so the UI can say how fresh they are. */
  generatedAtISO: string;
}

/**
 * The most months the bar chart will ever plot. "All time" on a long-lived
 * installation would otherwise render hundreds of bars a few pixels wide; the
 * money cards still cover the whole period, and the chart says what it shows.
 */
const MAX_SERIES_MONTHS = 24;

/**
 * Dashboard figures, aggregated in the database. Voided invoices are excluded
 * from every money total -- counting a cancelled invoice as revenue would
 * overstate what the business is owed.
 *
 * Every figure covers the same window, chosen by `rangeKey`, and the counts
 * reconcile within it: totalRecords = totalInvoices + totalDrafts + totalVoided.
 * The window is applied to the invoice date, which is the date the business
 * works to, not to the row's creation timestamp.
 */
export async function dashboardStats(
  rangeKey: DashboardRangeKey = DEFAULT_DASHBOARD_RANGE,
): Promise<DashboardStats> {
  await connectToDatabase();
  const now = new Date();
  const range = DASHBOARD_RANGES[rangeKey];
  const monthStart = monthStartUTC(now);
  const rangeStart = range.months === null ? null : monthStartUTC(now, range.months - 1);

  /** Added to a $match stage to narrow it to the window; empty for all time. */
  const inRange: FilterQuery<InvoiceDoc> = rangeStart
    ? { invoiceDate: { $gte: rangeStart } }
    : {};

  const [totals, monthly, series, payment, draftCount, voidCount, totalRecords, earliest] =
    await Promise.all([
    Invoice.aggregate<{
      _id: null;
      count: number;
      invoiced: number;
      paid: number;
      outstanding: number;
    }>([
      { $match: { status: 'finalised', ...inRange } },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          invoiced: { $sum: '$totalAmountPence' },
          paid: { $sum: '$amountPaidPence' },
          // A credit balance (overpayment) is not money owed, so it is floored
          // at zero rather than netted off another invoice's debt.
          outstanding: { $sum: { $max: ['$balanceDuePence', 0] } },
        },
      },
    ]),
    Invoice.aggregate<{ _id: null; count: number; invoiced: number }>([
      // "This month" is always the calendar month, whatever the window is: it
      // answers a different question from the window totals.
      { $match: { status: 'finalised', invoiceDate: { $gte: monthStart } } },
      { $group: { _id: null, count: { $sum: 1 }, invoiced: { $sum: '$totalAmountPence' } } },
    ]),
    Invoice.aggregate<{ _id: string; count: number; invoiced: number; paid: number }>([
      { $match: { status: 'finalised', ...inRange } },
      {
        $group: {
          // Grouped in UTC, the same basis the invoice date is stored on, so a
          // month boundary cannot move with the server's time zone.
          _id: { $dateToString: { date: '$invoiceDate', format: '%Y-%m', timezone: 'UTC' } },
          count: { $sum: 1 },
          invoiced: { $sum: '$totalAmountPence' },
          paid: { $sum: '$amountPaidPence' },
        },
      },
      { $sort: { _id: -1 } },
    ]),
    Invoice.aggregate<{ _id: 'paid' | 'partially-paid' | 'unpaid'; count: number }>([
      { $match: { status: 'finalised', ...inRange } },
      {
        $project: {
          state: {
            $switch: {
              branches: [
                // Settled: nothing left to collect.
                { case: { $lte: ['$balanceDuePence', 0] }, then: 'paid' },
                // Something has been received, but not all of it.
                { case: { $gt: ['$amountPaidPence', 0] }, then: 'partially-paid' },
              ],
              default: 'unpaid',
            },
          },
        },
      },
      { $group: { _id: '$state', count: { $sum: 1 } } },
    ]),
    Invoice.countDocuments({ status: 'draft', ...inRange }),
    Invoice.countDocuments({ status: 'void', ...inRange }),
    Invoice.countDocuments({ ...inRange }),
    // Only needed to decide where the "all time" chart should start.
    rangeStart
      ? Promise.resolve(null)
      : Invoice.findOne({ status: 'finalised' })
          .sort({ invoiceDate: 1 })
          .select('invoiceDate')
          .lean(),
  ]);

  const t = totals[0];
  const m = monthly[0];
  const byState = new Map(payment.map((p) => [p._id, p.count]));

  /**
   * The months the chart plots, oldest first, with the empty ones filled in. A
   * month with no invoices is a real and useful reading, and leaving it out
   * would silently compress the axis and misrepresent the shape of the series.
   */
  const found = new Map(series.map((row) => [row._id, row]));
  let spanMonths: number;
  if (range.months !== null) {
    spanMonths = range.months;
  } else if (earliest?.invoiceDate) {
    const from = new Date(earliest.invoiceDate);
    spanMonths =
      (now.getUTCFullYear() - from.getUTCFullYear()) * 12 +
      (now.getUTCMonth() - from.getUTCMonth()) +
      1;
  } else {
    spanMonths = 1;
  }
  spanMonths = Math.max(1, Math.min(spanMonths, MAX_SERIES_MONTHS));

  const filled: MonthlyStat[] = [];
  for (let back = spanMonths - 1; back >= 0; back -= 1) {
    const key = monthKeyUTC(monthStartUTC(now, back));
    const row = found.get(key);
    filled.push({
      month: key,
      count: row?.count ?? 0,
      invoicedPence: row?.invoiced ?? 0,
      paidPence: row?.paid ?? 0,
    });
  }

  return {
    totalInvoices: t?.count ?? 0,
    totalDrafts: draftCount,
    totalVoided: voidCount,
    totalRecords,
    totalInvoicedPence: t?.invoiced ?? 0,
    totalPaidPence: t?.paid ?? 0,
    totalOutstandingPence: t?.outstanding ?? 0,
    invoicesThisMonth: m?.count ?? 0,
    invoicedThisMonthPence: m?.invoiced ?? 0,
    paidCount: byState.get('paid') ?? 0,
    partiallyPaidCount: byState.get('partially-paid') ?? 0,
    unpaidCount: byState.get('unpaid') ?? 0,
    // Oldest first: a chart reads left to right, and the UI reverses it for the
    // table beneath, which reads most recent first.
    monthly: filled,
    rangeKey,
    rangeLabel: range.label,
    rangeStartISO: rangeStart ? rangeStart.toISOString() : null,
    generatedAtISO: new Date().toISOString(),
  };
}

export interface ActivityEntry {
  id: string;
  action: string;
  /** Plain-English description, built from the action and its metadata. */
  description: string;
  actorName: string;
  invoiceId: string | null;
  invoiceNumber: number | null;
  timestampISO: string;
}

const ACTION_LABELS: Record<string, string> = {
  'auth.register-superadmin': 'registered the first administrator account',
  'auth.login': 'signed in',
  'auth.login-failed': 'failed a sign-in attempt',
  'auth.logout': 'signed out',
  'auth.password-change': 'changed their password',
  'user.create': 'created an account',
  'user.update': 'updated an account',
  'user.activate': 'activated an account',
  'user.deactivate': 'deactivated an account',
  'user.role-change': 'changed an account role',
  'user.password-reset': 'reset an account password',
  'user.sessions-revoked': 'revoked active sessions',
  'invoice.draft-create': 'started a draft invoice',
  'invoice.draft-update': 'edited a draft invoice',
  'invoice.draft-delete': 'deleted a draft invoice',
  'invoice.finalise': 'issued an invoice',
  'invoice.void': 'voided an invoice',
  'invoice.duplicate': 'duplicated an invoice',
  'invoice.pdf-download': 'downloaded an invoice PDF',
  'invoice.pdf-regenerate': 'regenerated an invoice PDF',
  'settings.update': 'updated the company settings',
  'settings.calculation-rule-confirm': 'confirmed the invoice calculation rule',
};

/**
 * The newest entries from the audit trail, for the dashboard's activity feed.
 *
 * Audit entries are the only record of who did what, so they are read, never
 * written, here -- and failed sign-ins are left out of the feed: they are kept in
 * the trail, but a list of them on the dashboard would read as activity by the
 * named account when it may well be someone guessing at it.
 */
export async function recentActivity(limit = 8): Promise<ActivityEntry[]> {
  await connectToDatabase();
  const { AuditLog } = await import('@/models/AuditLog');

  const entries = await AuditLog.find({ action: { $ne: 'auth.login-failed' } })
    .sort({ timestamp: -1 })
    .limit(Math.min(Math.max(limit, 1), 50))
    .lean();

  const actorIds = [...new Set(entries.map((e) => e.userId).filter(Boolean).map(String))];
  const invoiceIds = [...new Set(entries.map((e) => e.invoiceId).filter(Boolean).map(String))];

  const [actors, invoices] = await Promise.all([
    User.find({ _id: { $in: actorIds } }).select('name').lean(),
    Invoice.find({ _id: { $in: invoiceIds } }).select('invoiceNumber').lean(),
  ]);
  const nameById = new Map(actors.map((u) => [String(u._id), u.name]));
  const numberById = new Map(invoices.map((i) => [String(i._id), i.invoiceNumber ?? null]));

  return entries.map((e) => ({
    id: String(e._id),
    action: e.action,
    description: ACTION_LABELS[e.action] ?? e.action,
    // userEmail is the fallback for an action taken before any account existed.
    actorName: (e.userId && nameById.get(String(e.userId))) || e.userEmail || 'System',
    invoiceId: e.invoiceId ? String(e.invoiceId) : null,
    invoiceNumber: e.invoiceId ? (numberById.get(String(e.invoiceId)) ?? null) : null,
    timestampISO: new Date(e.timestamp).toISOString(),
  }));
}
