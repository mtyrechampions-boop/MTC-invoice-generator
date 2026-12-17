'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, Copy, Eye, Pencil, FilePenLine, Trash2, Loader2 } from 'lucide-react';
import {
  Badge, Table, THead, TBody, TR, TH, TD, EmptyState, Dialog, Button, Alert,
  Textarea, Label, FieldError,
} from '@/components/ui';
import { formatGBP } from '@/lib/money';
import { formatInvoiceDate, formatDateTime } from '@/lib/utils';
import { SortableHeader } from './SortableHeader';
import { EmailStatusBadge, emailStatusFor } from './EmailStatusBadge';
import type { InvoiceListRow } from '@/features/invoice/types';
import { appPath } from '@/lib/base-path';

export function StatusBadge({ row }: { row: InvoiceListRow }) {
  if (row.source === 'historical') {
    if (row.paymentStatus === 'unknown') return <Badge tone="neutral">Unknown</Badge>;
    if (row.paymentStatus === 'paid') return <Badge tone="success">Paid</Badge>;
    if (row.paymentStatus === 'partially-paid') return <Badge tone="warning">Part paid</Badge>;
    return <Badge tone="info">Outstanding</Badge>;
  }
  if (row.status === 'void') return <Badge tone="danger">Void</Badge>;
  if (row.status === 'draft') return <Badge tone="neutral">Draft</Badge>;
  if (row.balanceDuePence <= 0 && row.totalAmountPence > 0) {
    return <Badge tone="success">Paid</Badge>;
  }
  if (row.amountPaidPence > 0) return <Badge tone="warning">Part paid</Badge>;
  return <Badge tone="info">Outstanding</Badge>;
}

function SourceTag({ row }: { row: InvoiceListRow }) {
  if (row.source === 'historical') {
    return (
      <span className="inline-flex items-center gap-1">
        <Badge tone="neutral" className="text-[10px] px-1.5 py-0">
          Historical
        </Badge>
        {row.conflictReason ? (
          <Badge tone="warning" className="text-[10px] px-1.5 py-0" title={row.conflictReason}>
            Conflict
          </Badge>
        ) : null}
      </span>
    );
  }
  return (
    <Badge tone="info" className="text-[10px] px-1.5 py-0">
      Generated
    </Badge>
  );
}

function monthGroupKey(row: InvoiceListRow): string {
  if (row.hasValidInvoiceDate === false) return 'undated';
  const d = new Date(row.invoiceDateISO);
  if (Number.isNaN(d.getTime())) return 'undated';
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthGroupLabel(key: string): string {
  if (key === 'undated') return 'Undated / Needs Review';
  const [y, m] = key.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2000, (m || 1) - 1, 1));
  return dt.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function Money({
  pence,
  muted,
  unknown,
}: {
  pence: number;
  muted?: boolean;
  unknown?: boolean;
}) {
  if (unknown) return <span className="text-muted-foreground">—</span>;
  return (
    <span className={`tnum ${muted ? 'text-muted-foreground' : ''}`}>{formatGBP(pence)}</span>
  );
}

const ICON_BUTTON =
  'rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * View / edit / download / duplicate / delete, shared by the table and the card
 * list so the two cannot drift apart.
 *
 * Nothing here is a placeholder: the download link is the real endpoint and is
 * replaced by a disabled marker with a reason when the invoice has no PDF yet,
 * Edit and Delete both appear only when the server has already said this viewer
 * may do that to this row. Edit is withheld from a finalised invoice, which is
 * immutable and whose editor route would redirect straight back, and from
 * another employee's draft, which the editor refuses to save.
 */
