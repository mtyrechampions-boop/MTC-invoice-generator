'use client';

import * as React from 'react';
import { Eye, Pencil, Trash2, CheckCheck, AlertTriangle } from 'lucide-react';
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
  Alert,
} from '@/components/ui';
import { appPath } from '@/lib/base-path';
import { formatGBP } from '@/lib/money';
import { formatBytes, formatInvoiceDate } from '@/lib/utils';
import type {
  BatchImportSummary,
  HistoricalInvoiceDto,
} from '@/features/historical-invoice/types';

function reviewBadge(row: HistoricalInvoiceDto) {
  if (row.reviewStatus === 'duplicate') return <Badge tone="warning">Duplicate</Badge>;
  if (row.reviewStatus === 'review-required') return <Badge tone="danger">Review required</Badge>;
  return <Badge tone="success">Ready</Badge>;
}

export function HistoricalReviewTable({
  rows,
  lastBatchStats,
  onEdit,
  onDiscard,
  onImportConfirmed,
}: {
  rows: HistoricalInvoiceDto[];
  lastBatchStats: {
    totalSelected: number;
    uploadedCount: number;
    duplicateCount: number;
    failedCount: number;
  } | null;
  onEdit: (row: HistoricalInvoiceDto) => void;
  onDiscard: (row: HistoricalInvoiceDto) => Promise<void>;
  onImportConfirmed: (summary: BatchImportSummary) => void;
}) {
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(() => new Set());
  const [confirmDuplicateIds, setConfirmDuplicateIds] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [importing, setImporting] = React.useState(false);
  const [discardingId, setDiscardingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [importSummary, setImportSummary] = React.useState<BatchImportSummary | null>(null);

  React.useEffect(() => {
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const r of rows) {
        if (prev.has(r.id) || r.reviewStatus === 'ready') {
          next.add(r.id);
        }
      }
      return next;
    });
  }, [rows]);

  function toggleRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllReady() {
    const readyIds = rows.filter((r) => r.reviewStatus === 'ready').map((r) => r.id);
    const allSelected = readyIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of readyIds) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  async function confirmImport() {
    const ids = rows.filter((r) => selectedIds.has(r.id)).map((r) => r.id);
    if (ids.length === 0) return;

    setImporting(true);
    setError(null);
    try {
      const res = await fetch(appPath('/api/historical-invoices/import'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids,
          confirmDuplicates: Array.from(confirmDuplicateIds).filter((id) => selectedIds.has(id)),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as BatchImportSummary & { error?: string };
      if (!res.ok) {
        setError(data.error ?? 'Could not complete import.');
        return;
      }
      const enriched: BatchImportSummary = {
        ...data,
        totalSelected: lastBatchStats?.totalSelected ?? data.totalSelected,
        duplicatesDetected:
          data.duplicatesDetected + (lastBatchStats?.duplicateCount ?? 0),
        failedUploads: lastBatchStats?.failedCount ?? data.failedUploads,
      };
      setImportSummary(enriched);
      onImportConfirmed(enriched);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setImporting(false);
    }
  }

  async function handleDiscard(row: HistoricalInvoiceDto) {
    setDiscardingId(row.id);
    setError(null);
    try {
      await onDiscard(row);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not discard staged record.');
    } finally {
      setDiscardingId(null);
    }
  }

  if (rows.length === 0 && !importSummary) return null;

  const selectedCount = rows.filter((r) => selectedIds.has(r.id)).length;
  const readyCount = rows.filter((r) => r.reviewStatus === 'ready').length;

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Review Before Import</CardTitle>
          <CardDescription>
            Verify extracted invoice metadata, resolve missing fields or duplicate warnings, and preview original PDFs before confirming import into the permanent archive.
          </CardDescription>
        </div>
        {rows.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {readyCount > 0 ? (
              <Button variant="outline" size="sm" onClick={toggleAllReady}>
                Toggle ready ({readyCount})
              </Button>
            ) : null}
            <Button
              size="sm"
              loading={importing}
              disabled={selectedCount === 0}
              onClick={confirmImport}
            >
              <CheckCheck className="h-4 w-4" />
              Confirm &amp; Import Selected ({selectedCount})
            </Button>
          </div>
        ) : null}
      </CardHeader>

      {error ? (
        <div className="px-5 pb-4">
          <Alert tone="danger">{error}</Alert>
        </div>
      ) : null}

      {importSummary ? (
        <div className="px-5 pb-4">
          <Alert
            tone={importSummary.skipped.length > 0 || importSummary.failedUploads > 0 ? 'warning' : 'success'}
            title="Import Batch Summary"
          >
            <div className="mt-1 grid gap-2 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div>Selected: <strong>{importSummary.totalSelected}</strong></div>
              <div>Extracted: <strong>{importSummary.successfullyExtracted}</strong></div>
              <div>Imported: <strong>{importSummary.successfullyImported}</strong></div>
              <div>Duplicates: <strong>{importSummary.duplicatesDetected}</strong></div>
              <div>Failed uploads: <strong>{importSummary.failedUploads}</strong></div>
              <div>Awaiting review: <strong>{importSummary.awaitingManualReview}</strong></div>
            </div>
            {importSummary.skipped.length > 0 ? (
              <ul className="mt-2 list-disc pl-4 text-xs">
                {importSummary.skipped.map((s) => (
                  <li key={`${s.id}-${s.filename}`}>
                    <strong>{s.filename}</strong>: {s.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </Alert>
        </div>
      ) : null}

      {rows.length > 0 ? (
        <Table>
          <THead>
            <TR>
              <TH className="w-10">Import</TH>
              <TH>PDF filename</TH>
              <TH>Invoice number</TH>
              <TH>Invoice date</TH>
              <TH>Customer</TH>
              <TH>Registration</TH>
              <TH className="text-right">Total</TH>
              <TH>Status</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => {
              const isDup = row.reviewStatus === 'duplicate';
              const isMissing = (field: string) => row.missingFields.includes(field);
              return (
                <TR key={row.id}>
                  <TD>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(row.id)}
                      onChange={() => toggleRow(row.id)}
                      aria-label={`Select ${row.originalFilename} for import`}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                  </TD>
                  <TD>
                    <p className="max-w-[190px] truncate font-medium" title={row.originalFilename}>
                      {row.originalFilename}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{formatBytes(row.fileSize)}</p>
                  </TD>
                  <TD>
                    <span className={isMissing('invoiceNumber') ? 'font-medium text-destructive' : 'font-medium'}>
                      {row.invoiceNumber ?? 'Missing'}
                    </span>
                    {isDup && row.duplicateConflict.reason ? (
                      <div className="mt-1 space-y-1">
                        <p className="flex items-start gap-1 text-[11px] text-status-part-ink">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>{row.duplicateConflict.reason}</span>
                        </p>
                        <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={confirmDuplicateIds.has(row.id)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setConfirmDuplicateIds((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(row.id);
                                else next.delete(row.id);
                                return next;
                              });
                              if (checked && !selectedIds.has(row.id)) toggleRow(row.id);
                            }}
                            className="h-3.5 w-3.5 rounded border-input accent-primary"
                          />
                          Confirm archive anyway
                        </label>
                      </div>
                    ) : null}
                  </TD>
                  <TD>
                    <span className={isMissing('invoiceDate') ? 'text-destructive' : ''}>
                      {row.invoiceDate ? formatInvoiceDate(row.invoiceDate) : 'Missing'}
                    </span>
                  </TD>
                  <TD>
                    <p className={isMissing('customerName') ? 'text-destructive' : 'font-medium'}>
                      {row.customerName || 'Missing'}
                    </p>
                    {row.vehicleModel ? (
                      <p className="text-[11px] text-muted-foreground">{row.vehicleModel}</p>
                    ) : null}
                  </TD>
                  <TD>
                    <span className={isMissing('vehicleRegistration') ? 'text-destructive' : 'font-medium'}>
                      {row.vehicleRegistration || 'Missing'}
                    </span>
                  </TD>
                  <TD className="text-right tnum">
                    <span className={isMissing('totalAmount') ? 'text-destructive' : 'font-medium'}>
                      {row.totalAmountPence !== null ? formatGBP(row.totalAmountPence) : 'Missing'}
                    </span>
                    {row.suspiciousReasons.length > 0 ? (
                      <p className="text-[11px] text-status-part-ink" title={row.suspiciousReasons.join(' ')}>
                        Needs check
                      </p>
                    ) : null}
                  </TD>
                  <TD>{reviewBadge(row)}</TD>
                  <TD className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <a
                        href={appPath(`/api/historical-invoices/${row.id}/download?inline=1`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title="Preview Original PDF"
                        aria-label={`Preview ${row.originalFilename}`}
                      >
                        <Eye className="h-4 w-4" />
                      </a>
                      <button
                        type="button"
                        onClick={() => onEdit(row)}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title="Edit extracted metadata"
                        aria-label={`Edit ${row.originalFilename}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={discardingId === row.id}
                        onClick={() => handleDiscard(row)}
                        className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                        title="Discard uploaded PDF"
                        aria-label={`Discard ${row.originalFilename}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      ) : null}
    </Card>
  );
}
