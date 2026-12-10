'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Mail, RefreshCw, ExternalLink } from 'lucide-react';
import {
  Table, THead, TBody, TR, TH, TD,
  Button, Dialog, Input, Label, Alert, Spinner, EmptyState,
} from '@/components/ui';
import { EmailStatusBadge } from '@/components/invoices/EmailStatusBadge';
import type { DeliveryRow, DeliveryDetail } from '@/features/email/queries';
import { appPath } from '@/lib/base-path';

/**
 * The delivery history table, its detail panel and its resend action.
 *
 * WHAT THIS COMPONENT IS AND IS NOT ALLOWED TO DO
 * ===============================================
 *
 * It displays rows the server has already filtered and paged, and it can ask
 * the server to send an invoice again. It cannot edit a past attempt: the
 * history is append-only, so a resend creates a NEW record and the old one is
 * left exactly as it was written. Nothing here recalculates an invoice figure
 * or touches the invoice's own e-mail snapshot -- an override is a fact about
 * one delivery, not a correction to a finalised invoice.
 *
 * The resend goes through the invoice's own send route, not a second path of
 * its own, so the session check, the `invoice:email` permission, the 20-second
 * per-invoice throttle, the duplicate protection and the audit entry all apply
 * here exactly as they do on the invoice page. A second route would mean two
 * places to keep those rules in, and one of them would eventually be wrong.
 *
 * There is no per-row permission check: reaching this table at all required
 * `invoice:email`, and the route behind the button requires it again. A third
 * copy of the rule in the markup could only ever drift from the two that
 * actually decide.
 */

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

/**
 * The row carries its own label, built where the vocabulary lives. A second
 * mapping here is a second place for 'admin-test' to be missed.
 */
function kindLabel(row: Pick<DeliveryRow, 'kindLabel'>): string {
  return row.kindLabel;
}

function invoiceLabel(row: Pick<DeliveryRow, 'invoiceNumber'>): string {
  return row.invoiceNumber ? `#${row.invoiceNumber}` : 'Invoice';
}

/** One label/value pair in the detail panel. Empty values are not drawn. */
function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-3 py-2">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{value}</dd>
    </div>
  );
}

