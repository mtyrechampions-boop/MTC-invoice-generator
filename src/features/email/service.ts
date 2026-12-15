import 'server-only';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { EmailDelivery, type EmailDeliveryKind } from '@/models/EmailDelivery';
import { getCompanySettings, toCompanyDetails } from '@/features/invoice/service';
import { readInvoicePdf } from '@/features/invoice/pdf-storage';
import { pdfDownloadFilename } from '@/lib/utils';
import { invoiceNumberLabel } from '@/features/invoice/invoice-number';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';
import type { SessionUser } from '@/lib/auth';
import {
  sendEmail,
  isEmailConfigured,
  EmailTransportError,
  MAX_ATTACHMENT_BYTES,
} from '@/lib/email/transport';
import { renderInvoiceEmail, type InvoiceEmailModel } from '@/lib/email/invoice-template';
import { brandLogoAttachment } from '@/lib/email/logo';
import { optionalEmail } from '@/lib/validation';

export class EmailServiceError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'EmailServiceError';
    this.status = status;
  }
}

/**
 * Sending an invoice by e-mail.
 *
 * THE ONE RULE THIS FILE EXISTS TO KEEP
 * =====================================
 *
 * Nothing here may undo an invoice. Finalisation allocates a number, writes a
 * document and stores a PDF; by the time anything in this file runs, all three
 * have already happened and a customer may already be looking at the invoice.
 * An e-mail that cannot be sent is a delivery problem, and a delivery problem
 * must leave a correctly issued invoice exactly as it is. So `sendInvoiceEmail`
 * resolves rather than rejects on every failure it can foresee, and the
 * automatic path additionally swallows anything it cannot.
 *
 * WHAT "SENT" IS ALLOWED TO MEAN
 *
 * Only that the provider accepted the message. Delivery is a separate claim
 * that only a verified webhook event may make. Nothing in this file writes
 * `delivered`.
 *
 * EXACTLY-ONCE, ENFORCED BY THE DATABASE
 *
 * The automatic send derives a key from the invoice and its finalisation and
 * puts it in a unique index. Two concurrent finalise requests, a double-clicked
 * button, a retried POST and a browser that resubmits all produce the same key,
 * and the second insert is refused by MongoDB -- not by a read-then-write check
 * that two requests can both pass at the same time. A manual resend has no key,
 * because a person pressing Resend has said what they want.
 */

export type SendOutcome =
  | { outcome: 'sent'; deliveryId: string; messageId: string; recipient: string }
  | { outcome: 'skipped'; reason: 'no-recipient' }
  | { outcome: 'duplicate'; deliveryId: string | null }
  | { outcome: 'failed'; deliveryId: string | null; reason: string; retryable: boolean };

/** A valid, non-empty address, or null. Never throws: a blank is not an error. */
export function normaliseRecipient(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = optionalEmail.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data === '' ? null : parsed.data;
}

/**
 * The key that makes an automatic send happen once.
 *
 * Built from the invoice id, its number and the finalisation timestamp. The
 * timestamp is what keeps it stable across retries of the same finalisation
 * while still allowing a future, genuinely different issue of the same document
 * to send again.
 */
export function automaticIdempotencyKey(invoice: {
  _id: unknown;
  invoiceNumber?: number | null;
  finalisedAt?: Date | null;
}): string {
  const at = invoice.finalisedAt ? new Date(invoice.finalisedAt).getTime() : 0;
  return `auto:${String(invoice._id)}:${invoice.invoiceNumber ?? 0}:${at}`;
}

function isDuplicateKey(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: number }).code === 11000,
  );
}

/** The revision number of the PDF currently attached to the invoice. */
function currentRevision(invoice: {
  pdfFileId?: unknown;
  pdfRevisions?: Array<{ revision: number; gridFsFileId: unknown }>;
}): number | null {
  const tracked = (invoice.pdfRevisions ?? []).find(
    (r) => String(r.gridFsFileId) === String(invoice.pdfFileId),
  );
  if (tracked) return tracked.revision;
  const revisions = invoice.pdfRevisions ?? [];
  if (revisions.length === 0) return null;
  return revisions.reduce((max, r) => Math.max(max, r.revision), 0);
}

