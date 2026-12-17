'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Wallet,
  HandCoins,
  AlertCircle,
  FileCheck2,
  RefreshCw,
  ChevronRight,
  Inbox,
  CloudOff,
  ReceiptText,
} from 'lucide-react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  Alert,
  Button,
  EmptyState,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { InvoiceTable } from '@/components/invoices/InvoiceTable';
import { FinancialStatCard } from '@/components/dashboard/FinancialStatCard';
import { DashboardDateFilter } from '@/components/dashboard/DashboardDateFilter';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import { MonthlyInvoicingCard } from '@/components/dashboard/MonthlyInvoicingCard';
import { InvoiceStatusCard } from '@/components/dashboard/InvoiceStatusCard';
import { formatGBP } from '@/lib/money';
import { formatDateTime, cn } from '@/lib/utils';
import { useDashboardAndHistorySync } from '@/lib/dashboard-sync';
import type { DashboardStats, ActivityEntry, DashboardRangeKey } from '@/features/invoice/queries';
import type { InvoiceListRow } from '@/features/invoice/types';
import { appPath } from '@/lib/base-path';

export interface DashboardData {
  stats: DashboardStats;
  recent: InvoiceListRow[];
  activity: ActivityEntry[];
  canViewActivity: boolean;
  nextInvoiceNumber: number;
  /** What that number will print as, e.g. 15-12-26-1035. */
  nextInvoiceNumberLabel: string;
}

/** How often the figures are re-read from the database. */
const REFRESH_MS = 30_000;

/**
 * The live part of the dashboard.
 *
 * The server renders this once with figures it has already read, so the first
 * paint carries real data and there is no loading flash and no hydration
 * mismatch. After that it re-reads /api/dashboard every thirty seconds.
 *
 * Two things keep the query count down: a hidden tab does not poll at all
 * (nobody is looking), and becoming visible again triggers one immediate
 * refresh rather than waiting out the interval.
 *
 * Every number drawn here arrives from that endpoint, which aggregates in
 * MongoDB. There are no sample figures and no placeholders: an empty database
 * renders zeros and says why, and a failed refresh keeps the last figures it
 * successfully read and says so rather than substituting anything.
 */