export function EmailCenterTable({
  rows,
  emailConfigured,
}: {
  rows: DeliveryRow[];
  emailConfigured: boolean;
}) {
  const router = useRouter();

  const [detailId, setDetailId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<DeliveryDetail | null>(null);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  const [resend, setResend] = React.useState<DeliveryRow | null>(null);
  const [recipient, setRecipient] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!detailId) return;
    let live = true;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    (async () => {
      try {
        const res = await fetch(appPath(`/api/emails/${detailId}`), { cache: 'no-store' });
        const body = (await res.json().catch(() => ({}))) as
          | DeliveryDetail
          | { error?: string };
        if (!live) return;
        if (res.ok && 'id' in body) setDetail(body);
        else setDetailError(('error' in body && body.error) || 'This email could not be loaded.');
      } catch {
        if (live) setDetailError('This email could not be loaded. Check the connection and try again.');
      } finally {
        if (live) setDetailLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [detailId]);

  function openResend(row: DeliveryRow) {
    /**
     * The address offered is the invoice's own, not whatever the last attempt
     * happened to use. A one-off override was a decision about that delivery;
     * carrying it forward silently would make an override permanent without
     * anybody choosing that.
     */
    setRecipient(row.invoiceEmailSnapshot || row.recipient);
    setSendError(null);
    setNotice(null);
    setResend(row);
  }

  async function send() {
    if (!resend) return;
    setBusy(true);
    setSendError(null);
    try {
      const res = await fetch(appPath(`/api/invoices/${resend.invoiceId}/email`), {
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
        setResend(null);
        setNotice(
          body.status === 'duplicate'
            ? 'That invoice had already been sent, so nothing was sent twice.'
            : `Sent to ${recipient.trim()}. A new record has been added to the history.`,
        );
        // Re-render the server component so the new attempt appears in the
        // table and in the figures. The earlier attempts stay where they are.
        router.refresh();
      } else {
        setSendError(body.reason ?? body.error ?? 'The invoice could not be sent.');
      }
    } catch {
      setSendError('The invoice could not be sent. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  if (rows.length === 0) {
    return (
      <>
        {notice ? <div className="px-5 pt-4"><Alert tone="success">{notice}</Alert></div> : null}
        <EmptyState
          icon={Mail}
          title="No emails match these filters"
          description="Only invoices that carried a customer email address are sent, so invoices without one never appear here."
        />
      </>
    );
  }

  return (
    <>
      {notice ? <div className="px-5 pt-4"><Alert tone="success">{notice}</Alert></div> : null}

      {/* Narrow screens: one card per attempt, because seven columns do not fit a phone. */}
      <ul className="divide-y divide-border sm:hidden">
        {rows.map((row) => (
          <li key={row.id} className="grid gap-1.5 px-3 py-3.5">
            <div className="flex items-center justify-between gap-3">
              {row.invoiceId ? (
                <Link
                  href={`/dashboard/invoices/${row.invoiceId}`}
                  className="inline-flex min-h-6 items-center text-sm font-semibold tabular-nums underline-offset-2 hover:underline"
                >
                  {invoiceLabel(row)}
                </Link>
              ) : (
                <span className="text-sm font-semibold text-muted-foreground">Test email</span>
              )}
              <EmailStatusBadge status={row.status} />
            </div>
            {row.customerName ? <p className="text-sm">{row.customerName}</p> : null}
            <p className="truncate text-xs text-muted-foreground">{row.recipient}</p>
            <p className="text-[11px] text-muted-foreground">
              {formatWhen(row.attemptedAtISO)} · {kindLabel(row)}
            </p>
            <div className="mt-1 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setDetailId(row.id)}>
                View
              </Button>
              {row.invoiceId && !row.isTest ? (
                <Button type="button" variant="outline" size="sm" onClick={() => openResend(row)}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  Resend
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden sm:block">
        <Table>
          <THead>
            <TR>
              <TH>Invoice</TH>
              <TH>Customer</TH>
              <TH>Recipient</TH>
              <TH>Type</TH>
              <TH>Sent</TH>
              <TH>Status</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((row) => (
              <TR key={row.id}>
                <TD>
                  {row.invoiceId ? (
                    <Link
                      href={`/dashboard/invoices/${row.invoiceId}`}
                      className="font-medium tabular-nums underline-offset-2 hover:underline"
                    >
                      {invoiceLabel(row)}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">Test email</span>
                  )}
                </TD>
                <TD>{row.customerName || <span className="text-muted-foreground">—</span>}</TD>
                <TD className="max-w-[16rem] truncate" title={row.recipient}>
                  {row.recipient}
                  {row.recipientOverridden ? (
                    <span className="ml-1.5 text-[11px] text-muted-foreground">(override)</span>
                  ) : null}
                </TD>
                <TD className="whitespace-nowrap">
                  <span className={row.isTest ? 'font-medium text-info-ink' : 'text-muted-foreground'}>
                    {kindLabel(row)}
                  </span>
                </TD>
                <TD className="whitespace-nowrap tabular-nums">{formatWhen(row.attemptedAtISO)}</TD>
                <TD>
                  <EmailStatusBadge status={row.status} />
                </TD>
                <TD className="whitespace-nowrap text-right">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setDetailId(row.id)}>
                    View
                  </Button>
                  {row.invoiceId && !row.isTest ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => openResend(row)}>
                      Resend
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>

      <Dialog
        open={detailId !== null}
        onClose={() => setDetailId(null)}
        title="Email detail"
        description="What was sent, where it went, and what the provider said about it."
        width="max-w-2xl"
        footer={
          <Button type="button" variant="outline" onClick={() => setDetailId(null)}>
            Close
          </Button>
        }
      >
        {detailLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner />
            Loading this email…
          </div>
        ) : detailError ? (
          <Alert tone="danger">{detailError}</Alert>
        ) : detail ? (
          <div className="space-y-4">
            <dl className="divide-y divide-border">
              <Detail
                label="Invoice"
                value={
                  detail.invoiceId ? (
                    <Link
                      href={`/dashboard/invoices/${detail.invoiceId}`}
                      className="inline-flex items-center gap-1 font-medium tabular-nums underline-offset-2 hover:underline"
                    >
                      {invoiceLabel(detail)}
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : (
                    'No invoice — this was a test of the email system'
                  )
                }
              />
              <Detail label="Customer" value={detail.customerName} />
              <Detail label="Phone" value={detail.customerPhone} />
              <Detail label="Address" value={detail.customerAddress} />
              <Detail label="Vehicle" value={detail.registrationNumber} />
              <Detail
                label="Sent to"
                value={
                  <>
                    {detail.recipient}
                    {detail.recipientOverridden ? (
                      <span className="block text-xs text-muted-foreground">
                        Overridden for this send. The invoice still carries{' '}
                        {detail.invoiceEmailSnapshot || 'no address'}.
                      </span>
                    ) : null}
                  </>
                }
              />
              <Detail label="Subject" value={detail.subject} />
              <Detail label="Attachment" value={detail.attachmentFilename} />
              <Detail label="Type" value={kindLabel(detail)} />
              <Detail label="Requested by" value={detail.requestedByName} />
              <Detail label="Submitted" value={formatWhen(detail.attemptedAtISO)} />
              <Detail label="Accepted by provider" value={formatWhen(detail.sentAtISO)} />
              <Detail label="Delivery confirmed" value={formatWhen(detail.deliveredAtISO)} />
              <Detail
                label="Status"
                value={
                  <span className="inline-flex items-center gap-2">
                    <EmailStatusBadge status={detail.status} />
                    {detail.status === 'sent' ? (
                      <span className="text-xs text-muted-foreground">
                        Accepted by the provider; delivery not yet confirmed.
                      </span>
                    ) : null}
                  </span>
                }
              />
              {/*
                The failure reason is the sanitised one that was written to the
                record: no URLs, no API keys, nothing from a provider response
                that could carry a credential into the page.
              */}
              <Detail label="Reason" value={detail.failureReason} />
              <Detail label="Provider message ID" value={detail.providerMessageId} />
              <Detail
                label="PDF revision"
                value={detail.pdfRevision === null ? '' : String(detail.pdfRevision)}
              />
            </dl>

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Previous attempts for this invoice
              </p>
              {detail.previousAttempts.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  This is the only email recorded for this invoice.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {detail.previousAttempts.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm">{a.recipient}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {formatWhen(a.attemptedAtISO)} · {kindLabel(a)}
                        </p>
                      </div>
                      <EmailStatusBadge status={a.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={resend !== null}
        onClose={() => setResend(null)}
        title={resend ? `Resend invoice ${invoiceLabel(resend)}` : 'Resend invoice'}
        description="The current PDF is attached and sent again. The invoice itself is not changed."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setResend(null)} disabled={busy}>
              Cancel
            </Button>
            <Button type="button" onClick={send} disabled={busy || !emailConfigured}>
              {busy ? 'Sending…' : 'Send'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {!emailConfigured ? (
            <Alert tone="warning">
              Email sending is not configured on this server, so nothing can be sent yet.
            </Alert>
          ) : null}
          {sendError ? <Alert tone="danger">{sendError}</Alert> : null}

          <div>
            <Label htmlFor="resend-recipient">Send to</Label>
            <Input
              id="resend-recipient"
              type="email"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="customer@example.com"
            />
            <p className="mt-1.5 text-xs text-muted-foreground">
              Check this address before sending. Changing it sends this copy elsewhere and is
              recorded against the new delivery; the invoice keeps the address it was issued with.
            </p>
          </div>

          {resend && resend.recipientOverridden ? (
            <p className="text-xs text-muted-foreground">
              The last attempt used an overridden address. The invoice&rsquo;s own address is shown
              above.
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