/**
 * The public origin to hang the logo on, or null.
 *
 * Only an https origin is useful: an e-mail client cannot reach
 * http://localhost:3000, and emitting an image it cannot load is worse than
 * emitting none. The template falls back to the company name set in type.
 */
function publicOrigin(): string | null {
  const url = process.env.APP_URL?.trim();
  if (!url) return null;
  return url.startsWith('https://') ? url.replace(/\/+$/, '') : null;
}

export interface SendInvoiceEmailOptions {
  kind: EmailDeliveryKind;
  /** Where to send it. Defaults to the invoice's own snapshot. */
  recipient?: string | null;
  /** Set for the automatic path so the unique index can refuse a repeat. */
  idempotencyKey?: string | null;
  user?: SessionUser | null;
}

/**
 * Send one invoice to one address, and record what happened.
 *
 * Resolves with an outcome in every case this application can foresee. The
 * caller decides what to do with it; neither caller is allowed to let it
 * disturb the invoice.
 */
export async function sendInvoiceEmail(
  invoiceId: string,
  options: SendInvoiceEmailOptions,
): Promise<SendOutcome> {
  assertProductionWritesAllowed('invoice:email');
  await connectToDatabase();

  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new EmailServiceError('Invoice not found.', 404);
  if (invoice.status === 'draft') {
    throw new EmailServiceError('A draft has no issued PDF, so it cannot be e-mailed.', 409);
  }
  if (invoice.deletedAt) {
    throw new EmailServiceError('This invoice has been deleted and cannot be e-mailed.', 409);
  }

  const snapshot = invoice.customerDetails?.email ?? '';
  const requested = options.recipient === undefined ? snapshot : options.recipient;
  const recipient = normaliseRecipient(requested);

  /**
   * No address: nothing happens, and nothing is recorded.
   *
   * This is the ordinary case for most of this business's invoices and it is
   * not a failure, not a warning and not a row in the history. An invoice with
   * no e-mail simply has no delivery, and the UI reads that absence as "no
   * email provided".
   */
  if (!recipient) {
    if (options.kind === 'manual') {
      throw new EmailServiceError(
        'Enter an e-mail address to send this invoice to.',
        422,
      );
    }
    return { outcome: 'skipped', reason: 'no-recipient' };
  }

  const overridden = recipient !== normaliseRecipient(snapshot);

  const company = toCompanyDetails(await getCompanySettings());
  const invoiceNumber = invoice.invoiceNumber ?? 0;
  // What the invoice calls itself -- the same string the attached PDF prints,
  // so the message and the document can never name different invoices.
  const numberLabel = invoiceNumberLabel(invoice) ?? `#${invoiceNumber}`;
  const attachmentFilename = pdfDownloadFilename(numberLabel);
  // The logo travels inside the message, so it needs no public origin and
  // cannot 404. Null when the file cannot be read, and the template then falls
  // back to the company name in type rather than a broken image.
  const logo = await brandLogoAttachment();
  const { subject, html, text } = renderInvoiceEmail({
    invoiceNumberLabel: numberLabel,
    invoiceDateISO: new Date(invoice.invoiceDate).toISOString(),
    customerName: invoice.customerDetails?.name ?? '',
    registrationNumber: invoice.vehicleDetails?.registrationNumber ?? '',
    vehicleModel: invoice.vehicleDetails?.vehicleModel ?? '',
    // Pence integers, straight off the stored invoice. Nothing is recomputed.
    totalAmountPence: invoice.totalAmountPence,
    amountPaidPence: invoice.amountPaidPence,
    balanceDuePence: invoice.balanceDuePence,
    company,
    publicOrigin: publicOrigin(),
    logoSrc: logo ? `cid:${logo.contentId}` : null,
    attachmentFilename,
  } satisfies InvoiceEmailModel);

  // The row is written BEFORE the send, so a crash between the two leaves
  // evidence that an attempt was made rather than a silent gap.
  let delivery;
  try {
    delivery = await EmailDelivery.create({
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber ?? null,
      invoiceNumberFormatted: invoice.invoiceNumberFormatted ?? null,
      customerName: invoice.customerDetails?.name ?? '',
      recipient,
      invoiceEmailSnapshot: snapshot,
      recipientOverridden: overridden,
      subject,
      kind: options.kind,
      status: 'pending',
      pdfRevision: currentRevision(invoice),
      attachmentFilename,
      attemptedAt: new Date(),
      idempotencyKey: options.idempotencyKey ?? null,
      requestedBy: options.user?.id ?? null,
    });
  } catch (err) {
    if (isDuplicateKey(err)) {
      // Another request for the same finalisation got here first. That one is
      // the attempt; this one must not become a second e-mail.
      const existing = await EmailDelivery.findOne({
        idempotencyKey: options.idempotencyKey,
      })
        .select('_id')
        .lean();
      return { outcome: 'duplicate', deliveryId: existing ? String(existing._id) : null };
    }
    throw err;
  }

  const deliveryId = String(delivery._id);

  const markFailed = async (reason: string, retryable: boolean): Promise<SendOutcome> => {
    await EmailDelivery.updateOne(
      { _id: delivery._id },
      { $set: { status: 'failed', failedAt: new Date(), failureReason: reason } },
    ).catch(() => undefined);
    await recordAudit({
      action: 'invoice.email-failed',
      user: options.user ?? undefined,
      invoiceId,
      metadata: { invoiceNumber: invoice.invoiceNumber, kind: options.kind, reason },
    }).catch(() => undefined);
    return { outcome: 'failed', deliveryId, reason, retryable };
  };

  if (!isEmailConfigured()) {
    return markFailed(
      'E-mail is not configured, so the invoice could not be sent. Set RESEND_API_KEY and RESEND_FROM_EMAIL, then send it again.',
      true,
    );
  }

  // The attachment is the stored, issued PDF -- the same bytes the download
  // endpoint serves. Nothing is re-rendered: re-rendering could hand a customer
  // a second, different document carrying the same invoice number.
  let pdf: Buffer;
  try {
    ({ pdf } = await readInvoicePdf({
      publicId: invoice.pdfStorage?.publicId ?? null,
      gridFsFileId: invoice.pdfFileId,
    }));
  } catch {
    return markFailed(
      'The stored PDF for this invoice could not be retrieved, so nothing was sent. Try again shortly.',
      true,
    );
  }

  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return markFailed('The stored file is not a valid PDF, so it was not sent.', false);
  }
  if (pdf.byteLength === 0) {
    return markFailed('The stored PDF is empty, so it was not sent.', false);
  }
  if (pdf.byteLength > MAX_ATTACHMENT_BYTES) {
    return markFailed(
      'The invoice PDF is too large to send by e-mail. Download it and send it manually.',
      false,
    );
  }

  let messageId: string;
  try {
    const result = await sendEmail({
      to: recipient,
      subject,
      html,
      text,
      attachments: [
        { filename: attachmentFilename, content: pdf },
        // Only when the template is actually pointing at it, so a message can
        // never carry an inline part nothing references.
        ...(logo ? [logo] : []),
      ],
    });
    messageId = result.id;
  } catch (err) {
    if (err instanceof EmailTransportError) return markFailed(err.message, err.retryable);
    // An unexpected shape: record that it failed, say nothing about what was
    // in it, and let the invoice stand.
    return markFailed('The invoice could not be sent. Try again shortly.', true);
  }

  await EmailDelivery.updateOne(
    { _id: delivery._id },
    {
      $set: {
        status: 'sent',
        sentAt: new Date(),
        providerMessageId: messageId,
        attachmentBytes: pdf.byteLength,
        failureReason: null,
      },
    },
  );

  await recordAudit({
    action: 'invoice.email-sent',
    user: options.user ?? undefined,
    invoiceId,
    metadata: {
      invoiceNumber: invoice.invoiceNumber,
      kind: options.kind,
      recipientOverridden: overridden,
      attachmentBytes: pdf.byteLength,
    },
  }).catch(() => undefined);

  return { outcome: 'sent', deliveryId, messageId, recipient };
}

