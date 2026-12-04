'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, Copy, Eye, Pencil, Loader2 } from 'lucide-react';
import { Badge, Table, THead, TBody, TR, TH, TD, EmptyState } from '@/components/ui';
import { formatGBP } from '@/lib/money';
import { formatInvoiceDate, formatDateTime } from '@/lib/utils';
import type { InvoiceListRow } from '@/features/invoice/types';

export function StatusBadge({ row }: { row: InvoiceListRow }) {
  if (row.status === 'void') return <Badge tone="danger">Void</Badge>;
  if (row.status === 'draft') return <Badge tone="neutral">Draft</Badge>;
  if (row.balanceDuePence <= 0 && row.totalAmountPence > 0) {
    return <Badge tone="success">Paid</Badge>;
  }
  if (row.amountPaidPence > 0) return <Badge tone="warning">Part paid</Badge>;
  return <Badge tone="info">Outstanding</Badge>;
}

function Money({ pence, muted }: { pence: number; muted?: boolean }) {
  return (
    <span className={`tnum ${muted ? 'text-muted-foreground' : ''}`}>{formatGBP(pence)}</span>
  );
}

const ICON_BUTTON =
  'rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * View / edit / download / duplicate, shared by the table and the card list so
 * the two cannot drift apart.
 *
 * Nothing here is a placeholder: the download link is the real PDF endpoint and
 * is replaced by a disabled marker with a reason when the invoice has no PDF
 * yet, and Edit only appears for a draft, because a finalised invoice is
 * immutable and its editor route would redirect straight back.
 */
