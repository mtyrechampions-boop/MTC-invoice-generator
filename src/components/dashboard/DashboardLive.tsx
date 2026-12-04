'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Wallet,
  AlertCircle,
  FileCheck2,
  RefreshCw,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  ChevronRight,
} from 'lucide-react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  Alert,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  Button,
  EmptyState,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { InvoiceTable } from '@/components/invoices/InvoiceTable';
import {
  MonthlyBarChart,
  StatusDonut,
  monthParts,
  SERIES_INVOICED,
  SERIES_RECEIVED,
} from '@/components/dashboard/charts';
import { formatGBP } from '@/lib/money';
import { formatDateTime, cn } from '@/lib/utils';
import type {
  DashboardStats,
  ActivityEntry,
  DashboardRangeKey,
} from '@/features/invoice/queries';
import type { InvoiceListRow } from '@/features/invoice/types';

export interface DashboardData {
  stats: DashboardStats;
  recent: InvoiceListRow[];
  activity: ActivityEntry[];
  canViewActivity: boolean;
  nextInvoiceNumber: number;
}

/** How often the figures are re-read from the database. */
const REFRESH_MS = 30_000;

/**
 * The ranges offered in the filter. The labels and keys mirror
 * DASHBOARD_RANGES on the server; the server narrows whatever arrives to a
 * known key, so this list is a convenience, not a trust boundary.
 */
const RANGES: { key: DashboardRangeKey; label: string; short: string }[] = [
  { key: '3m', label: 'Last 3 months', short: '3M' },
  { key: '6m', label: 'Last 6 months', short: '6M' },
  { key: '12m', label: 'Last 12 months', short: '12M' },
  { key: 'all', label: 'All time', short: 'All' },
];

/* Tints for the stat-card icons. Deliberately a fixed set rather than arbitrary
   colour: four meanings, four tints, used consistently. */
const TINTS = {
  blue: 'bg-blue-50 text-blue-700',
  navy: 'bg-primary/10 text-primary',
  green: 'bg-emerald-50 text-emerald-700',
  amber: 'bg-amber-50 text-amber-700',
} as const;

function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  tint,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tint: keyof typeof TINTS;
}) {
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <span className={cn('rounded-xl p-2.5', TINTS[tint])}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      </div>
      <p className="mt-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 break-words text-2xl font-semibold leading-tight tnum sm:text-[26px]">
        {value}
      </p>
      {sub ? <p className="mt-1.5 text-xs text-muted-foreground">{sub}</p> : null}
    </Card>
  );
}

/** A legend row: swatch, label, count, and share of the total. */
function LegendRow({
  colour,
  label,
  count,
  total,
  icon: Icon,
}: {
  colour: string;
  label: string;
  count: number;
  total: number;
  icon?: React.ComponentType<{ className?: string }>;
}) {
  const share = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <li className="flex items-center gap-2.5 py-1.5 text-sm">
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: colour }}
        aria-hidden
      />
      {Icon ? <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
      <span className="min-w-0 flex-1 truncate text-foreground/80">{label}</span>
      <span className="shrink-0 font-medium tnum">{count}</span>
      <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tnum">
        {total > 0 ? `${share}%` : '—'}
      </span>
    </li>
  );
}

/**
 * The live part of the dashboard.
 *
 * The server renders this once with figures it has already read, so the first
 * paint carries real data and there is no loading flash and no hydration
 * mismatch. After that it re-reads /api/dashboard every thirty seconds.
 *
 * Two things keep the query count down: a hidden tab does not poll at all
 * (nobody is looking), and becoming visible again triggers one immediate refresh
 * rather than waiting out the interval.
 *
 * Every number drawn here arrives from that endpoint, which aggregates in
 * MongoDB. There are no sample figures and no placeholders: an empty database
 * renders zeros and says why.
 */