/**
 * The automatic send, called once finalisation has fully succeeded.
 *
 * Swallows everything. By the time this runs the invoice has a number, a
 * document and a stored PDF, and the caller has already committed; there is no
 * failure here that should be allowed to surface as a finalisation error, and
 * none that should be allowed to throw back into the transaction's caller.
 * Whatever happened is in the delivery history, where it can be seen and
 * retried.
 */
export async function autoSendInvoiceEmail(
  invoice: {
    _id: unknown;
    invoiceNumber?: number | null;
    finalisedAt?: Date | null;
    customerDetails?: { email?: string | null } | null;
  },
  user: SessionUser,
): Promise<SendOutcome> {
  const recipient = normaliseRecipient(invoice.customerDetails?.email ?? '');
  // Checked here as well as inside, so that an invoice with no address never
  // reaches the service at all: no row, no provider call, no latency.
  if (!recipient) return { outcome: 'skipped', reason: 'no-recipient' };

  try {
    return await sendInvoiceEmail(String(invoice._id), {
      kind: 'automatic',
      recipient,
      idempotencyKey: automaticIdempotencyKey(invoice),
      user,
    });
  } catch {
    return {
      outcome: 'failed',
      deliveryId: null,
      reason: 'The invoice was issued, but the e-mail could not be attempted.',
      retryable: true,
    };
  }
}

