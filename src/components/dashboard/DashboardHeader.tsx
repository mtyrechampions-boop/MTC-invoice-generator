'use client';

import * as React from 'react';
import Link from 'next/link';
import { FilePlus2, Hash } from 'lucide-react';
import { buttonVariants } from '@/components/ui/variants';

/**
 * The welcome band at the top of the dashboard.
 *
 * It carries the greeting, the next invoice number, the primary action, and the
 * period control -- four things that belong together because they are the
 * context for everything below. Putting the period control here rather than
 * floating above the cards is the point: the reader sees whose dashboard it is,
 * what period it covers, and what to do next, in one band.
 *
 * The next invoice number is NOT computed here. It is read from the invoice
 * counter on the server and refreshed by /api/dashboard with everything else,
 * so it is the number the next finalisation will actually allocate rather than
 * a client-side guess at it.
 */
export function DashboardHeader({
  greeting,
  firstName,
  nextInvoiceNumber,
  nextInvoiceNumberLabel,
  filter,
}: {
  greeting: string;
  firstName: string;
  /**
   * The next sequence, and what it will print as.
   *
   * Both, because the band shows the issued form and the sequence is still
   * what the counter holds -- keeping the raw number in the props means a
   * caller that wants it has not lost it behind the formatting.
   */
  nextInvoiceNumber: number;
  nextInvoiceNumberLabel: string;
  /** The period control, rendered inside the band. */
  filter?: React.ReactNode;
}) {
  return (
    <div className="mb-4 rounded-lg border border-border bg-surface px-4 py-4 shadow-card sm:px-5 sm:py-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight sm:text-[22px]">
            {greeting}, {firstName}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Invoicing, payments and outstanding balances at a glance.
          </p>
          <p className="mt-2.5 inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2 py-1 text-xs text-muted-foreground ring-1 ring-inset ring-border">
            <Hash className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Next invoice number
            <span className="font-semibold text-foreground tnum">{nextInvoiceNumberLabel}</span>
          </p>
        </div>

        <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center lg:flex-col lg:items-end xl:flex-row xl:items-center">
          {filter}
          <Link
            href="/dashboard/invoices/new"
            className={buttonVariants({ className: 'w-full shrink-0 sm:w-auto' })}
          >
            <FilePlus2 className="h-4 w-4" aria-hidden />
            Create Invoice
          </Link>
        </div>
      </div>
    </div>
  );
}
