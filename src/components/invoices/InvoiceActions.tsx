'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Download, Eye, Copy, Ban, RefreshCw, Trash2, RotateCcw, FilePenLine } from 'lucide-react';
import { Button, Dialog, Textarea, Label, FieldError, Alert } from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { appPath } from '@/lib/base-path';

/**
 * The actions on one invoice.
 *
 * Downloads and previews are plain links to the two endpoints rather than fetch
 * calls, because a navigation is what lets the browser handle the file: the
 * response's own Content-Disposition decides whether it saves or opens, and a
 * blob built in JavaScript would just reinvent that badly.
 */
export function InvoiceActions({
  invoiceId,
  invoiceNumberLabel,
  status,
  hasPdf,
  isDeleted,
  canVoid,
  canDelete,
  canDeleteInvoice,
}: {
  invoiceId: string;
  /** '15-12-26-1035', '#1024', or null for a draft. */
  invoiceNumberLabel: string | null;
  status: 'draft' | 'finalised' | 'void';
  hasPdf: boolean;
  isDeleted: boolean;
  canVoid: boolean;
  canDelete: boolean;
  canDeleteInvoice: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [voidOpen, setVoidOpen] = React.useState(false);
  const [correctOpen, setCorrectOpen] = React.useState(false);
  const [deleteDraftOpen, setDeleteDraftOpen] = React.useState(false);
  const [deleteInvoiceOpen, setDeleteInvoiceOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [reasonError, setReasonError] = React.useState<string | null>(null);
  const [deleteReason, setDeleteReason] = React.useState('');

  async function call(
    label: string,
    url: string,
    init: RequestInit,
    after: (data: Record<string, unknown>) => void,
  ) {
    setBusy(label);
    setError(null);
    try {
      const res = await fetch(url, init);
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setError((data.error as string) ?? 'The action could not be completed.');
        return;
      }
      after(data);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(null);
    }
  }

  const duplicate = () =>
    call('duplicate', appPath(`/api/invoices/${invoiceId}/duplicate`), { method: 'POST' }, (data) => {
      if (data.id) router.push(`/dashboard/invoices/${data.id}/edit`);
    });

  const regenerate = () =>
    call('regenerate', appPath(`/api/invoices/${invoiceId}/pdf`), { method: 'POST' }, () => {
      router.refresh();
    });

  async function doVoid() {
    if (reason.trim().length === 0) {
      setReasonError('A reason is required — it is written to the audit trail.');
      return;
    }
    setReasonError(null);
    await call(
      'void',
      appPath(`/api/invoices/${invoiceId}/void`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      },
      () => {
        setVoidOpen(false);
        router.refresh();
      },
    );
  }

  async function doCorrectReissue() {
    if (reason.trim().length === 0) {
      setReasonError('A reason is required — it is recorded against the voided invoice.');
      return;
    }
    setReasonError(null);
    await call(
      'correct',
      appPath(`/api/invoices/${invoiceId}/void`),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      },
      async () => {
        const res = await fetch(appPath(`/api/invoices/${invoiceId}/duplicate`), { method: 'POST' });
        const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
        if (res.ok && data.id) {
          setCorrectOpen(false);
          router.push(`/dashboard/invoices/${data.id}/edit?returnTo=history`);
        } else {
          router.refresh();
          setError(
            data.error ??
              'The original invoice was voided, but a replacement draft could not be created.',
          );
        }
      },
    );
  }

  const doDeleteDraft = () =>
    call('delete-draft', appPath(`/api/invoices/${invoiceId}`), { method: 'DELETE' }, () => {
      setDeleteDraftOpen(false);
      router.push('/dashboard/drafts');
    });

  const doDeleteInvoice = () =>
    call(
      'delete-invoice',
      appPath(`/api/invoices/${invoiceId}`),
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: deleteReason }),
      },
      () => {
        setDeleteInvoiceOpen(false);
        router.push('/dashboard/history');
      },
    );

  const doRestore = () =>
    call('restore', appPath(`/api/invoices/${invoiceId}/restore`), { method: 'POST' }, () => {
      router.refresh();
    });

  const label = invoiceNumberLabel ?? 'this draft';

  return (
    <>
      {error ? (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {hasPdf ? (
          <>
            {/* Real navigations, so the response headers decide what happens. */}
            <a href={appPath(`/api/invoices/${invoiceId}/download`)} className={buttonVariants()}>
              <Download className="h-4 w-4" />
              Download PDF
            </a>
            <a
              href={appPath(`/api/invoices/${invoiceId}/pdf?inline=1`)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline' })}
            >
              <Eye className="h-4 w-4" />
              Open PDF
            </a>
          </>
        ) : null}

        <Button variant="outline" onClick={duplicate} loading={busy === 'duplicate'}>
          <Copy className="h-4 w-4" />
          Duplicate
        </Button>

        {status === 'finalised' && canVoid && !isDeleted ? (
          <>
            <Button variant="outline" onClick={regenerate} loading={busy === 'regenerate'}>
              <RefreshCw className="h-4 w-4" />
              Regenerate PDF
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setReasonError(null);
                setReason('');
                setCorrectOpen(true);
              }}
            >
              <FilePenLine className="h-4 w-4" />
              Correct / Reissue
            </Button>
            <Button variant="destructive" onClick={() => setVoidOpen(true)}>
              <Ban className="h-4 w-4" />
              Void invoice
            </Button>
          </>
        ) : null}

        {status === 'draft' && canDelete ? (
          <Button variant="destructive" onClick={() => setDeleteDraftOpen(true)}>
            <Trash2 className="h-4 w-4" />
            Delete draft
          </Button>
        ) : null}

        {status !== 'draft' && canDeleteInvoice && !isDeleted ? (
          <Button variant="destructive" onClick={() => setDeleteInvoiceOpen(true)}>
            <Trash2 className="h-4 w-4" />
            Delete invoice
          </Button>
        ) : null}

        {isDeleted && canDeleteInvoice ? (
          <Button variant="outline" onClick={doRestore} loading={busy === 'restore'}>
            <RotateCcw className="h-4 w-4" />
            Restore invoice
          </Button>
        ) : null}
      </div>

      <Dialog
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
        title="Void this invoice?"
        description="The invoice, its figures and its PDF are kept exactly as issued — voiding only marks it as no longer in force, and the reason is recorded against your account."
        footer={
          <>
            <Button variant="outline" onClick={() => setVoidOpen(false)} disabled={busy === 'void'}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={doVoid} loading={busy === 'void'}>
              Void invoice
            </Button>
          </>
        }
      >
        <Label htmlFor="voidReason">Reason</Label>
        <Textarea
          id="voidReason"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: raised against the wrong vehicle, replaced by invoice #1042."
          aria-invalid={Boolean(reasonError)}
        />
        <FieldError>{reasonError}</FieldError>
      </Dialog>

      <Dialog
        open={correctOpen}
        onClose={() => {
          if (busy !== 'correct') setCorrectOpen(false);
        }}
        title={`Correct / Reissue invoice ${label}?`}
        description="Finalised invoices cannot be overwritten. Continuing will void this invoice (keeping its record, number and original PDF intact) and open a new editable replacement draft so you can issue an updated invoice and PDF."
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setCorrectOpen(false)}
              disabled={busy === 'correct'}
            >
              Cancel
            </Button>
            <Button onClick={doCorrectReissue} loading={busy === 'correct'}>
              Void & Edit Replacement
            </Button>
          </>
        }
      >
        <Label htmlFor="detailCorrectReason">Reason for correction</Label>
        <Textarea
          id="detailCorrectReason"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="For example: updated vehicle registration or line item pricing."
          aria-invalid={Boolean(reasonError)}
        />
        <FieldError>{reasonError}</FieldError>
      </Dialog>

      <Dialog
        open={deleteDraftOpen}
        onClose={() => setDeleteDraftOpen(false)}
        title="Delete this draft?"
        description="Drafts have no invoice number and are not part of the invoice record, so this cannot be undone."
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setDeleteDraftOpen(false)}
              disabled={busy === 'delete-draft'}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={doDeleteDraft}
              loading={busy === 'delete-draft'}
            >
              Delete draft
            </Button>
          </>
        }
      />

      <Dialog
        open={deleteInvoiceOpen}
        onClose={() => setDeleteInvoiceOpen(false)}
        title="Delete invoice?"
        description={`Are you sure you want to delete invoice ${label}? It will be removed from the invoice history and the dashboard figures.`}
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setDeleteInvoiceOpen(false)}
              disabled={busy === 'delete-invoice'}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={doDeleteInvoice}
              loading={busy === 'delete-invoice'}
            >
              Delete invoice
            </Button>
          </>
        }
      >
        <Alert tone="info" className="mb-3">
          The record and its audit trail are kept, and a superadmin can restore it. The stored
          PDF is removed from Cloudinary; the copy in the database is retained, so a restored
          invoice still has its document. Invoice number {invoiceNumberLabel ?? '—'} is never reused.
        </Alert>
        <Label htmlFor="deleteReason">Reason (optional)</Label>
        <Textarea
          id="deleteReason"
          rows={2}
          value={deleteReason}
          onChange={(e) => setDeleteReason(e.target.value)}
          placeholder="For example: raised in error against a cancelled job."
        />
      </Dialog>
    </>
  );
}