/**
 * Apply a verified webhook event to the delivery it names.
 *
 * Idempotent by construction: the event id is pushed onto the delivery with
 * `$ne`, so a replay matches nothing and changes nothing. Statuses only move
 * forward -- a late `sent` event cannot pull a delivery back from `delivered`
 * or from `bounced`, which is the ordering webhooks are least reliable about.
 */
const WEBHOOK_RANK: Record<string, number> = {
  pending: 0,
  sent: 1,
  delayed: 2,
  delivered: 3,
  bounced: 4,
  complained: 5,
  failed: 4,
};

export async function applyEmailEvent(event: {
  id: string;
  type: string;
  messageId: string;
  at: Date;
}): Promise<'applied' | 'duplicate' | 'unmatched' | 'ignored'> {
  const mapped = mapEventType(event.type);
  if (!mapped) return 'ignored';

  await connectToDatabase();
  const delivery = await EmailDelivery.findOne({ providerMessageId: event.messageId });
  if (!delivery) return 'unmatched';
  if ((delivery.processedEventIds ?? []).includes(event.id)) return 'duplicate';

  const set: Record<string, unknown> = {};
  const currentRank = WEBHOOK_RANK[delivery.status] ?? 0;
  if ((WEBHOOK_RANK[mapped.status] ?? 0) >= currentRank) set.status = mapped.status;

  if (mapped.status === 'delivered') set.deliveredAt = event.at;
  if (mapped.status === 'sent' && !delivery.sentAt) set.sentAt = event.at;
  if (mapped.status === 'bounced' || mapped.status === 'failed' || mapped.status === 'complained') {
    set.failedAt = event.at;
    set.failureReason = mapped.reason;
  }

  await EmailDelivery.updateOne(
    { _id: delivery._id },
    { $set: set, $addToSet: { processedEventIds: event.id } },
  );
  return 'applied';
}

/**
 * Resend's event names, mapped to our statuses.
 *
 * Anything not on this list is ignored rather than guessed at: an unknown event
 * must never be allowed to move an invoice's delivery status, and new provider
 * events appear without warning.
 */
export function mapEventType(
  type: string,
): { status: 'sent' | 'delivered' | 'delayed' | 'bounced' | 'failed' | 'complained'; reason: string | null } | null {
  switch (type) {
    case 'email.sent':
      return { status: 'sent', reason: null };
    case 'email.delivered':
      return { status: 'delivered', reason: null };
    case 'email.delivery_delayed':
      return { status: 'delayed', reason: 'The receiving server has delayed delivery.' };
    case 'email.bounced':
      return { status: 'bounced', reason: 'The address rejected the message.' };
    case 'email.failed':
      return { status: 'failed', reason: 'The e-mail service could not deliver the message.' };
    case 'email.complained':
      return { status: 'complained', reason: 'The recipient marked the message as spam.' };
    default:
      return null;
  }
}
