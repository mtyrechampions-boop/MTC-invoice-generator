'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Search,
  X,
  Eye,
  Download,
  Pencil,
  Trash2,
  Info,
  Archive,
  ArrowUpDown,
} from 'lucide-react';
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
  Badge,
  Button,
  Input,
  Select,
  Label,
  EmptyState,
  Dialog,
  Alert,
} from '@/components/ui';
import { Pagination } from '@/components/invoices/InvoiceFilters';
import { appPath } from '@/lib/base-path';
import { formatGBP } from '@/lib/money';
import { formatDateTime, formatInvoiceDate } from '@/lib/utils';
import type {
  HistoricalInvoiceDto,
  HistoricalInvoiceListResult,
} from '@/features/historical-invoice/types';

function paymentBadge(row: HistoricalInvoiceDto) {
  if (row.totalAmountPence === null) return <Badge tone="neutral">Unparsed</Badge>;
  if ((row.balanceDuePence ?? 0) <= 0 && row.totalAmountPence > 0) {
    return <Badge tone="success">Paid</Badge>;
  }
  if ((row.amountPaidPence ?? 0) > 0) return <Badge tone="warning">Part paid</Badge>;
  return <Badge tone="info">Outstanding</Badge>;
}

const ICON_BTN =
  'rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function HistoricalArchiveTable({
  archive,
  canEditArchive,
  canDeleteArchive,
  onView,
  onEdit,
  onDeleted,
}: {
  archive: HistoricalInvoiceListResult;
  canEditArchive: boolean;
  canDeleteArchive: boolean;
  onView: (row: HistoricalInvoiceDto) => void;
  onEdit: (row: HistoricalInvoiceDto) => void;
  onDeleted: (id: string) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [search, setSearch] = React.useState(params.get('search') ?? '');
  const [deleteTarget, setDeleteTarget] = React.useState<HistoricalInvoiceDto | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  const apply = React.useCallback(
    (changes: Record<string, string>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(changes)) {
        if (v === '' || v === 'all') next.delete(k);
        else next.set(k, v);
      }
      next.delete('page');
      router.push(`${pathname}?${next.toString()}`);
    },
    [params, pathname, router],
  );

  const currentSort = params.get('sort') === 'invoiceDate' ? 'invoiceDate' : 'uploadedAt';
  const currentDir = params.get('dir') === 'asc' ? 'asc' : 'desc';

  function toggleSort(field: 'invoiceDate' | 'uploadedAt') {
    const nextDir = currentSort === field && currentDir === 'desc' ? 'asc' : 'desc';
    apply({ sort: field, dir: nextDir });
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(appPath(`/api/historical-invoices/${deleteTarget.id}`), {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setDeleteError(data.error ?? 'Could not delete historical invoice.');
        return;
      }
      const deletedId = deleteTarget.id;
      setDeleteTarget(null);
      onDeleted(deletedId);
    } catch {
      setDeleteError('Could not reach the server.');
    } finally {
      setDeleting(false);
    }
  }

  const hasFilters = ['search', 'payment', 'from', 'to'].some((k) => params.get(k));

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Historical Invoice Records</CardTitle>
          <CardDescription>
            Original PDFs remain preserved exactly as uploaded. Search by invoice number, customer name, or registration.
          </CardDescription>
        </CardHeader>

        <form
          className="grid gap-3 border-b border-t border-border px-5 py-4 md:grid-cols-2 lg:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            apply({ search });
          }}
        >
          <div className="lg:col-span-2">
            <Label htmlFor="hist-search">Search</Label>
            <div className="flex gap-2">
              <Input
                id="hist-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Invoice number, customer or registration"
              />
              <Button type="submit" variant="outline" size="icon" aria-label="Search archive">
                <Search className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div>
            <Label htmlFor="hist-payment">Payment</Label>
            <Select
              id="hist-payment"
              value={params.get('payment') ?? 'all'}
              onChange={(e) => apply({ payment: e.target.value })}
            >
              <option value="all">Any payment state</option>
              <option value="paid">Paid in full</option>
              <option value="partially-paid">Partly paid</option>
              <option value="outstanding">Outstanding</option>
            </Select>
          </div>

          <div>
            <Label htmlFor="hist-from">From date</Label>
            <Input
              id="hist-from"
              type="date"
              value={params.get('from') ?? ''}
              onChange={(e) => apply({ from: e.target.value })}
            />
          </div>

          <div>
            <Label htmlFor="hist-to">To date</Label>
            <div className="flex gap-2">
              <Input
                id="hist-to"
                type="date"
                value={params.get('to') ?? ''}
                onChange={(e) => apply({ to: e.target.value })}
              />
              {hasFilters ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  title="Clear filters"
                  aria-label="Clear filters"
                  onClick={() => {
                    setSearch('');
                    router.push(pathname);
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
          </div>
        </form>

        {archive.rows.length === 0 ? (
          <EmptyState
            icon={Archive}
            title={hasFilters ? 'No historical invoices match these filters' : 'No historical invoices imported yet'}
            description={
              hasFilters
                ? 'Try clearing your search or adjusting the date range.'
                : 'Upload previously issued MTC PDFs above to review and archive them here.'
            }
          />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="divide-y divide-border md:hidden">
              {archive.rows.map((row) => (
                <div key={row.id} className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold">{row.invoiceNumber ?? 'No number'}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.invoiceDate ? formatInvoiceDate(row.invoiceDate) : 'No date'} •{' '}
                        {row.vehicleRegistration || 'No reg'}
                      </p>
                    </div>
                    {paymentBadge(row)}
                  </div>
                  <p className="text-sm font-medium">{row.customerName || row.originalFilename}</p>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Total: {row.totalAmountPence !== null ? formatGBP(row.totalAmountPence) : '—'}</span>
                    <span>Due: {row.balanceDuePence !== null ? formatGBP(row.balanceDuePence) : '—'}</span>
                  </div>
                  <div className="flex items-center justify-end gap-1 pt-1">
                    <a
                      href={appPath(`/api/historical-invoices/${row.id}/download?inline=1`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={ICON_BTN}
                      title="Preview Original PDF"
                    >
                      <Eye className="h-4 w-4" />
                    </a>
                    <a
                      href={appPath(`/api/historical-invoices/${row.id}/download`)}
                      className={ICON_BTN}
                      title="Download Original PDF"
                    >
                      <Download className="h-4 w-4" />
                    </a>
                    <button type="button" onClick={() => onView(row)} className={ICON_BTN} title="Metadata details">
                      <Info className="h-4 w-4" />
                    </button>
                    {canEditArchive ? (
                      <button type="button" onClick={() => onEdit(row)} className={ICON_BTN} title="Edit metadata">
                        <Pencil className="h-4 w-4" />
                      </button>
                    ) : null}
                    {canDeleteArchive ? (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(row)}
                        className={`${ICON_BTN} hover:bg-destructive/10 hover:text-destructive`}
                        title="Delete record"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block">
              <Table>
                <THead>
                  <TR>
                    <TH>Invoice number</TH>
                    <TH>
                      <button
                        type="button"
                        onClick={() => toggleSort('invoiceDate')}
                        className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-foreground"
                      >
                        Invoice date
                        <ArrowUpDown className="h-3.5 w-3.5" />
                      </button>
                    </TH>
                    <TH>Customer</TH>
                    <TH>Registration</TH>
                    <TH className="text-right">Total</TH>
                    <TH className="text-right">Paid</TH>
                    <TH className="text-right">Balance due</TH>
                    <TH>
                      <button
                        type="button"
                        onClick={() => toggleSort('uploadedAt')}
                        className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-foreground"
                      >
                        Upload date
                        <ArrowUpDown className="h-3.5 w-3.5" />
                      </button>
                    </TH>
                    <TH>Status</TH>
                    <TH className="text-right">Actions</TH>
                  </TR>
                </THead>
                <TBody>
                  {archive.rows.map((row) => (
                    <TR key={row.id}>
                      <TD>
                        <p className="font-semibold">{row.invoiceNumber ?? '—'}</p>
                        <p className="max-w-[140px] truncate text-[11px] text-muted-foreground" title={row.originalFilename}>
                          {row.originalFilename}
                        </p>
                      </TD>
                      <TD>{row.invoiceDate ? formatInvoiceDate(row.invoiceDate) : '—'}</TD>
                      <TD>
                        <p className="max-w-[180px] truncate font-medium" title={row.customerName}>
                          {row.customerName || '—'}
                        </p>
                        {row.description ? (
                          <p className="max-w-[180px] truncate text-[11px] text-muted-foreground" title={row.description}>
                            {row.description}
                          </p>
                        ) : null}
                      </TD>
                      <TD>
                        <p className="font-medium">{row.vehicleRegistration || '—'}</p>
                        {row.vehicleModel ? (
                          <p className="max-w-[140px] truncate text-[11px] text-muted-foreground" title={row.vehicleModel}>
                            {row.vehicleModel}
                          </p>
                        ) : null}
                      </TD>
                      <TD className="text-right tnum font-medium">
                        {row.totalAmountPence !== null ? formatGBP(row.totalAmountPence) : '—'}
                      </TD>
                      <TD className="text-right tnum text-muted-foreground">
                        {row.amountPaidPence !== null ? formatGBP(row.amountPaidPence) : '—'}
                      </TD>
                      <TD className="text-right tnum font-medium">
                        {row.balanceDuePence !== null ? formatGBP(row.balanceDuePence) : '—'}
                      </TD>
                      <TD className="text-xs text-muted-foreground">
                        {formatDateTime(row.uploadedAt)}
                      </TD>
                      <TD>{paymentBadge(row)}</TD>
                      <TD className="text-right">
                        <div className="flex items-center justify-end gap-1">
                          <a
                            href={appPath(`/api/historical-invoices/${row.id}/download?inline=1`)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={ICON_BTN}
                            title="Preview Original PDF"
                            aria-label={`Preview ${row.invoiceNumber ?? row.originalFilename}`}
                          >
                            <Eye className="h-4 w-4" />
                          </a>
                          <a
                            href={appPath(`/api/historical-invoices/${row.id}/download`)}
                            className={ICON_BTN}
                            title="Download Original PDF"
                            aria-label={`Download ${row.invoiceNumber ?? row.originalFilename}`}
                          >
                            <Download className="h-4 w-4" />
                          </a>
                          <button
                            type="button"
                            onClick={() => onView(row)}
                            className={ICON_BTN}
                            title="View metadata"
                            aria-label={`View metadata for ${row.invoiceNumber ?? row.originalFilename}`}
                          >
                            <Info className="h-4 w-4" />
                          </button>
                          {canEditArchive ? (
                            <button
                              type="button"
                              onClick={() => onEdit(row)}
                              className={ICON_BTN}
                              title="Edit metadata"
                              aria-label={`Edit metadata for ${row.invoiceNumber ?? row.originalFilename}`}
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          ) : null}
                          {canDeleteArchive ? (
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(row);
                              }}
                              className={`${ICON_BTN} hover:bg-destructive/10 hover:text-destructive`}
                              title="Delete historical invoice"
                              aria-label={`Delete ${row.invoiceNumber ?? row.originalFilename}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : null}
                        </div>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>

            {archive.rows.length > 0 ? (
              <Pagination
                page={archive.page}
                pageCount={archive.pageCount}
                total={archive.total}
                pageSize={archive.pageSize}
              />
            ) : null}
          </>
        )}
      </Card>

      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete historical invoice record?"
        description={
          deleteTarget
            ? `This permanently deletes "${deleteTarget.originalFilename}" (${deleteTarget.invoiceNumber ?? 'No number'}) and its stored PDF from historical storage. Generated invoices are never affected.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete} loading={deleting}>
              Delete record
            </Button>
          </>
        }
      >
        {deleteError ? <Alert tone="danger">{deleteError}</Alert> : null}
      </Dialog>
    </>
  );
}
