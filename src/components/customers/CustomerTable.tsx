'use client';

/*
 * A client component, like every other table in the application, and for a
 * reason that is easy to trip over: the UI kit it draws from is marked
 * 'use client', so an icon COMPONENT passed to EmptyState from the server
 * would be a function crossing the boundary. React refuses that, and the page
 * fails to render with "Functions cannot be passed directly to Client
 * Components". Nothing here needs the server -- the rows arrive already
 * shaped by the page -- so the boundary belongs on this side of it.
 */
import Link from 'next/link';
import { Users } from 'lucide-react';
import { Table, THead, TBody, TR, TH, TD, Badge, EmptyState } from '@/components/ui';
import { formatGBP } from '@/lib/money';
import type { CustomerListRow } from '@/features/customer/queries';

/**
 * The customer directory table.
 *
 * A server component: the rows arrive already aggregated and already paged, so
 * nothing here fetches, filters or sorts. The money columns are the customer's
 * finalised, undeleted invoices -- the same scope as the dashboard -- and the
 * column headings say so rather than leaving the reader to assume.
 *
 * On a narrow screen the table scrolls sideways rather than collapsing into
 * cards: these are figures people compare down a column, and a stack of cards
 * makes that impossible.
 */
export function CustomerTable({ rows }: { rows: CustomerListRow[] }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No customers yet"
        description="Add a customer here, or create one while preparing an invoice. Invoices never require a saved customer."
      />
    );
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <THead>
          <TR>
            <TH>Customer</TH>
            <TH>Contact</TH>
            <TH className="text-right">Vehicles</TH>
            <TH className="text-right">Invoices</TH>
            <TH className="text-right">Invoiced</TH>
            <TH className="text-right">Received</TH>
            <TH className="text-right">Outstanding</TH>
            <TH>Latest</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((row) => (
            <TR key={row.id}>
              <TD>
                <Link
                  href={`/dashboard/customers/${row.id}`}
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {row.name}
                </Link>
                {!row.isActive ? (
                  <Badge tone="neutral" className="ml-2">
                    Archived
                  </Badge>
                ) : null}
              </TD>
              <TD>
                <span className="block text-xs">{row.phone || '—'}</span>
                <span className="block text-xs text-muted-foreground">{row.email || ''}</span>
              </TD>
              <TD className="text-right tabular-nums">{row.vehicleCount}</TD>
              <TD className="text-right tabular-nums">{row.invoiceCount}</TD>
              <TD className="text-right tabular-nums">{formatGBP(row.totalInvoicedPence)}</TD>
              <TD className="text-right tabular-nums">{formatGBP(row.totalReceivedPence)}</TD>
              <TD
                className={
                  row.totalOutstandingPence > 0
                    ? 'text-right font-medium tabular-nums text-status-unpaid-ink'
                    : 'text-right tabular-nums'
                }
              >
                {formatGBP(row.totalOutstandingPence)}
              </TD>
              <TD className="whitespace-nowrap text-xs text-muted-foreground">
                {row.latestInvoiceDate
                  ? new Date(row.latestInvoiceDate).toLocaleDateString('en-GB')
                  : '—'}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}
