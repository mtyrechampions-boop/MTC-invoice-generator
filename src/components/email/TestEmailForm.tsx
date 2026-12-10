'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Send } from 'lucide-react';
import { Button, Input, Label, Alert, FieldError } from '@/components/ui';
import { appPath } from '@/lib/base-path';

/**
 * Send Test Email.
 *
 * NOTHING IS SENT UNTIL SOMEBODY TYPES AN ADDRESS AND PRESSES THE BUTTON
 * ======================================================================
 *
 * The field starts empty -- not pre-filled with the signed-in user's address,
 * which would turn one stray click into a sent message -- and the form does
 * nothing on mount, on tab change or when the preview is opened. There is a
 * confirmation step, because the address is typed by hand and a typo sends mail
 * from the business's verified domain to a stranger.
 *
 * WHAT ARRIVES
 *
 * The real template, fictional sample figures, and a one-page sample PDF that
 * says it is a sample. No customer data of any kind is read, so there is
 * nothing in the message that could belong to anybody.
 */
export function TestEmailForm({ emailConfigured }: { emailConfigured: boolean }) {
  const router = useRouter();
  const [recipient, setRecipient] = React.useState('');
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState<{ recipient: string; messageId?: string } | null>(null);

  const looksLikeAddress = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(recipient.trim());

  function review(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSent(null);
    if (!recipient.trim()) {
      setFieldError('Enter an email address.');
      return;
    }
    if (!looksLikeAddress) {
      // Checked again on the server; this only saves a round trip.
      setFieldError('Enter a valid email address.');
      return;
    }
    setFieldError(null);
    setConfirming(true);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(appPath('/api/emails/test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: recipient.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        fields?: Record<string, string>;
        recipient?: string;
        messageId?: string;
      };

      if (res.ok && body.ok) {
        setConfirming(false);
        setSent({ recipient: body.recipient ?? recipient.trim(), messageId: body.messageId });
        // The history and the test figures both change, and they are rendered
        // on the server.
        router.refresh();
      } else {
        setError(body.fields?.recipient ?? body.reason ?? body.error ?? 'The test email could not be sent.');
      }
    } catch {
      setError('The test email could not be sent. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-xl space-y-4 px-5 py-4">
      {!emailConfigured ? (
        <Alert tone="warning">
          Email sending is not configured on this server, so a test cannot be sent yet.
        </Alert>
      ) : null}

      {sent ? (
        <Alert tone="success" title="Test email submitted">
          <p>
            Sent to <span className="font-medium">{sent.recipient}</span>. It is recorded as an
            admin test and is not counted in customer delivery figures.
          </p>
          {sent.messageId ? (
            <p className="mt-1 text-xs">
              Provider message ID: <span className="font-mono">{sent.messageId}</span>
            </p>
          ) : null}
          <p className="mt-1 text-xs">
            Submitted is not the same as delivered. The status becomes Delivered only when the
            provider confirms it.
          </p>
        </Alert>
      ) : null}

      {error ? <Alert tone="danger">{error}</Alert> : null}

      {confirming ? (
        <div className="rounded-md border border-border bg-muted/40 p-4">
          <p className="text-sm font-semibold">Send a test email to this address?</p>
          <p className="mt-1 break-words text-sm">{recipient.trim()}</p>
          <p className="mt-2 text-xs text-muted-foreground">
            It contains fictional sample invoice details and a sample PDF. No customer data is
            included and no invoice is changed.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" onClick={send} disabled={busy || !emailConfigured}>
              {busy ? 'Sending…' : 'Yes, send it'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={review} className="space-y-3" noValidate>
          <div>
            <Label htmlFor="test-recipient">Send a test to</Label>
            <Input
              id="test-recipient"
              name="recipient"
              type="email"
              autoComplete="off"
              value={recipient}
              onChange={(e) => {
                setRecipient(e.target.value);
                setFieldError(null);
              }}
              placeholder="you@example.com"
              aria-invalid={fieldError ? true : undefined}
            />
            {fieldError ? <FieldError>{fieldError}</FieldError> : null}
            <p className="mt-1.5 text-xs text-muted-foreground">
              Use an address you can open. Nothing is sent until you confirm, and at most one test
              a minute is allowed.
            </p>
          </div>
          <Button type="submit" disabled={!emailConfigured}>
            <Send className="mr-1.5 h-3.5 w-3.5" />
            Send test email
          </Button>
        </form>
      )}
    </div>
  );
}
