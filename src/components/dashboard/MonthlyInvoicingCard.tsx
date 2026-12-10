'use client';

import * as React from 'react';
import { BarChart3, Table2, LineChart } from 'lucide-react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  EmptyState,
} from '@/components/ui';
import {
  MonthlyBarChart,
  monthParts,
  SERIES_INVOICED,
  SERIES_RECEIVED,
  type MonthlyBar,
} from '@/components/dashboard/charts';
import { formatGBP } from '@/lib/money';
import { cn } from '@/lib/utils';

/** The two series, as a legend. One source, so the chart cannot disagree. */
function Legend() {
  return (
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
  );
}

/**
 * Monthly invoicing: the chart, and the same figures as a table.
 *
 * The table is not a fallback, it is the record. The chart is a summary of
 * shape; the table is what a screen reader reads, what a printout carries, and
 * what somebody checks a figure against. Both are driven by one array, so they
 * cannot drift.
 *
 * The switch between them is an explicit two-option control rather than a
 * disclosure triangle, because "show me the numbers" is a thing people want
 * repeatedly rather than once. The chosen view is remembered for the session
 * only -- it is a way of looking at the page, not a setting.
 */
export function MonthlyInvoicingCard({
  monthly,
  rangeLabel,
  emptyBecauseNoRecords,
}: {
  monthly: MonthlyBar[];
  rangeLabel: string;
  /** True when the database is empty, as opposed to empty for this period. */
  emptyBecauseNoRecords: boolean;
}) {
  const [view, setView] = React.useState<'chart' | 'table'>('chart');
  const hasData = monthly.some((m) => m.count > 0);

  const span =
    monthly.length > 0
      ? ` ${monthParts(monthly[0]!.month).long} to ${monthParts(monthly[monthly.length - 1]!.month).long}.`
      : '';

  return (
    <Card className="flex min-w-0 flex-col xl:col-span-2">
      <CardHeader className="gap-3 border-b border-border sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-sm">
            <LineChart className="h-4 w-4 text-muted-foreground" aria-hidden />
            Monthly invoicing
          </CardTitle>
          <CardDescription>
            Issued invoices by invoice date, oldest first.
            {span}
          </CardDescription>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {view === 'chart' && hasData ? <Legend /> : null}
          {hasData ? (
            <div
              role="radiogroup"
              aria-label="How to show these figures"
              className="inline-flex rounded-md border border-border bg-surface-2 p-0.5"
            >
              {(
                [
                  { key: 'chart', label: 'Chart', icon: BarChart3 },
                  { key: 'table', label: 'Table', icon: Table2 },
                ] as const
              ).map((option) => {
                const Icon = option.icon;
                const active = view === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setView(option.key)}
                    title={`${option.label} view`}
                    className={cn(
                      'inline-flex min-h-6 min-w-6 items-center justify-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'bg-surface text-foreground shadow-card'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden />
                    <span className="sr-only sm:not-sr-only">{option.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </CardHeader>

      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col justify-center',
          view === 'chart' ? 'px-3 pb-4 pt-4 sm:px-5' : '',
        )}
      >
        {!hasData ? (
          <div className="px-3 sm:px-5">
            <EmptyState
              icon={BarChart3}
              title="Nothing to chart yet"
              description={
                emptyBecauseNoRecords
                  ? 'The chart fills in as invoices are issued.'
                  : `No invoices were issued in this period (${rangeLabel.toLowerCase()}).`
              }
            />
          </div>
        ) : view === 'chart' ? (
          <MonthlyBarChart data={monthly} />
        ) : (
          /* Most recent first here, the opposite of the chart: a chart reads
             left to right through time, a table reads from the top down and
             the newest month is the one being looked for. */
          <div className="max-h-[320px] overflow-y-auto">
            {/* Named so scripts/dashboard-shots.mjs can check these figures
                against the chart's, rather than picking a table by position. */}
            <Table className="mtc-monthly-table">
              <THead className="sticky top-0 z-10">
                <TR className="hover:bg-transparent">
                  <TH>Month</TH>
                  <TH className="text-right">Issued</TH>
                  <TH className="text-right">Invoiced</TH>
                  <TH className="text-right">Received</TH>
                </TR>
              </THead>
              <TBody>
                {[...monthly].reverse().map((row) => (
                  <TR key={row.month}>
                    <TD className="whitespace-nowrap">{monthParts(row.month).long}</TD>
                    <TD className="text-right tnum">{row.count}</TD>
                    <TD className="text-right font-medium tnum">{formatGBP(row.invoicedPence)}</TD>
                    <TD className="text-right tnum">{formatGBP(row.paidPence)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </div>
    </Card>
  );
}
