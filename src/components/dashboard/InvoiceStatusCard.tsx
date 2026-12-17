'use client';

import * as React from 'react';
import { CircleCheck, CircleDashed, CircleSlash, HelpCircle, PieChart } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription, EmptyState } from '@/components/ui';
import { StatusDonut } from '@/components/dashboard/charts';
import { formatGBP } from '@/lib/money';

/**
 * The payment states, with their tokens.
 *
 * Mutually exclusive by construction in `dashboardStats`:
 *
 *   paid           balance due <= 0            -- nothing left to collect
 *   partially paid something received, balance still outstanding
 *   unpaid         nothing received
 *   unknown        imported historical invoice with incomplete payment info
 *
 * A draft has no invoice number and is not an issued invoice, so it is not
 * counted here; a voided invoice is excluded from the money figures. Both of
 * those are decided server-side, in `dashboardStats`.
 */
const BASE_STATES = [
  {
    key: 'paid' as const,
    label: 'Paid in full',
    colour: 'hsl(var(--status-paid))',
    icon: CircleCheck,
  },
  {
    key: 'part' as const,
    label: 'Partially paid',
    colour: 'hsl(var(--status-part))',
    icon: CircleDashed,
  },
  {
    key: 'unpaid' as const,
    label: 'Unpaid',
    colour: 'hsl(var(--status-unpaid))',
    icon: CircleSlash,
  },
];

const UNKNOWN_STATE = {
  key: 'unknown' as const,
  label: 'Unknown / Needs review',
  colour: 'hsl(var(--muted-foreground))',
  icon: HelpCircle,
};

/**
 * Invoice payment status: a ring, and a legend that agrees with it.
 *
 * The percentages are each state's share of the issued invoices IN THIS CARD,
 * which is the same population the ring draws -- not a share of every record,
 * which would include drafts and voids and would not add up to the ring. They
 * are rounded for display but the counts beside them are exact, so a reader who
 * adds the counts gets the total in the middle.
 */
export function InvoiceStatusCard({
  paidCount,
  partiallyPaidCount,
  unpaidCount,
  unknownCount = 0,
  outstandingPence,
  rangeLabel,
}: {
  paidCount: number;
  partiallyPaidCount: number;
  unpaidCount: number;
  unknownCount?: number;
  outstandingPence: number;
  rangeLabel: string;
}) {
  const counts = {
    paid: paidCount,
    part: partiallyPaidCount,
    unpaid: unpaidCount,
    unknown: unknownCount,
  };
  const states = unknownCount > 0 ? [...BASE_STATES, UNKNOWN_STATE] : BASE_STATES;
  const issued = paidCount + partiallyPaidCount + unpaidCount + unknownCount;
  const owing = partiallyPaidCount + unpaidCount;

  return (
    <Card className="flex min-w-0 flex-col">
      <CardHeader className="border-b border-border">
        <CardTitle className="flex items-center gap-2 text-sm">
          <PieChart className="h-4 w-4 text-muted-foreground" aria-hidden />
          Invoice status
        </CardTitle>
        <CardDescription>Issued invoices, {rangeLabel.toLowerCase()}.</CardDescription>
      </CardHeader>

      <div className="flex flex-1 flex-col px-5 pb-5 pt-5">
        {issued === 0 ? (
          <EmptyState
            icon={PieChart}
            title="No issued invoices"
            description="A draft has no invoice number and is not counted here."
          />
        ) : (
          <>
            <StatusDonut
              slices={states.map((state) => ({
                label: state.label,
                count: counts[state.key],
                colour: state.colour,
              }))}
              centreLabel={issued === 1 ? 'invoice issued' : 'invoices issued'}
            />

            <ul className="mt-5 space-y-1">
              {states.map((state) => {
                const count = counts[state.key];
                const share = issued > 0 ? Math.round((count / issued) * 100) : 0;
                const Icon = state.icon;
                return (
                  <li
                    key={state.key}
                    className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-hover"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: state.colour }}
                      aria-hidden
                    />
                    <Icon
                      className="h-4 w-4 shrink-0"
                      style={{ color: state.colour }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-foreground/85">
                      {state.label}
                    </span>
                    <span className="shrink-0 font-semibold tnum">{count}</span>
                    <span className="w-9 shrink-0 text-right text-xs text-muted-foreground tnum">
                      {share}%
                    </span>
                  </li>
                );
              })}
            </ul>

            <div className="mt-auto pt-4">
              <div className="rounded-lg bg-surface-2 px-3 py-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                  Total outstanding
                </p>
                <p className="mt-1 text-lg font-semibold leading-none tnum">
                  {formatGBP(outstandingPence)}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Across {owing} invoice{owing === 1 ? '' : 's'} still owing.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