export function DashboardLive({ initial }: { initial: DashboardData }) {
  const [data, setData] = React.useState(initial);
  const [range, setRange] = React.useState<DashboardRangeKey>(initial.stats.rangeKey);
  const [refreshing, setRefreshing] = React.useState(false);
  const [staleError, setStaleError] = React.useState<string | null>(null);

  // If the server component re-renders with newer data (a router.refresh()
  // after an invoice is issued, say), take it.
  React.useEffect(() => {
    setData(initial);
    setRange(initial.stats.rangeKey);
  }, [initial]);

  const refresh = React.useCallback(async (key: DashboardRangeKey, showSpinner: boolean) => {
    if (showSpinner) setRefreshing(true);
    try {
      const res = await fetch(`/api/dashboard?range=${encodeURIComponent(key)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        // Keep showing the last good figures rather than blanking the page, and
        // say so, so nobody reads a stale number as a current one.
        setStaleError(
          res.status === 401
            ? 'Your session has expired. Sign in again to see live figures.'
            : 'The figures could not be refreshed just now.',
        );
        return;
      }
      setData((await res.json()) as DashboardData);
      setStaleError(null);
    } catch {
      setStaleError('The figures could not be refreshed just now.');
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer === null) timer = setInterval(() => void refresh(range, false), REFRESH_MS);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh(range, false);
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh, range]);

  /** Switching range re-reads immediately; the poll then follows the new range. */
  function chooseRange(key: DashboardRangeKey) {
    if (key === range) return;
    setRange(key);
    void refresh(key, true);
  }

  const { stats, recent, activity, canViewActivity } = data;
  const nothingYet = stats.totalRecords === 0 && stats.rangeKey === 'all';
  const noneInRange = stats.totalRecords === 0;
  const owing = stats.unpaidCount + stats.partiallyPaidCount;
  const settledShare =
    stats.totalInvoicedPence > 0
      ? Math.round((stats.totalPaidPence / stats.totalInvoicedPence) * 100)
      : 0;

  const statusSlices = [
    { label: 'Paid in full', count: stats.paidCount, colour: '#059669', icon: CircleCheck },
    {
      label: 'Partially paid',
      count: stats.partiallyPaidCount,
      colour: '#d97706',
      icon: CircleDashed,
    },
    { label: 'Unpaid', count: stats.unpaidCount, colour: '#1e3a8a', icon: CircleSlash },
  ];
  const issuedInStatus = statusSlices.reduce((sum, s) => sum + s.count, 0);

  return (
    <>
      {staleError ? (
        <Alert tone="warning" className="mb-4" title="Showing the last figures read">
          {staleError}
        </Alert>
      ) : null}

      {/* Toolbar: the period every figure below covers, and how fresh it is. */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          className="inline-flex w-full rounded-lg border border-border bg-surface p-1 shadow-card sm:w-auto"
          role="group"
          aria-label="Period"
        >
          {RANGES.map((option) => {
            const active = option.key === range;
            return (
              <button
                key={option.key}
                type="button"
                onClick={() => chooseRange(option.key)}
                aria-pressed={active}
                className={cn(
                  'flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors sm:flex-none sm:px-3',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <span className="sm:hidden">{option.short}</span>
                <span className="hidden sm:inline">{option.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <p className="text-xs text-muted-foreground">
            <span className="hidden sm:inline">Live from MongoDB · read </span>
            <span className="sm:hidden">Read </span>
            {formatDateTime(stats.generatedAtISO)}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void refresh(range, true)}
            loading={refreshing}
            aria-label="Refresh figures now"
            className="shrink-0"
          >
            {refreshing ? null : <RefreshCw className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">Refresh now</span>
            <span className="sm:hidden">Refresh</span>
          </Button>
        </div>
      </div>

      {/* The four headline figures. All four cover the selected period. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total invoiced"
          value={formatGBP(stats.totalInvoicedPence)}
          /**
           * The VAT inside the total, when there is any.
           *
           * Shown on the invoiced tile rather than as a fifth tile because it is
           * a part of that figure, not a figure beside it -- and because it is
           * zero for every invoice issued under the old no-VAT rule, so a tile
           * reading "£0.00 VAT" would be a permanent fixture on an installation
           * with only historical invoices. It appears when it is non-zero and
           * says nothing when there is nothing to say.
           */
          sub={
            stats.totalVatPence > 0
              ? `Includes ${formatGBP(stats.totalVatPence)} VAT · ${stats.rangeLabel}`
              : `${stats.rangeLabel} · voids excluded`
          }
          icon={Wallet}
          tint="navy"
        />
        <StatCard
          label="Total received"
          value={formatGBP(stats.totalPaidPence)}
          sub={
            stats.totalInvoicedPence > 0
              ? `${settledShare}% of invoiced collected`
              : 'Nothing invoiced in this period'
          }
          icon={CircleCheck}
          tint="green"
        />
        <StatCard
          label="Outstanding"
          value={formatGBP(stats.totalOutstandingPence)}
          sub={`${owing} invoice${owing === 1 ? '' : 's'} still owing`}
          icon={AlertCircle}
          tint="amber"
        />
        <StatCard
          label="Invoices issued"
          value={String(stats.totalInvoices)}
          sub={[
            `${stats.totalDrafts} draft${stats.totalDrafts === 1 ? '' : 's'}`,
            stats.totalVoided > 0 ? `${stats.totalVoided} void` : null,
            `${stats.invoicesThisMonth} this month`,
          ]
            .filter(Boolean)
            .join(' · ')}
          icon={FileCheck2}
          tint="blue"
        />
      </div>

      {/* Charts. Two thirds / one third from xl, stacked below it. */}
      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader className="gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <CardTitle>Monthly invoicing</CardTitle>
              <CardDescription>
                Issued invoices by invoice date, oldest first.
                {stats.monthly.length > 0
                  ? ` ${monthParts(stats.monthly[0]!.month).long} to ${monthParts(stats.monthly[stats.monthly.length - 1]!.month).long}.`
                  : ''}
              </CardDescription>
            </div>
            <ul className="flex shrink-0 items-center gap-4 text-xs text-muted-foreground">
              <li className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: SERIES_INVOICED }}
                  aria-hidden
                />
                Invoiced
              </li>
              <li className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: SERIES_RECEIVED }}
                  aria-hidden
                />
                Received
              </li>
            </ul>
          </CardHeader>

          <div className="px-3 pb-4 sm:px-5">
            {stats.monthly.some((m) => m.count > 0) ? (
              <>
                <MonthlyBarChart data={stats.monthly} />
                {/* The same figures as text. The chart is a summary; this is the
                    record, and it is what a screen reader or a printout gets. */}
                <details className="mt-2 rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                    Show these months as a table
                  </summary>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Month</TH>
                        <TH className="text-right">Issued</TH>
                        <TH className="text-right">Invoiced</TH>
                        <TH className="text-right">Received</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {[...stats.monthly].reverse().map((row) => (
                        <TR key={row.month}>
                          <TD className="whitespace-nowrap">{monthParts(row.month).long}</TD>
                          <TD className="text-right tnum">{row.count}</TD>
                          <TD className="text-right tnum">{formatGBP(row.invoicedPence)}</TD>
                          <TD className="text-right tnum">{formatGBP(row.paidPence)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </details>
              </>
            ) : (
              <EmptyState
                title="Nothing to chart yet"
                description={
                  nothingYet
                    ? 'The chart fills in as invoices are issued.'
                    : `No invoices were issued in this period (${stats.rangeLabel.toLowerCase()}).`
                }
              />
            )}
          </div>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Invoice status</CardTitle>
            <CardDescription>Issued invoices, {stats.rangeLabel.toLowerCase()}.</CardDescription>
          </CardHeader>
          <div className="px-5 pb-5">
            {issuedInStatus === 0 ? (
              <EmptyState
                title="No issued invoices"
                description="A draft has no invoice number and is not counted here."
              />
            ) : (
              <>
                <StatusDonut
                  slices={statusSlices.map(({ label, count, colour }) => ({
                    label,
                    count,
                    colour,
                  }))}
                  centreLabel={issuedInStatus === 1 ? 'invoice' : 'invoices'}
                />
                <ul className="mt-4 divide-y divide-border">
                  {statusSlices.map((slice) => (
                    <LegendRow
                      key={slice.label}
                      colour={slice.colour}
                      label={slice.label}
                      count={slice.count}
                      total={issuedInStatus}
                      icon={slice.icon}
                    />
                  ))}
                </ul>
                <p className="mt-3 text-xs text-muted-foreground">
                  {formatGBP(stats.totalOutstandingPence)} outstanding across {owing} invoice
                  {owing === 1 ? '' : 's'}.
                </p>
              </>
            )}
          </div>
        </Card>
      </div>

      {/* Recent invoices. */}
      <Card className="mt-4">
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>Recent invoices</CardTitle>
            <CardDescription className="hidden sm:block">
              The eight most recently created records, drafts included.
            </CardDescription>
          </div>
          <Link
            href="/dashboard/history"
            className="flex shrink-0 items-center gap-0.5 text-xs font-medium text-primary hover:underline"
          >
            View all
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        </CardHeader>
        <InvoiceTable
          rows={recent}
          emptyTitle="No invoices yet"
          emptyDescription="Create the first invoice to see it here."
          emptyAction={
            <Link href="/dashboard/invoices/new" className={buttonVariants()}>
              Create New Invoice
            </Link>
          }
        />
      </Card>

      {canViewActivity ? (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>
              From the audit trail: who did what, and when. Failed sign-ins are recorded but not
              listed here.
            </CardDescription>
          </CardHeader>
          {activity.length === 0 ? (
            <EmptyState
              title="No activity recorded yet"
              description="Entries appear as accounts and invoices are used."
            />
          ) : (
            <ol className="px-5 pb-5">
              {activity.map((entry, index) => (
                <li key={entry.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {/* The connecting rule, drawn per item so the last one stops. */}
                  {index < activity.length - 1 ? (
                    <span
                      className="absolute left-[5px] top-4 h-full w-px bg-border"
                      aria-hidden
                    />
                  ) : null}
                  <span
                    className="relative mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary ring-4 ring-primary/10"
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      <span className="font-medium">{entry.actorName}</span>{' '}
                      <span className="text-muted-foreground">{entry.description}</span>{' '}
                      {entry.invoiceNumber !== null ? (
                        <Link
                          href={`/dashboard/invoices/${entry.invoiceId}`}
                          className="font-medium text-primary hover:underline tnum"
                        >
                          #{entry.invoiceNumber}
                        </Link>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground tnum">
                      {formatDateTime(entry.timestampISO)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>
      ) : null}

      {nothingYet ? (
        <Card className="mt-4">
          <EmptyState
            title="No invoices in the database yet"
            description="Every figure above is read from MongoDB, so they will stay at zero until the first invoice is created."
            action={
              <Link href="/dashboard/invoices/new" className={buttonVariants()}>
                Create the first invoice
              </Link>
            }
          />
        </Card>
      ) : noneInRange ? (
        <Alert tone="info" className="mt-4" title="No records in this period">
          There are invoices in the database, but none dated within {stats.rangeLabel.toLowerCase()}.
          Choose a longer period to see them.
        </Alert>
      ) : null}

      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Every figure covers {stats.rangeLabel.toLowerCase()}, by invoice date, and is read live from
        MongoDB. Totals cover issued invoices only: a voided invoice keeps its record and its PDF but
        is excluded from the money figures, and a draft has no invoice number and is not counted as
        issued. Outstanding is the sum of the balances still owed, with overpaid invoices treated as
        nil rather than as a credit against others. There is no VAT on these invoices — the Gross of
        each line equals its VALUE, as confirmed by the business.
      </p>
    </>
  );
}
