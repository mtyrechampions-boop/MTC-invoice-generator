import { route, parseBody, ok } from '@/lib/api';
import { testEmailSchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { sendTestEmail } from '@/features/email/test-send';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Send a test email.
 *
 * WHAT THIS ROUTE CANNOT BE MADE TO DO
 * ====================================
 *
 * It cannot send a customer's invoice: the service it calls never reads the
 * invoices collection and renders fictional figures with a sample attachment.
 * It cannot fire without an address, because the schema requires one. It cannot
 * be called by an anonymous caller or by a role without `invoice:email`. And it
 * cannot be held down: the service refuses a second attempt inside a minute,
 * across the whole installation, because the thing being protected is the
 * sending reputation of a verified domain.
 *
 * Nothing it does touches an invoice, a PDF or a customer delivery figure.
 */
export const POST = route(async (request) => {
  const user = await requirePermission('invoice:email');
  const body = await parseBody(request, testEmailSchema);

  const result = await sendTestEmail({
    recipient: body.recipient,
    user,
    publicOrigin: process.env.APP_URL?.startsWith('https://') ? process.env.APP_URL : null,
  });

  if (result.outcome === 'failed') {
    // 502: the request was fine, the attempt is recorded, and the failure came
    // from somewhere downstream. The body carries the same safe reason that was
    // written to the record, so the page and the history agree.
    return ok(
      { ok: false, status: 'failed', reason: result.reason, retryable: result.retryable },
      502,
    );
  }

  return ok({
    ok: true,
    status: 'sent',
    recipient: result.recipient,
    subject: result.subject,
    messageId: result.messageId,
    attachmentBytes: result.attachmentBytes,
  });
});
