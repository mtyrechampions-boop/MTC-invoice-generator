'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Archive,
  FileCheck2,
  Clock,
  PoundSterling,
  UploadCloud,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { FinancialStatCard } from '@/components/dashboard/FinancialStatCard';
import { formatGBP } from '@/lib/money';
import { appPath } from '@/lib/base-path';
import { notifyDashboardAndHistoryChanged } from '@/lib/dashboard-sync';
import type {
  HistoricalInvoiceDto,
  HistoricalInvoiceListResult,
  HistoricalOverviewStats,
} from '@/features/historical-invoice/types';
import { HistoricalUploadSection } from './HistoricalUploadSection';
import { HistoricalReviewTable } from './HistoricalReviewTable';
import { HistoricalArchiveTable } from './HistoricalArchiveTable';
import { HistoricalMetadataDialog } from './HistoricalMetadataDialog';

export function HistoricalInvoicesClient({
  initialOverview,
  initialPending,
  initialArchive,
  maxUploadBytes,
  canUpload,
  canEditArchive,
  canDeleteArchive,
}: {
  initialOverview: HistoricalOverviewStats;
  initialPending: HistoricalInvoiceDto[];
  initialArchive: HistoricalInvoiceListResult;
  maxUploadBytes: number;
  canUpload: boolean;
  canEditArchive: boolean;
  canDeleteArchive: boolean;
}) {
  const router = useRouter();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [overview, setOverview] = React.useState(initialOverview);
  const [pending, setPending] = React.useState(initialPending);
  const [archive, setArchive] = React.useState(initialArchive);
  const [lastBatchStats, setLastBatchStats] = React.useState<{
    totalSelected: number;
    uploadedCount: number;
    duplicateCount: number;
    failedCount: number;
  } | null>(null);
  const [dialogState, setDialogState] = React.useState<{
    record: HistoricalInvoiceDto;
    mode: 'view' | 'edit';
  } | null>(null);

  React.useEffect(() => {
    setOverview(initialOverview);
    setPending(initialPending);
    setArchive(initialArchive);
  }, [initialOverview, initialPending, initialArchive]);

  function handleUploadActionClick() {
    const el = document.getElementById('bulk-upload-section');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    fileInputRef.current?.click();
  }

  async function refreshFromServer() {
    try {
      const search = typeof window !== 'undefined' ? window.location.search : '';
      const res = await fetch(appPath(`/api/historical-invoices${search}`), {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as {
          overview: HistoricalOverviewStats;
          pending: HistoricalInvoiceDto[];
          archive: HistoricalInvoiceListResult;
        };
        setOverview(data.overview);
        setPending(data.pending);
        setArchive(data.archive);
      }
    } finally {
      router.refresh();
    }
  }

  async function discardPending(row: HistoricalInvoiceDto) {
    const res = await fetch(appPath(`/api/historical-invoices/${row.id}`), {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? 'Could not remove uploaded PDF.');
    }
    setPending((prev) => prev.filter((item) => item.id !== row.id));
    router.refresh();
  }

  const totalPdfsStored = overview.totalImported + overview.pendingReviewCount;

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Historical Invoices</h1>
          <p className="text-sm text-muted-foreground">
            Upload, manage and access previously issued MTC invoices.
          </p>
        </div>
        {canUpload ? (
          <Button onClick={handleUploadActionClick}>
            <UploadCloud className="h-4 w-4" />
            Upload Previous Invoices
          </Button>
        ) : null}
      </div>

      {/* Section 1: Overview */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <FinancialStatCard
          label="Total historical invoices"
          value={String(overview.totalImported)}
          context="Imported into the separate historical archive"
          icon={Archive}
          tint="brand"
        />
        <FinancialStatCard
          label="Total uploaded PDFs"
          value={String(totalPdfsStored)}
          context="Preserved original PDFs in historical storage"
          icon={FileCheck2}
          tint="neutral"
        />
        <FinancialStatCard
          label="Total outstanding amount"
          value={formatGBP(overview.totalOutstandingPence)}
          context={`From ${formatGBP(overview.totalInvoicedPence)} archived invoiced total`}
          icon={PoundSterling}
          tint="owing"
        />
        <FinancialStatCard
          label="Awaiting review"
          value={String(overview.pendingReviewCount)}
          context={
            overview.duplicateFlaggedCount > 0 || overview.manualReviewCount > 0
              ? `${overview.duplicateFlaggedCount} duplicate, ${overview.manualReviewCount} manual review`
              : 'Ready for review or recently uploaded'
          }
          icon={Clock}
          tint="paid"
        />
      </div>

      {/* Section 2: Bulk Upload & Review Before Import */}
      {canUpload ? (
        <HistoricalUploadSection
          maxBytes={maxUploadBytes}
          fileInputRef={fileInputRef}
          onBatchComplete={(stats) => {
            setLastBatchStats(stats);
            void refreshFromServer();
          }}
        />
      ) : null}

      <HistoricalReviewTable
        rows={pending}
        lastBatchStats={lastBatchStats}
        onEdit={(row) => setDialogState({ record: row, mode: 'edit' })}
        onDiscard={discardPending}
        onImportConfirmed={() => {
          notifyDashboardAndHistoryChanged('historical-import');
          void refreshFromServer();
        }}
      />

      {/* Section 3: Historical Invoice Records */}
      <React.Suspense fallback={null}>
        <HistoricalArchiveTable
          archive={archive}
          canEditArchive={canEditArchive}
          canDeleteArchive={canDeleteArchive}
          onView={(row) => setDialogState({ record: row, mode: 'view' })}
          onEdit={(row) => setDialogState({ record: row, mode: 'edit' })}
          onDeleted={() => {
            notifyDashboardAndHistoryChanged('historical-delete');
            void refreshFromServer();
          }}
        />
      </React.Suspense>

      <HistoricalMetadataDialog
        record={dialogState?.record ?? null}
        mode={dialogState?.mode ?? 'view'}
        onClose={() => setDialogState(null)}
        onSaved={(updated) => {
          setPending((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          setArchive((prev) => ({
            ...prev,
            rows: prev.rows.map((r) => (r.id === updated.id ? updated : r)),
          }));
          setDialogState(null);
          notifyDashboardAndHistoryChanged('historical-update');
          void refreshFromServer();
        }}
      />
    </div>
  );
}