export function DashboardLive({
  initial,
  greeting,
  firstName,
}: {
  initial: DashboardData;
  greeting: string;
  firstName: string;
}) {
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
      const res = await fetch(appPath(`/api/dashboard?range=${encodeURIComponent(key)}`), {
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

  useDashboardAndHistorySync(() => {
    void refresh(range, false);
  });

  const { stats, recent, activity, canViewActivity } = data;
  const nothingYet = stats.totalRecords === 0 && stats.rangeKey === 'all';
  const noneInRange = stats.totalRecords === 0;
  const owing = stats.unpaidCount + stats.partiallyPaidCount;
  const collectedShare =
    stats.totalInvoicedPence > 0 ? stats.totalPaidPence / stats.totalInvoicedPence : 0;
  const outstandingShare =
    stats.totalInvoicedPence > 0 ? stats.totalOutstandingPence / stats.totalInvoicedPence : 0;

  return (
    <>
      <DashboardHeader
        greeting={greeting}
        firstName={firstName}
        nextInvoiceNumber={data.nextInvoiceNumber}
        nextInvoiceNumberLabel={data.nextInvoiceNumberLabel}
        filter={
          <DashboardDateFilter value={range} onChange={chooseRange} disabled={refreshing} />
        }
      />

      {/**
       * A failed refresh is shown, never papered over. The figures on screen are
       * the last ones actually read from the database, and this says so.
       */}
      {staleError ? (
        <Alert tone="warning" className="mb-4" title="Showing the last figures read">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex items-center gap-1.5">
              <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
              {staleError}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refresh(range, true)}
              loading={refreshing}
            >
              {refreshing ? null : <RefreshCw className="h-3.5 w-3.5" aria-hidden />}
              Retry
            </Button>
          </div>
        </Alert>
      ) : null}

      {/* How fresh the figures are, and the manual refresh. */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          <span
            className={cn(
              'mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle',
              staleError ? 'bg-status-part' : 'bg-status-paid',
            )}
            aria-hidden
          />
          <span className="hidden sm:inline">
            {staleError ? 'Last successful read from MongoDB' : 'Live from MongoDB · read'}{' '}
          </span>
          <span className="sm:hidden">Read </span>
          <span className="tnum">{formatDateTime(stats.generatedAtISO)}</span>
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void refresh(range, true)}
          loading={refreshing}
          aria-label="Refresh figures now"
          className="shrink-0"
        >
          {refreshing ? null : <RefreshCw className="h-3.5 w-3.5" aria-hidden />}
          <span className="hidden sm:inline">Refresh now</span>
          <span className="sm:hidden">Refresh</span>
        </Button>
      </div>

      {/* The four headline figures. All four cover the selected period. */}
      <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <FinancialStatCard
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
          context={
            stats.totalVatPence > 0 ? (
              <>
                {stats.rangeLabel} · includes{' '}
                <span className="font-medium text-foreground/80 tnum">
                  {formatGBP(stats.totalVatPence)}
                </span>{' '}
                VAT
              </>
            ) : (
              `${stats.rangeLabel} · voids excluded`
            )
          }
          icon={Wallet}
          tint="brand"
        />
        <FinancialStatCard
          label="Total received"
          value={formatGBP(stats.totalPaidPence)}
          context={
            stats.totalInvoicedPence > 0
              ? `${Math.round(collectedShare * 100)}% of invoiced value collected`
              : 'Nothing invoiced in this period'
          }
          icon={HandCoins}
          tint="paid"
          meter={
            stats.totalInvoicedPence > 0 ? { share: collectedShare, tone: 'paid' } : undefined
          }
        />
        <FinancialStatCard
          label="Outstanding"
          value={formatGBP(stats.totalOutstandingPence)}
          context={`${owing} invoice${owing === 1 ? '' : 's'} still owing`}
          icon={AlertCircle}
          tint="owing"
          meter={
            stats.totalInvoicedPence > 0 ? { share: outstandingShare, tone: 'owing' } : undefined
          }
        />
        <FinancialStatCard
          label="Invoices issued"
          value={String(stats.totalInvoices)}
          context={
            <>
              {stats.rangeLabel} ·{' '}
              {[
                stats.historicalInvoices > 0
                  ? `${stats.generatedInvoices} generated · ${stats.historicalInvoices} historical`
                  : null,
                `${stats.totalDrafts} draft${stats.totalDrafts === 1 ? '' : 's'}`,
                stats.totalVoided > 0 ? `${stats.totalVoided} void` : null,
                `${stats.invoicesThisMonth} this month`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </>
          }
          icon={FileCheck2}
          tint="neutral"
        />
      </div>

      {/* Analytics. Two thirds / one third from xl, stacked below it. */}
      <div className="mt-3 grid grid-cols-1 items-stretch gap-3 xl:grid-cols-3">
        <MonthlyInvoicingCard
          monthly={stats.monthly}
          rangeLabel={stats.rangeLabel}
          emptyBecauseNoRecords={nothingYet}
        />
        <InvoiceStatusCard
          paidCount={stats.paidCount}
          partiallyPaidCount={stats.partiallyPaidCount}
          unpaidCount={stats.unpaidCount}
          unknownCount={stats.unknownStatusCount}
          outstandingPence={stats.totalOutstandingPence}
          rangeLabel={stats.rangeLabel}
        />
      </div>

      {/* Recent invoices. */}
      <Card className="mt-3">
        <CardHeader className="flex-row items-center justify-between gap-3 border-b border-border">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ReceiptText className="h-4 w-4 text-muted-foreground" aria-hidden />
              Recent invoices
            </CardTitle>
            <CardDescription className="hidden sm:block">
              The eight most recently created records, drafts included.
            </CardDescription>
          </div>
          <Link
            href="/dashboard/history"
            className="flex shrink-0 items-center gap-0.5 rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-hover"
          >
            View all
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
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
        <Card className="mt-3">
          <CardHeader className="border-b border-border">
            <CardTitle className="text-sm">Recent activity</CardTitle>
            <CardDescription>
              From the audit trail: who did what, and when. Failed sign-ins are recorded but not
              listed here.
            </CardDescription>
          </CardHeader>
          {activity.length === 0 ? (
            <EmptyState
              icon={Inbox}
              compact
              title="No activity recorded yet"
              description="Entries appear as accounts and invoices are used."
            />
          ) : (
            <ol className="px-5 py-5">
              {activity.map((entry, index) => (
                <li key={entry.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {/* The connecting rule, drawn per item so the last one stops. */}
                  {index < activity.length - 1 ? (
                    <span className="absolute left-[5px] top-4 h-full w-px bg-border" aria-hidden />
                  ) : null}
                  <span
                    className="relative mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-primary ring-4 ring-primary/15"
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      <span className="font-medium">{entry.actorName}</span>{' '}
                      <span className="text-muted-foreground">{entry.description}</span>{' '}
                      {entry.invoiceNumberLabel !== null ? (
                        <Link
                          href={`/dashboard/invoices/${entry.invoiceId}`}
                          className="font-medium text-primary hover:underline tnum"
                        >
                          {entry.invoiceNumberLabel}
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

      {/**
       * The two empty states, which say different things. An empty database is
       * a new installation; an empty period is a filter choice. Neither is
       * drawn as a chart of zeros.
       */}
      {nothingYet ? (
        <Card className="mt-3">
          <EmptyState
            icon={Inbox}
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
        <Alert tone="info" className="mt-3" title="No records in this period">
          There are invoices in the database, but none dated within {stats.rangeLabel.toLowerCase()}
          . Choose a longer period to see them.
        </Alert>
      ) : null}

      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Every figure covers {stats.rangeLabel.toLowerCase()}, by invoice date, and is read live from
        MongoDB. Totals cover issued invoices only: a voided invoice keeps its record and its PDF
        but is excluded from the money figures, and a draft has no invoice number and is not counted
        as issued. Outstanding is the sum of the balances still owed, with overpaid invoices treated
        as nil rather than as a credit against others. Amounts received are VAT-inclusive, as
        recorded on the invoice.
      </p>
    </>
  );
}
