'use client';

import * as React from 'react';
import {
  UploadCloud,
  FileText,
  X,
  RotateCw,
  CheckCircle2,
  AlertCircle,
  CopyX,
  Loader2,
} from 'lucide-react';
import { Button, Badge, Alert, Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui';
import { appPath } from '@/lib/base-path';
import { cn, formatBytes } from '@/lib/utils';
import type { HistoricalInvoiceDto } from '@/features/historical-invoice/types';

export interface QueuedPdfItem {
  localId: string;
  file: File;
  status: 'queued' | 'uploading' | 'uploaded' | 'duplicate' | 'failed';
  error?: string;
  record?: HistoricalInvoiceDto;
}

export function HistoricalUploadSection({
  maxBytes,
  fileInputRef,
  onBatchComplete,
}: {
  maxBytes: number;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onBatchComplete: (stats: {
    totalSelected: number;
    uploadedCount: number;
    duplicateCount: number;
    failedCount: number;
  }) => void;
}) {
  const [queue, setQueue] = React.useState<QueuedPdfItem[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [bannerError, setBannerError] = React.useState<string | null>(null);

  const maxMbLabel = `${Math.round(maxBytes / (1024 * 1024))} MB`;

  function addFiles(fileList: FileList | File[]) {
    setBannerError(null);
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setQueue((prev) => {
      const existingKeys = new Set(prev.map((q) => `${q.file.name}:${q.file.size}:${q.file.lastModified}`));
      const next = [...prev];
      for (const file of incoming) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (existingKeys.has(key)) continue;

        const isPdfExt = file.name.toLowerCase().endsWith('.pdf');
        const isPdfMime =
          file.type === '' ||
          file.type === 'application/pdf' ||
          file.type === 'application/x-pdf';
        if (!isPdfExt || !isPdfMime) {
          next.push({
            localId: `${key}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            status: 'failed',
            error: 'Unsupported file type. Only PDF files are allowed.',
          });
        } else if (file.size === 0) {
          next.push({
            localId: `${key}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            status: 'failed',
            error: 'File is empty (0 bytes).',
          });
        } else if (file.size > maxBytes) {
          next.push({
            localId: `${key}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            status: 'failed',
            error: `File exceeds ${maxMbLabel} size limit (${formatBytes(file.size)}).`,
          });
        } else {
          next.push({
            localId: `${key}-${Math.random().toString(36).slice(2, 8)}`,
            file,
            status: 'queued',
          });
        }
      }
      return next;
    });
  }

  function removeItem(localId: string) {
    setQueue((prev) => prev.filter((item) => item.localId !== localId));
  }

  function clearCompleted() {
    setQueue((prev) => prev.filter((item) => item.status === 'queued' || item.status === 'failed'));
  }

  async function uploadSingleItem(item: QueuedPdfItem): Promise<{
    status: 'uploaded' | 'duplicate' | 'failed';
  }> {
    setQueue((prev) =>
      prev.map((q) => (q.localId === item.localId ? { ...q, status: 'uploading', error: undefined } : q)),
    );

    const formData = new FormData();
    formData.append('file', item.file, item.file.name);

    try {
      const res = await fetch(appPath('/api/historical-invoices/upload'), {
        method: 'POST',
        body: formData,
      });
      const data = (await res.json().catch(() => ({}))) as {
        record?: HistoricalInvoiceDto;
        error?: string;
        duplicateFileHash?: boolean;
      };

      if (res.status === 409 && data.duplicateFileHash) {
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: 'duplicate',
                  error: data.error ?? 'Duplicate PDF hash already exists.',
                }
              : q,
          ),
        );
        return { status: 'duplicate' };
      }

      if (!res.ok || !data.record) {
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? { ...q, status: 'failed', error: data.error ?? `Upload failed (${res.status}).` }
              : q,
          ),
        );
        return { status: 'failed' };
      }

      setQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId ? { ...q, status: 'uploaded', record: data.record } : q,
        ),
      );
      return { status: 'uploaded' };
    } catch {
      setQueue((prev) =>
        prev.map((q) =>
          q.localId === item.localId
            ? { ...q, status: 'failed', error: 'Network error while uploading PDF.' }
            : q,
        ),
      );
      return { status: 'failed' };
    }
  }

  async function processTargets(onlyRetryFailed = false) {
    const targets = queue.filter((item) =>
      onlyRetryFailed
        ? item.status === 'failed' &&
          item.file.size > 0 &&
          item.file.size <= maxBytes &&
          item.file.name.toLowerCase().endsWith('.pdf')
        : item.status === 'queued' ||
          (item.status === 'failed' &&
            item.file.size > 0 &&
            item.file.size <= maxBytes &&
            item.file.name.toLowerCase().endsWith('.pdf')),
    );
    if (targets.length === 0) return;

    setUploading(true);
    setBannerError(null);

    let uploadedCount = 0;
    let duplicateCount = 0;
    let failedCount = 0;

    // Upload in small bounded slices (concurrency = 2) so 15–16 PDFs never flood memory or request bodies.
    const CONCURRENCY = 2;
    for (let i = 0; i < targets.length; i += CONCURRENCY) {
      const slice = targets.slice(i, i + CONCURRENCY);
      const results = await Promise.all(slice.map((item) => uploadSingleItem(item)));
      for (const r of results) {
        if (r.status === 'uploaded') uploadedCount += 1;
        else if (r.status === 'duplicate') duplicateCount += 1;
        else failedCount += 1;
      }
    }

    setUploading(false);
    onBatchComplete({
      totalSelected: targets.length,
      uploadedCount,
      duplicateCount,
      failedCount,
    });
  }

  const queuedCount = queue.filter((q) => q.status === 'queued').length;
  const failedRetryableCount = queue.filter(
    (q) =>
      q.status === 'failed' &&
      q.file.size > 0 &&
      q.file.size <= maxBytes &&
      q.file.name.toLowerCase().endsWith('.pdf'),
  ).length;
  const uploadedDoneCount = queue.filter((q) => q.status === 'uploaded').length;
  const totalProcessed = queue.filter((q) => q.status !== 'queued').length;

  return (
    <Card id="bulk-upload-section">
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Bulk PDF Upload</CardTitle>
          <CardDescription>
            Select or drag up to 15–20 original historical MTC invoice PDFs at once (max {maxMbLabel} per PDF). Each file is validated and extracted individually.
          </CardDescription>
        </div>
        {queue.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {uploadedDoneCount > 0 ? (
              <Button variant="ghost" size="sm" onClick={clearCompleted} disabled={uploading}>
                Clear completed
              </Button>
            ) : null}
            {failedRetryableCount > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => processTargets(true)}
                disabled={uploading}
              >
                <RotateCw className="h-3.5 w-3.5" />
                Retry failed ({failedRetryableCount})
              </Button>
            ) : null}
            <Button
              size="sm"
              onClick={() => processTargets(false)}
              loading={uploading}
              disabled={queuedCount + failedRetryableCount === 0}
            >
              <UploadCloud className="h-4 w-4" />
              Upload &amp; Extract ({queuedCount + failedRetryableCount})
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {bannerError ? <Alert tone="danger">{bannerError}</Alert> : null}

        <div
          role="button"
          tabIndex={0}
          aria-label="Drop historical PDF files here or click to choose files"
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
          }}
          className={cn(
            'flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors',
            dragging
              ? 'border-primary bg-primary/5'
              : 'border-border bg-surface-2 hover:border-border-strong hover:bg-hover',
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
            <UploadCloud className="h-5 w-5" aria-hidden />
          </span>
          <p className="text-sm font-semibold">
            Drag &amp; drop historical invoice PDFs here, or click to browse
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Supports batch selection of multiple PDFs ({maxMbLabel} max per file). Original PDFs remain untouched.
          </p>
        </div>

        {queue.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {queue.length} {queue.length === 1 ? 'file' : 'files'} selected
              </span>
              {uploading ? (
                <span className="font-medium text-foreground">
                  Processing {totalProcessed} of {queue.length}...
                </span>
              ) : null}
            </div>

            <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface">
              {queue.map((item) => (
                <div
                  key={item.localId}
                  className="flex flex-col gap-2 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate font-medium">{item.file.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatBytes(item.file.size)}
                        {item.error ? (
                          <span className="ml-2 text-destructive">— {item.error}</span>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {item.status === 'queued' ? <Badge tone="neutral">Queued</Badge> : null}
                    {item.status === 'uploading' ? (
                      <Badge tone="info">
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        Uploading
                      </Badge>
                    ) : null}
                    {item.status === 'uploaded' ? (
                      <Badge tone="success">
                        <CheckCircle2 className="mr-1 h-3 w-3" />
                        Extracted
                      </Badge>
                    ) : null}
                    {item.status === 'duplicate' ? (
                      <Badge tone="warning">
                        <CopyX className="mr-1 h-3 w-3" />
                        Duplicate skipped
                      </Badge>
                    ) : null}
                    {item.status === 'failed' ? (
                      <>
                        <Badge tone="danger">
                          <AlertCircle className="mr-1 h-3 w-3" />
                          Failed
                        </Badge>
                        {item.file.size > 0 &&
                        item.file.size <= maxBytes &&
                        item.file.name.toLowerCase().endsWith('.pdf') ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={uploading}
                            onClick={async () => {
                              const res = await uploadSingleItem(item);
                              if (res.status === 'uploaded') {
                                onBatchComplete({
                                  totalSelected: 1,
                                  uploadedCount: 1,
                                  duplicateCount: 0,
                                  failedCount: 0,
                                });
                              }
                            }}
                          >
                            Retry
                          </Button>
                        ) : null}
                      </>
                    ) : null}

                    {item.status !== 'uploading' ? (
                      <button
                        type="button"
                        onClick={() => removeItem(item.localId)}
                        className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title="Remove from queue"
                        aria-label={`Remove ${item.file.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