function RowActions({
  row,
  busy,
  onDuplicate,
}: {
  row: InvoiceListRow;
  busy: boolean;
  onDuplicate: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <Link
        href={`/dashboard/invoices/${row.id}`}
        className={ICON_BUTTON}
        title="View invoice"
        aria-label={`View invoice ${row.invoiceNumber === null ? 'draft' : `#${row.invoiceNumber}`}`}
      >
        <Eye className="h-4 w-4" />
      </Link>
      {row.status === 'draft' ? (
        <Link
          href={`/dashboard/invoices/${row.id}/edit`}
          className={ICON_BUTTON}
          title="Edit draft"
          aria-label="Edit draft"
        >
          <Pencil className="h-4 w-4" />
        </Link>
      ) : null}
      {row.hasPdf ? (
        <a
          href={`/api/invoices/${row.id}/pdf`}
          className={ICON_BUTTON}
          title="Download PDF"
          aria-label="Download PDF"
        >
          <Download className="h-4 w-4" />
        </a>
      ) : (
        <span
          className="cursor-not-allowed rounded-md p-1.5 text-muted-foreground/40"
          title="No PDF until the invoice is finalised"
          aria-hidden
        >
          <Download className="h-4 w-4" />
        </span>
      )}
      <button
        type="button"
        onClick={onDuplicate}
        disabled={busy}
        className={`${ICON_BUTTON} disabled:opacity-50`}
        title="Duplicate as a new draft"
        aria-label="Duplicate as a new draft"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}

/**
 * The invoice list, in two layouts.
 *
 * A ten-column table cannot be read on a 320px screen, and a horizontally
 * scrolling table is a poor substitute: the columns that matter scroll out of
 * sight. So the same rows render as a table from `md` up and as a stack of cards
 * below it. Both are driven by one array and one set of actions -- the markup
 * differs, the data and the behaviour do not.
 */
export function InvoiceTable({
  rows,
  showCreatedAt = false,
  emptyTitle = 'No invoices yet',
  emptyDescription,
  emptyAction,
}: {
  rows: InvoiceListRow[];
  showCreatedAt?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = React.useState<string | null>(null);

  async function duplicate(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/invoices/${id}/duplicate`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.id) router.push(`/dashboard/invoices/${data.id}/edit`);
      else window.alert(data.error ?? 'Could not duplicate the invoice.');
    } finally {
      setBusyId(null);
    }
  }

  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }

  return (
    <>
      {/* Cards: below md. */}
      <ul className="divide-y divide-border md:hidden">
        {rows.map((row) => (
          <li key={row.id} className="px-3 py-3.5 sm:px-5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <Link
                  href={`/dashboard/invoices/${row.id}`}
                  className="font-semibold tnum hover:underline"
                >
                  {row.invoiceNumber === null ? (
                    <span className="text-muted-foreground">Draft</span>
                  ) : (
                    `#${row.invoiceNumber}`
                  )}
                </Link>
                <p className="mt-0.5 truncate text-sm">
                  {row.customerName || <span className="text-muted-foreground">No customer</span>}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground tnum">
                  {formatInvoiceDate(row.invoiceDateISO)}
                  {row.registrationNumber ? (
                    <>
                      {' · '}
                      <span className="font-medium uppercase text-foreground/70">
                        {row.registrationNumber}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              <StatusBadge row={row} />
            </div>

            <dl className="mt-3 grid grid-cols-3 gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
              <div>
                <dt className="text-muted-foreground">Total</dt>
                <dd className="mt-0.5 font-medium">
                  <Money pence={row.totalAmountPence} />
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Paid</dt>
                <dd className="mt-0.5">
                  <Money pence={row.amountPaidPence} muted />
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Balance</dt>
                <dd className="mt-0.5 font-medium">
                  <Money pence={row.balanceDuePence} />
                </dd>
              </div>
            </dl>

            {showCreatedAt ? (
              <p className="mt-2 text-[11px] text-muted-foreground">
                Created {formatDateTime(row.createdAtISO)} by {row.createdByName}
              </p>
            ) : null}

            <div className="mt-2 flex items-center justify-end gap-2">
              <RowActions
                row={row}
                busy={busyId === row.id}
                onDuplicate={() => duplicate(row.id)}
              />
            </div>
          </li>
        ))}
      </ul>

      {/* Table: md and up. */}
      <div className="hidden md:block">
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Invoice</TH>
              <TH>Date</TH>
              <TH>Customer</TH>
              <TH className="hidden lg:table-cell">Registration</TH>
              <TH className="text-right">Total</TH>
              <TH className="hidden text-right xl:table-cell">Paid</TH>
              <TH className="text-right">Balance</TH>
              <TH>Status</TH>
              {showCreatedAt ? <TH className="hidden xl:table-cell">Created</TH> : null}
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => (
              <TR key={row.id}>
                <TD className="font-medium tnum whitespace-nowrap">
                  <Link href={`/dashboard/invoices/${row.id}`} className="hover:underline">
                    {row.invoiceNumber === null ? (
                      <span className="text-muted-foreground">Draft</span>
                    ) : (
                      `#${row.invoiceNumber}`
                    )}
                  </Link>
                </TD>
                <TD className="tnum whitespace-nowrap">{formatInvoiceDate(row.invoiceDateISO)}</TD>
                <TD className="max-w-[160px] truncate lg:max-w-[220px]">
                  {row.customerName || <span className="text-muted-foreground">—</span>}
                </TD>
                <TD className="hidden whitespace-nowrap font-medium uppercase lg:table-cell">
                  {row.registrationNumber || (
                    <span className="font-normal text-muted-foreground">—</span>
                  )}
                </TD>
                <TD className="text-right">
                  <Money pence={row.totalAmountPence} />
                </TD>
                <TD className="hidden text-right xl:table-cell">
                  <Money pence={row.amountPaidPence} muted />
                </TD>
                <TD className="text-right font-medium">
                  <Money pence={row.balanceDuePence} />
                </TD>
                <TD>
                  <StatusBadge row={row} />
                </TD>
                {showCreatedAt ? (
                  <TD className="hidden whitespace-nowrap text-xs text-muted-foreground xl:table-cell">
                    {formatDateTime(row.createdAtISO)}
                    <span className="block">{row.createdByName}</span>
                  </TD>
                ) : null}
                <TD>
                  <div className="flex justify-end">
                    <RowActions
                      row={row}
                      busy={busyId === row.id}
                      onDuplicate={() => duplicate(row.id)}
                    />
                  </div>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </>
  );
}