function RowActions({
  row,
  busy,
  onDuplicate,
  onCorrect,
  onDelete,
}: {
  row: InvoiceListRow;
  busy: boolean;
  onDuplicate: () => void;
  onCorrect: () => void;
  onDelete: () => void;
}) {
  if (row.source === 'historical') {
    return (
      <div className="flex items-center gap-1">
        <a
          href={appPath(`/api/historical-invoices/${row.id}/download?inline=1`)}
          target="_blank"
          rel="noopener noreferrer"
          className={ICON_BUTTON}
          title="View original PDF"
          aria-label={`View PDF for ${row.invoiceNumberLabel ?? 'historical invoice'}`}
        >
          <Eye className="h-4 w-4" />
        </a>
        <a
          href={appPath(`/api/historical-invoices/${row.id}/download`)}
          className={ICON_BUTTON}
          title="Download original PDF"
          aria-label={`Download PDF for ${row.invoiceNumberLabel ?? 'historical invoice'}`}
        >
          <Download className="h-4 w-4" />
        </a>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <Link
        href={`/dashboard/invoices/${row.id}`}
        className={ICON_BUTTON}
        title="View invoice"
        aria-label={`View invoice ${row.invoiceNumberLabel ?? 'draft'}`}
      >
        <Eye className="h-4 w-4" />
      </Link>
      {row.canEdit ? (
        <Link
          href={`/dashboard/invoices/${row.id}/edit?returnTo=history`}
          className={ICON_BUTTON}
          title="Edit draft"
          aria-label="Edit draft"
        >
          <Pencil className="h-4 w-4" />
        </Link>
      ) : null}
      {row.canCorrect ? (
        <button
          type="button"
          onClick={onCorrect}
          disabled={busy}
          className={`${ICON_BUTTON} disabled:opacity-50`}
          title="Correct / Reissue invoice"
          aria-label={`Correct / Reissue invoice ${row.invoiceNumberLabel ?? ''}`}
        >
          <FilePenLine className="h-4 w-4" />
        </button>
      ) : null}
      {row.hasPdf ? (
        <a
          href={appPath(`/api/invoices/${row.id}/download`)}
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
      {row.canDelete ? (
        <button
          type="button"
          onClick={onDelete}
          disabled={busy}
          className={`${ICON_BUTTON} hover:bg-destructive/10 hover:text-destructive disabled:opacity-50`}
          title={row.status === 'draft' ? 'Delete draft' : 'Delete invoice'}
          aria-label={
            row.status === 'draft'
              ? 'Delete draft'
              : `Delete invoice ${row.invoiceNumberLabel ?? ''}`
          }
        >
          <Trash2 className="h-4 w-4" />
        </button>
      ) : null}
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
  showUpdatedAt = false,
  sortable = false,
  showEmail = false,
  showSource = false,
  groupByMonth = false,
  emptyTitle = 'No invoices yet',
  emptyDescription,
  emptyAction,
}: {
  rows: InvoiceListRow[];
  showCreatedAt?: boolean;
  /** Drafts are works in progress, so when they last changed is the useful date. */
  showUpdatedAt?: boolean;
  /**
   * Clickable column headings. Off by default: the dashboard's "recent
   * invoices" is a fixed top-eight list, and letting someone sort it would
   * imply they were sorting the whole history when they were not.
   */
  sortable?: boolean;
  /**
   * Show the e-mail status column.
   *
   * Off by default and on for the history, because the dashboard's recent
   * list is already at the width it can afford and the question "was this
   * one e-mailed?" is one you ask while looking through the history, not
   * while glancing at the last eight invoices.
   */
  showEmail?: boolean;
  showSource?: boolean;
  groupByMonth?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: React.ReactNode;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<InvoiceListRow | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [pendingCorrect, setPendingCorrect] = React.useState<InvoiceListRow | null>(null);
  const [correctReason, setCorrectReason] = React.useState('');
  const [correctReasonError, setCorrectReasonError] = React.useState<string | null>(null);
  const [correctError, setCorrectError] = React.useState<string | null>(null);
  const [correcting, setCorrecting] = React.useState(false);
  const actionLockRef = React.useRef(false);

  /**
   * Delete the row the dialog is open for.
   *
   * One endpoint handles both kinds: the server decides from the invoice's own
   * status whether this is removing a draft outright or soft-deleting an issued
   * invoice, and re-checks the permission. The dialog's wording differs because
   * the consequence differs, but the client never makes that decision.
   */
  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(appPath(`/api/invoices/${pendingDelete.id}`), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setDeleteError(data.error ?? 'The invoice could not be deleted.');
        return;
      }
      setPendingDelete(null);
      router.refresh();
    } catch {
      setDeleteError('Could not reach the server.');
    } finally {
      setDeleting(false);
    }
  }

  async function confirmCorrectReissue() {
    if (!pendingCorrect || actionLockRef.current) return;
    const trimmedReason = correctReason.trim();
    if (!trimmedReason) {
      setCorrectReasonError('A reason is required — it is recorded against the voided invoice.');
      return;
    }
    setCorrectReasonError(null);
    setCorrectError(null);
    actionLockRef.current = true;
    setCorrecting(true);
    try {
      const voidRes = await fetch(appPath(`/api/invoices/${pendingCorrect.id}/void`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: trimmedReason }),
      });
      const voidData = (await voidRes.json().catch(() => ({}))) as { error?: string };
      if (!voidRes.ok) {
        setCorrectError(voidData.error ?? 'Could not void the original invoice.');
        return;
      }

      const dupRes = await fetch(appPath(`/api/invoices/${pendingCorrect.id}/duplicate`), {
        method: 'POST',
      });
      const dupData = (await dupRes.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!dupRes.ok || !dupData.id) {
        router.refresh();
        setCorrectError(
          dupData.error ??
            'The original invoice was voided, but a replacement draft could not be created. Use Duplicate to copy it.',
        );
        return;
      }

      setPendingCorrect(null);
      setCorrectReason('');
      router.push(`/dashboard/invoices/${dupData.id}/edit?returnTo=history`);
    } catch {
      setCorrectError('Could not reach the server.');
    } finally {
      setCorrecting(false);
      actionLockRef.current = false;
    }
  }

  async function duplicate(id: string) {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyId(id);
    try {
      const res = await fetch(appPath(`/api/invoices/${id}/duplicate`), { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.id) router.push(`/dashboard/invoices/${data.id}/edit?returnTo=history`);
      else window.alert(data.error ?? 'Could not duplicate the invoice.');
    } finally {
      setBusyId(null);
      actionLockRef.current = false;
    }
  }

  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }

  const totalTableCols =
    9 + (showUpdatedAt ? 1 : 0) + (showCreatedAt ? 1 : 0) + (showEmail ? 1 : 0);

  const rowHref = (row: InvoiceListRow) =>
    row.source === 'historical'
      ? `/dashboard/historical-invoices${row.invoiceNumberLabel ? `?search=${encodeURIComponent(row.invoiceNumberLabel)}` : ''}`
      : `/dashboard/invoices/${row.id}`;

  return (
    <>
      {/* Cards: below md. */}
      <ul className="divide-y divide-border md:hidden">
        {rows.map((row, idx) => {
          const mKey = monthGroupKey(row);
          const showGroupHeader =
            groupByMonth && (idx === 0 || monthGroupKey(rows[idx - 1]!) !== mKey);
          return (
            <React.Fragment key={`${row.source ?? 'generated'}-${row.id}`}>
              {showGroupHeader ? (
                <li className="bg-surface-2 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:px-5">
                  {monthGroupLabel(mKey)}
                </li>
              ) : null}
              <li className="px-3 py-3.5 sm:px-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Link href={rowHref(row)} className="font-semibold tnum hover:underline">
                        {row.invoiceNumberLabel === null ? (
                          <span className="text-muted-foreground">Draft</span>
                        ) : (
                          row.invoiceNumberLabel
                        )}
                      </Link>
                      {showSource ? <SourceTag row={row} /> : null}
                    </div>
                    <p className="mt-0.5 truncate text-sm">
                      {row.customerName || <span className="text-muted-foreground">No customer</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground tnum">
                      {row.hasValidInvoiceDate === false
                        ? 'Undated'
                        : formatInvoiceDate(row.invoiceDateISO)}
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
                      <Money
                        pence={row.amountPaidPence}
                        muted
                        unknown={row.paymentStatus === 'unknown'}
                      />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Balance</dt>
                    <dd className="mt-0.5 font-medium">
                      <Money
                        pence={row.balanceDuePence}
                        unknown={row.paymentStatus === 'unknown'}
                      />
                    </dd>
                  </div>
                </dl>

                {showEmail && row.source !== 'historical' && (row.customerEmail || row.emailStatus) ? (
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    Email:{' '}
                    <EmailStatusBadge status={emailStatusFor(row.customerEmail, row.emailStatus)} />
                  </p>
                ) : null}

                {showCreatedAt ? (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    {row.source === 'historical' ? 'Uploaded' : 'Created'}{' '}
                    {formatDateTime(row.createdAtISO)} by {row.createdByName}
                    {showUpdatedAt && row.updatedAtISO !== row.createdAtISO ? (
                      <span className="block">Last edited {formatDateTime(row.updatedAtISO)}</span>
                    ) : null}
                  </p>
                ) : null}

                <div className="mt-2 flex items-center justify-end gap-2">
                  <RowActions
                    row={row}
                    busy={busyId === row.id}
                    onDuplicate={() => duplicate(row.id)}
                    onCorrect={() => {
                      setCorrectError(null);
                      setCorrectReasonError(null);
                      setCorrectReason('');
                      setPendingCorrect(row);
                    }}
                    onDelete={() => {
                      setDeleteError(null);
                      setPendingDelete(row);
                    }}
                  />
                </div>
              </li>
            </React.Fragment>
          );
        })}
      </ul>

      {/* Table: md and up. */}
      <div className="hidden md:block">
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              {sortable ? (
                <>
                  <SortableHeader column="number">Invoice</SortableHeader>
                  <SortableHeader column="date">Date</SortableHeader>
                  <SortableHeader column="customer" defaultDir="asc">
                    Customer
                  </SortableHeader>
                  <TH className="hidden lg:table-cell">Registration</TH>
                  <SortableHeader column="total" className="text-right">
                    Total
                  </SortableHeader>
                  <TH className="hidden text-right xl:table-cell">Paid</TH>
                  <SortableHeader column="balance" className="text-right">
                    Balance
                  </SortableHeader>
                  <SortableHeader column="status" defaultDir="asc">
                    Status
                  </SortableHeader>
                </>
              ) : (
                <>
                  <TH>Invoice</TH>
                  <TH>Date</TH>
                  <TH>Customer</TH>
                  <TH className="hidden lg:table-cell">Registration</TH>
                  <TH className="text-right">Total</TH>
                  <TH className="hidden text-right xl:table-cell">Paid</TH>
                  <TH className="text-right">Balance</TH>
                  <TH>Status</TH>
                </>
              )}
              {showUpdatedAt ? (
                sortable ? (
                  <SortableHeader column="updated" className="hidden lg:table-cell">
                    Last edited
                  </SortableHeader>
                ) : (
                  <TH className="hidden lg:table-cell">Last edited</TH>
                )
              ) : null}
              {showCreatedAt ? <TH className="hidden xl:table-cell">Created</TH> : null}
              {showEmail ? <TH className="hidden lg:table-cell">Email</TH> : null}
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row, idx) => {
              const mKey = monthGroupKey(row);
              const showGroupHeader =
                groupByMonth && (idx === 0 || monthGroupKey(rows[idx - 1]!) !== mKey);
              return (
                <React.Fragment key={`${row.source ?? 'generated'}-${row.id}`}>
                  {showGroupHeader ? (
                    <TR className="bg-surface-2 hover:bg-surface-2">
                      <TD
                        colSpan={totalTableCols}
                        className="py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                      >
                        {monthGroupLabel(mKey)}
                      </TD>
                    </TR>
                  ) : null}
                  <TR>
                    <TD className="font-medium tnum whitespace-nowrap">
                      <div className="flex flex-col items-start gap-0.5">
                        <Link href={rowHref(row)} className="hover:underline">
                          {row.invoiceNumberLabel === null ? (
                            <span className="text-muted-foreground">Draft</span>
                          ) : (
                            row.invoiceNumberLabel
                          )}
                        </Link>
                        {showSource ? <SourceTag row={row} /> : null}
                      </div>
                    </TD>
                    <TD className="tnum whitespace-nowrap">
                      {row.hasValidInvoiceDate === false
                        ? 'Undated'
                        : formatInvoiceDate(row.invoiceDateISO)}
                    </TD>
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
                      <Money
                        pence={row.amountPaidPence}
                        muted
                        unknown={row.paymentStatus === 'unknown'}
                      />
                    </TD>
                    <TD className="text-right font-medium">
                      <Money
                        pence={row.balanceDuePence}
                        unknown={row.paymentStatus === 'unknown'}
                      />
                    </TD>
                    <TD>
                      <StatusBadge row={row} />
                    </TD>
                    {showUpdatedAt ? (
                      <TD className="hidden whitespace-nowrap text-xs text-muted-foreground tnum lg:table-cell">
                        {formatDateTime(row.updatedAtISO)}
                      </TD>
                    ) : null}
                    {showCreatedAt ? (
                      <TD className="hidden whitespace-nowrap text-xs text-muted-foreground xl:table-cell">
                        {formatDateTime(row.createdAtISO)}
                        <span className="block">{row.createdByName}</span>
                      </TD>
                    ) : null}
                    {showEmail ? (
                      <TD className="hidden whitespace-nowrap lg:table-cell">
                        {row.source === 'historical' ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <EmailStatusBadge status={emailStatusFor(row.customerEmail, row.emailStatus)} />
                        )}
                      </TD>
                    ) : null}
                    <TD>
                      <div className="flex justify-end">
                        <RowActions
                          row={row}
                          busy={busyId === row.id}
                          onDuplicate={() => duplicate(row.id)}
                          onCorrect={() => {
                            setCorrectError(null);
                            setCorrectReasonError(null);
                            setCorrectReason('');
                            setPendingCorrect(row);
                          }}
                          onDelete={() => {
                            setDeleteError(null);
                            setPendingDelete(row);
                          }}
                        />
                      </div>
                    </TD>
                  </TR>
                </React.Fragment>
              );
            })}
          </TBody>
        </Table>
      </div>

      <Dialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={pendingDelete?.status === 'draft' ? 'Delete draft?' : 'Delete invoice?'}
        description={
          pendingDelete?.status === 'draft'
            ? 'Drafts have no invoice number and are not part of the invoice record, so this cannot be undone.'
            : `Are you sure you want to delete invoice ${pendingDelete?.invoiceNumberLabel ?? ''}? It will be removed from the invoice history and the dashboard figures.`
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingDelete(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete} loading={deleting}>
              {pendingDelete?.status === 'draft' ? 'Delete draft' : 'Delete invoice'}
            </Button>
          </>
        }
      >
        {deleteError ? (
          <Alert tone="danger" className="mb-3">
            {deleteError}
          </Alert>
        ) : null}
        {pendingDelete && pendingDelete.status !== 'draft' ? (
          <Alert tone="info">
            The record and its audit trail are kept, and a superadmin can restore it. Invoice
            number {pendingDelete.invoiceNumberLabel} is never reused.
          </Alert>
        ) : null}
      </Dialog>

      <Dialog
        open={pendingCorrect !== null}
        onClose={() => {
          if (!correcting) setPendingCorrect(null);
        }}
        title={`Correct / Reissue invoice ${pendingCorrect?.invoiceNumberLabel ?? ''}?`}
        description="Finalised invoices cannot be edited in place. Continuing will void the issued invoice (preserving its record, number and original PDF) and open a new replacement draft so you can make changes and issue the next invoice number."
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setPendingCorrect(null)}
              disabled={correcting}
            >
              Cancel
            </Button>
            <Button onClick={confirmCorrectReissue} loading={correcting}>
              Void & Edit Replacement
            </Button>
          </>
        }
      >
        {correctError ? (
          <Alert tone="danger" className="mb-3">
            {correctError}
          </Alert>
        ) : null}
        <Label htmlFor="correctReissueReason">Reason for correction</Label>
        <Textarea
          id="correctReissueReason"
          rows={3}
          value={correctReason}
          onChange={(e) => setCorrectReason(e.target.value)}
          placeholder="For example: updated vehicle registration or line item pricing."
          aria-invalid={Boolean(correctReasonError)}
        />
        <FieldError>{correctReasonError}</FieldError>
      </Dialog>
    </>
  );
}
