'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Download, Copy, Ban, RefreshCw, Trash2 } from 'lucide-react';
import { Button, Dialog, Textarea, Label, FieldError, Alert } from '@/components/ui';

export function InvoiceActions({
  invoiceId,
  status,
  hasPdf,
  canVoid,
  canDelete,
}: {
  invoiceId: string;
  status: 'draft' | 'finalised' | 'void';
  hasPdf: boolean;
  canVoid: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [voidOpen, setVoidOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [reasonError, setReasonError] = React.useState<string | null>(null);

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
    call('duplicate', `/api/invoices/${invoiceId}/duplicate`, { method: 'POST' }, (data) => {
      if (data.id) router.push(`/dashboard/invoices/${data.id}/edit`);
    });

  const regenerate = () =>
    call('regenerate', `/api/invoices/${invoiceId}/pdf`, { method: 'POST' }, () => {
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
      `/api/invoices/${invoiceId}/void`,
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

  const doDelete = () =>
    call('delete', `/api/invoices/${invoiceId}`, { method: 'DELETE' }, () => {
      setDeleteOpen(false);
      router.push('/dashboard/drafts');
    });

  return (
    <>
      {error ? (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {hasPdf ? (
          <Button
            onClick={() => {
              window.location.href = `/api/invoices/${invoiceId}/pdf`;
            }}
          >
            <Download className="h-4 w-4" />
            Download PDF
          </Button>
        ) : null}

        <Button variant="outline" onClick={duplicate} loading={busy === 'duplicate'}>
          <Copy className="h-4 w-4" />
          Duplicate
        </Button>

        {status === 'finalised' && canVoid ? (
          <>
            <Button variant="outline" onClick={regenerate} loading={busy === 'regenerate'}>
              <RefreshCw className="h-4 w-4" />
              Regenerate PDF
            </Button>
            <Button variant="destructive" onClick={() => setVoidOpen(true)}>
              <Ban className="h-4 w-4" />
              Void invoice
            </Button>
          </>
        ) : null}

        {status === 'draft' && canDelete ? (
          <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
            <Trash2 className="h-4 w-4" />
            Delete draft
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
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Delete this draft?"
        description="Drafts have no invoice number and are not part of the invoice record, so this cannot be undone."
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={busy === 'delete'}
            >
              Cancel
            </Button>
            <Button variant="destructive" onClick={doDelete} loading={busy === 'delete'}>
              Delete draft
            </Button>
          </>
        }
      />
    </>
  );
}
