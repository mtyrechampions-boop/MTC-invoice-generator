'use client';

import { Badge } from '@/components/ui';
import { EMAIL_STATUS_LABELS, type EmailDeliveryStatus } from '@/lib/email/status';

/**
 * One badge, used everywhere an e-mail status is shown.
 *
 * The distinction the colours have to carry is between "nothing was supposed to
 * happen" and "something went wrong". An invoice with no customer e-mail is the
 * ordinary case for most of this business's work, so it gets the quietest
 * treatment available -- muted text, no badge, no colour. Dressing it up as a
 * warning would put a wall of amber on the history page and train everyone to
 * ignore the column, including on the rows that have genuinely failed.
 */

export type EmailStatusValue = EmailDeliveryStatus | 'none' | 'not-sent';

const TONE: Record<EmailStatusValue, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  none: 'neutral',
  'not-sent': 'neutral',
  pending: 'info',
  sent: 'info',
  delivered: 'success',
  delayed: 'warning',
  failed: 'danger',
  bounced: 'danger',
  complained: 'danger',
};

const LABEL: Record<EmailStatusValue, string> = {
  ...EMAIL_STATUS_LABELS,
  none: 'No email provided',
  'not-sent': 'Not sent',
};

export function EmailStatusBadge({ status }: { status: EmailStatusValue }) {
  if (status === 'none' || status === 'not-sent') {
    return <span className="text-xs text-muted-foreground">{LABEL[status]}</span>;
  }
  /*
    A dot in the badge ink, not a second colour. In a table of twenty rows
    the eye finds the dots before it reads any of the words, which is the
    whole job of a status column; the badge keeps carrying the meaning for
    anyone who cannot distinguish the colours.
  */
  return (
    <Badge tone={TONE[status]}>
      <span className="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {LABEL[status]}
    </Badge>
  );
}

/** The status to show for an invoice, from its address and its latest attempt. */
export function emailStatusFor(
  invoiceEmail: string,
  latestStatus: EmailDeliveryStatus | null,
): EmailStatusValue {
  if (latestStatus) return latestStatus;
  return invoiceEmail ? 'not-sent' : 'none';
}
