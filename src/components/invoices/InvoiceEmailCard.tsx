'use client';

import * as React from 'react';
import { Mail, Send, RefreshCw } from 'lucide-react';
import {
  Card, CardHeader, CardTitle, CardDescription, CardContent,
  Button, Dialog, Input, Label, Alert, FieldError,
} from '@/components/ui';
import { EmailStatusBadge, emailStatusFor } from './EmailStatusBadge';
import type { DeliveryRow } from '@/features/email/queries';
import { appPath } from '@/lib/base-path';

/**
 * The e-mail section of an invoice.
 *
 * WHAT AN INVOICE WITH NO E-MAIL LOOKS LIKE HERE
 * ==============================================
 *
 * Like an invoice. One muted line saying no address was provided, an offer to
 * send it to an address typed now, and nothing else: no error, no warning
 * colour, no suggestion that anything failed or is outstanding. Most of this
 * business's invoices are handed over at the roadside and will never have an
 * address, and a page that treats that as a problem is a page that is wrong
 * most of the time.
 *
 * WHY SENDING ASKS FIRST
 *
 * Because the one thing you cannot undo is sending an invoice to the wrong
 * person. The dialog shows the address it is about to use, lets it be changed
 * for this send only, and says plainly that changing it does not alter the
 * invoice. A finalised invoice is immutable; an override is a fact about the
 * delivery and is recorded there.
 */

export interface InvoiceEmailState {
  invoiceEmail: string;
  canSend: boolean;
  emailConfigured: boolean;
  deliveries: DeliveryRow[];
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

export function InvoiceEmailCard({
  invoiceId,
  initial,
  canEmail,
}: {
  invoiceId: string;
  initial: InvoiceEmailState;
  canEmail: boolean;
}) {
  const [state, setState] = React.useState(initial);
  const [open, setOpen] = React.useState(false);
  const [recipient, setRecipient] = React.useState(initial.invoiceEmail);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const latest = state.deliveries[0] ?? null;
  const status = emailStatusFor(state.invoiceEmail, latest ? latest.status : null);
  const hasSentBefore = state.deliveries.some((d) => d.status !== 'failed');

  async function refresh() {
    try {
      const res = await fetch(appPath(`/api/invoices/${invoiceId}/email`), { cache: 'no-store' });
      if (res.ok) setState((await res.json()) as InvoiceEmailState);
    } catch {
      // A failed refresh leaves the last known state on screen, which is better
      // than blanking a panel the user is reading.
    }
  }

  async function send() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(appPath(`/api/invoices/${invoiceId}/email`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: recipient.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        status?: string;
      };

      if (res.ok && body.ok) {
        setOpen(false);
        setNotice(
          body.status === 'duplicate'
            ? 'That invoice had already been sent, so nothing was sent twice.'
            : `Sent to ${recipient.trim()}.`,
        );
      } else {
        // The invoice is unaffected either way; say what happened and leave the
        // dialog open so the address can be corrected and tried again.
        setError(body.reason ?? body.error ?? 'The invoice could not be sent.');
      }
      await refresh();
    } catch {
      setError('The invoice could not be sent. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle>Email</CardTitle>
          <CardDescription>
            {state.invoiceEmail
              ? 'Sent automatically when this invoice was issued.'
              : 'No customer email was provided on this invoice.'}
          </CardDescription>
        </div>
        {canEmail && state.canSend ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setRecipient(state.invoiceEmail);
              setError(null);
              setNotice(null);
              setOpen(true);
            }}
          >
            {hasSentBefore ? (
              <>
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                Resend
              </>
            ) : (
              <>
                <Send className="mr-1.5 h-3.5 w-3.5" />
                Send
              </>
            )}
          </Button>
        ) : null}
      </CardHeader>

      <CardContent className="space-y-3">
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <dl className="divide-y divide-border">
          <div className="flex items-baseline justify-between gap-3 py-2">
            <dt className="text-sm text-muted-foreground">Address on invoice</dt>
            <dd className="text-sm font-medium">
              {state.invoiceEmail || <span className="text-muted-foreground">—</span>}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 py-2">
            <dt className="text-sm text-muted-foreground">Status</dt>
            <dd>
              <EmailStatusBadge status={status} />
            </dd>
          </div>
          {latest ? (
            <>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-sm text-muted-foreground">Last attempt</dt>
                <dd className="text-sm">{formatWhen(latest.attemptedAtISO)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2">
                <dt className="text-sm text-muted-foreground">Sent to</dt>
                <dd className="text-sm font-medium">{latest.recipient}</dd>
              </div>
            </>
          ) : null}
        </dl>

        {latest?.failureReason ? (
          <Alert tone="warning">
            {latest.failureReason}
            <span className="mt-1 block text-xs">
              The invoice is issued and its PDF is stored; only the email failed.
            </span>
          </Alert>
        ) : null}

        {!state.emailConfigured && state.invoiceEmail ? (
          <Alert tone="warning">
            Email is not configured on this server, so nothing can be sent yet. Once
            RESEND_API_KEY and RESEND_FROM_EMAIL are set, use Send to try again.
          </Alert>
        ) : null}

        {state.deliveries.length > 0 ? (
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              History
            </p>
            <ul className="space-y-1.5">
              {state.deliveries.map((d) => (
                <li
                  key={d.id}
                  className="rounded-md border border-border px-2.5 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{d.recipient}</span>
                    <EmailStatusBadge status={d.status} />
                  </div>
                  <div className="mt-0.5 text-muted-foreground">
                    {formatWhen(d.attemptedAtISO)} ·{' '}
                    {d.kind === 'automatic' ? 'Automatic' : 'Manual resend'}
                    {d.recipientOverridden ? ' · different address' : ''}
                    {d.pdfRevision ? ` · PDF revision ${d.pdfRevision}` : ''}
                  </div>
                  {d.failureReason ? (
                    <div className="mt-0.5 text-status-unpaid-ink">{d.failureReason}</div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Mail className="h-3.5 w-3.5" />
            {state.invoiceEmail
              ? 'No email has been sent for this invoice yet.'
              : 'No email was sent, because no address was provided. Nothing is outstanding.'}
          </p>
        )}
      </CardContent>

      <Dialog
        open={open}
        onClose={() => (busy ? undefined : setOpen(false))}
        title={hasSentBefore ? 'Resend this invoice' : 'Send this invoice'}
        description="Check the address before sending. The PDF attached is the invoice as issued."
        footer={
          <>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="button" onClick={send} disabled={busy || recipient.trim() === ''}>
              {busy ? 'Sending…' : 'Send invoice'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <div>
            <Label htmlFor="sendTo">Send to</Label>
            <Input
              id="sendTo"
              type="email"
              value={recipient}
              placeholder="customer@example.com"
              onChange={(e) => setRecipient(e.target.value)}
            />
            {recipient.trim() === '' ? (
              <FieldError>Enter an email address to send this invoice to.</FieldError>
            ) : null}
            <p className="hint">
              {state.invoiceEmail && recipient.trim().toLowerCase() !== state.invoiceEmail
                ? 'This copy goes to a different address. The invoice itself is not changed, and the address used is recorded in the history.'
                : 'This is the address recorded on the invoice.'}
            </p>
          </div>
        </div>
      </Dialog>
    </Card>
  );
}
