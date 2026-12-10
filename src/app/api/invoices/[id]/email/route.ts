import { route, parseBody, ok, fail } from '@/lib/api';
import { objectId, invoiceEmailSendSchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { EmailDelivery } from '@/models/EmailDelivery';
import { sendInvoiceEmail, normaliseRecipient } from '@/features/email/service';
import { invoiceDeliveries } from '@/features/email/queries';
import { isEmailConfigured } from '@/lib/email/transport';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Reading a stored PDF and handing it to a provider is a network round trip in
// each direction, with a multi-megabyte body in the middle.
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * One invoice's e-mail history, and sending it.
 *
 * NOTHING THE BROWSER SAYS IS TRUSTED EXCEPT THE OVERRIDE ADDRESS
 * ==============================================================
 *
 * The caller supplies an invoice id in the path and, optionally, an address to
 * send to. Everything else -- the invoice's figures, its status, which PDF is
 * current, what the subject says -- is read from the database inside the
 * service. A request cannot name a PDF, cannot state an amount and cannot
 * assert that an invoice is finalised. The override address is validated as an
 * address and is recorded on the delivery; it never touches the invoice.
 *
 * Both handlers require a session and `invoice:email`. There is no public path
 * to either: the webhook, which is unauthenticated by necessity, lives at its
 * own route and can only move a status, never send anything.
 */

/** A manual send is refused if one was attempted for this invoice moments ago. */
const RESEND_THROTTLE_MS = 20_000;

export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('invoice:email');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Invoice not found.', 404);

  await connectToDatabase();
  const invoice = await Invoice.findById(id)
    .select('status invoiceNumber customerDetails.email deletedAt')
    .lean();
  if (!invoice) return fail('Invoice not found.', 404);

  const snapshot = invoice.customerDetails?.email ?? '';
  return ok({
    invoiceEmail: snapshot,
    canSend: invoice.status !== 'draft' && !invoice.deletedAt,
    /**
     * Reported so the page can say why a send would fail before anybody
     * presses the button. It is a boolean about the server's own setup and
     * reveals no part of the key.
     */
    emailConfigured: isEmailConfigured(),
    deliveries: await invoiceDeliveries(id),
  });
});

export const POST = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('invoice:email');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Invoice not found.', 404);

  const body = await parseBody(request, invoiceEmailSendSchema);

  await connectToDatabase();

  /**
   * Throttle, before anything expensive happens.
   *
   * Each press reads a multi-megabyte PDF out of storage and pushes it to a
   * provider, so a held-down button is costly here and looks like a flood at
   * the far end. One attempt per invoice per 20 seconds is far more than any
   * real use and far less than an accident can produce. It is keyed on the
   * invoice rather than the user: the thing being protected is the recipient's
   * inbox.
   */
  const recent = await EmailDelivery.findOne({
    invoiceId: id,
    attemptedAt: { $gte: new Date(Date.now() - RESEND_THROTTLE_MS) },
  })
    .select('_id')
    .lean();
  if (recent) {
    return fail('This invoice was e-mailed moments ago. Wait a few seconds before sending it again.', 429);
  }

  /**
   * The recipient.
   *
   * An override is only an override when it differs from the invoice's own
   * address; sending to the same address the invoice carries is an ordinary
   * resend. `undefined` means "use the invoice's own", which is what an
   * omitted field should mean.
   */
  const override = body.recipient === undefined ? undefined : normaliseRecipient(body.recipient);
  if (body.recipient !== undefined && body.recipient !== '' && override === null) {
    return fail('Enter a valid e-mail address.', 422);
  }

  const outcome = await sendInvoiceEmail(id, {
    kind: 'manual',
    recipient: override,
    user,
  });

  if (outcome.outcome === 'failed') {
    /**
     * 502, not 500: the invoice is fine, the attempt is recorded, and the
     * failure came from somewhere downstream. The body carries the same safe
     * reason that was written to the history, so the page and the record agree.
     */
    return ok(
      { ok: false, status: 'failed', reason: outcome.reason, retryable: outcome.retryable },
      502,
    );
  }
  if (outcome.outcome === 'skipped') {
    return fail('Enter an e-mail address to send this invoice to.', 422);
  }
  if (outcome.outcome === 'duplicate') {
    return ok({ ok: true, status: 'duplicate' });
  }

  return ok({ ok: true, status: 'sent', recipient: outcome.recipient });
});
