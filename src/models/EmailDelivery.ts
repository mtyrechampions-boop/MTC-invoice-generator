import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';
import { EMAIL_DELIVERY_STATUSES, EMAIL_DELIVERY_KINDS } from '@/lib/email/status';

/**
 * One attempt to e-mail one invoice to one address.
 *
 * APPEND-ONLY, LIKE THE PDF REVISIONS BESIDE IT
 * =============================================
 *
 * A row is created when an attempt STARTS and is then updated in place as that
 * same attempt progresses -- pending to sent, sent to delivered or bounced. A
 * second attempt never touches the first one's row. So "has this invoice been
 * e-mailed?" is answered by reading the history rather than by a flag on the
 * invoice that the last writer wins, and a resend can never erase the evidence
 * that an earlier send failed, or that it succeeded to a different address.
 *
 * WHY THE RECIPIENT IS STORED HERE AND NOT ONLY ON THE INVOICE
 *
 * A finalised invoice is immutable, and its customerDetails.email is part of
 * what was frozen. But an authorised user may need to send a copy somewhere
 * else -- the customer's accounts department, a fleet manager, an address
 * typed wrong the first time. That override is a fact about the DELIVERY, so it
 * is recorded on the delivery. `recipient` is where this attempt actually went;
 * `invoiceEmailSnapshot` is what the invoice said at the time. When they
 * differ, both are visible, and the invoice itself is untouched.
 *
 * WHAT IS DELIBERATELY NOT HERE
 *
 * No API key, no webhook secret, no copy of the PDF. The attachment is read
 * from the existing store at send time and not kept: a second copy of a
 * customer's invoice in a second collection is a second thing to secure, to
 * back up and to delete, for no benefit.
 */

/**
 * The statuses, in the order an attempt moves through them.
 *
 * Defined in src/lib/email/status.ts, which imports nothing, and re-exported
 * here so existing callers are unaffected. They are kept out of this file
 * because a client component needs the labels, and importing any value from a
 * Mongoose model puts Mongoose in the browser bundle -- see the note there.
 *
 * `sent` and `delivered` are two different claims and the difference matters.
 * Resend returning 200 means Resend has ACCEPTED the message, not that anybody
 * received it: the receiving server may still bounce it minutes later. So the
 * API response can only ever produce `sent`. `delivered` is written by a
 * verified webhook event and by nothing else, which is the whole reason the
 * webhook exists. Telling a user an invoice was delivered when it bounced is
 * worse than telling them nothing.
 */
export {
  CUSTOMER_EMAIL_KINDS,
  EMAIL_KIND_LABELS,
  EMAIL_DELIVERY_STATUSES,
  EMAIL_DELIVERY_KINDS,
  EMAIL_SUCCESS_STATUSES,
  EMAIL_FAILURE_STATUSES,
  EMAIL_STATUS_LABELS,
} from '@/lib/email/status';
export type { EmailDeliveryStatus, EmailDeliveryKind } from '@/lib/email/status';
const emailDeliverySchema = new Schema(
  {
    /**
     * The invoice this attempt was about, or null.
     *
     * Null ONLY for an administrator's test of the e-mail system, which renders
     * the template from fictional figures and has no invoice to point at. It is
     * not optional in the sense that an invoice e-mail may omit it: the service
     * refuses to write an 'automatic' or 'manual' row without one, so the
     * nullability buys the test path its own shape without loosening the path
     * that matters.
     */
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null, index: true },

    /**
     * The invoice number as it stood when the attempt was made.
     *
     * Snapshotted so the history reads correctly without a join, and so a row
     * still names its invoice if the invoice is later soft-deleted. Null only
     * in the impossible case of a draft reaching here; the service refuses it.
     */
    invoiceNumber: { type: Number, default: null },

    /**
     * The same number in the form it was issued as, e.g. '15-12-26-1035'.
     *
     * Snapshotted beside the sequence for the reason the sequence itself is:
     * so a row names its invoice without a join and still names it after the
     * invoice is soft-deleted. Null on every attempt recorded before the
     * format existed, and on an attempt against an invoice issued before it --
     * and the Email Center then shows '#1024', which is what that row's
     * message actually said.
     */
    invoiceNumberFormatted: { type: String, default: null, trim: true, maxlength: 32 },

    /** Where this attempt was actually addressed. */
    recipient: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },

    /**
     * The customer's name as the invoice carried it, snapshotted for the same
     * reason the invoice number is: so the Email Center can list and SEARCH
     * this row without joining to the invoice for every page of results, and
     * so a row still names its customer if the invoice is later soft-deleted.
     */
    customerName: { type: String, default: '', trim: true, maxlength: 200 },

    /**
     * Lowercased mirror of the name, for case-insensitive search without a
     * case-insensitive regex -- the same device the invoice history uses, and
     * for the same reason: `$options: 'i'` cannot use an index, so it turns
     * every search into a collection scan.
     */
    searchCustomerName: { type: String, default: '', index: true },

    /** What the invoice's own snapshot said at the time, for comparison. */
    invoiceEmailSnapshot: { type: String, default: '', trim: true, lowercase: true, maxlength: 254 },

    /** True when `recipient` was typed by a user instead of taken from the invoice. */
    recipientOverridden: { type: Boolean, default: false },

    subject: { type: String, required: true, maxlength: 300 },
    kind: { type: String, required: true, enum: EMAIL_DELIVERY_KINDS },
    status: {
      type: String,
      required: true,
      enum: EMAIL_DELIVERY_STATUSES,
      default: 'pending',
      index: true,
    },

    /**
     * Resend's id for the message, and the only key a webhook can be matched
     * on. Null while an attempt is pending and on an attempt that never
     * reached Resend at all.
     */
    providerMessageId: { type: String, default: null, index: true },

    /** Which PDF revision was attached, so a resend can be told from a reprint. */
    pdfRevision: { type: Number, default: null },
    attachmentFilename: { type: String, default: '' },
    attachmentBytes: { type: Number, default: 0 },

    attemptedAt: { type: Date, required: true, default: () => new Date() },
    /** When Resend accepted it. */
    sentAt: { type: Date, default: null },
    /** When a verified delivery event confirmed it. Never set from an API reply. */
    deliveredAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },

    /**
     * A safe, human-readable reason. Written by the service from a small set of
     * known cases, never from a raw exception: a provider error can carry a URL
     * with a key in it, and this string is shown in the browser.
     */
    failureReason: { type: String, default: null, maxlength: 500 },

    /** How many times this row has been attempted. Always 1 today; resends make new rows. */
    attemptCount: { type: Number, required: true, default: 1, min: 1 },

    /**
     * The key that makes automatic sending exactly-once.
     *
     * Unique where present. An automatic attempt uses a key derived from the
     * invoice and its finalisation, so a double-clicked Finalise, a retried
     * request or a browser that resubmits produces the same key and the second
     * insert is rejected by the database rather than by a check that two
     * concurrent requests can both pass. Manual sends deliberately have no key:
     * a person pressing Resend means it.
     */
    idempotencyKey: { type: String, default: null },

    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    /** Verified webhook events already applied, so a replay changes nothing. */
    processedEventIds: { type: [String], default: [] },
  },
  { timestamps: true, collection: 'emaildeliveries' },
);

/**
 * The search mirror is derived, never supplied.
 *
 * A caller that set it by hand could put anything in it, and the first time
 * the two disagreed a row would silently stop being findable. Deriving it on
 * save means the only way to change it is to change the name it mirrors.
 */
emailDeliverySchema.pre('save', function mirrorSearchFields(next) {
  this.searchCustomerName = (this.customerName ?? '').trim().toLowerCase();
  next();
});

emailDeliverySchema.index({ invoiceId: 1, attemptedAt: -1 }, { name: 'delivery_invoice_time' });
emailDeliverySchema.index({ attemptedAt: -1 }, { name: 'delivery_time' });
// The Email Center searches by recipient. The address is already stored
// lowercased, so an exact or prefix search uses this index rather than reading
// the collection.
emailDeliverySchema.index({ recipient: 1 }, { name: 'delivery_recipient' });
// Every customer figure is "this kind, newest first", and every test figure is
// the same query with the other kinds. Without this index both read the whole
// collection.
emailDeliverySchema.index({ kind: 1, attemptedAt: -1 }, { name: 'delivery_kind_time' });
emailDeliverySchema.index(
  { idempotencyKey: 1 },
  {
    unique: true,
    name: 'uniq_delivery_idempotency',
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);

export type EmailDeliveryDoc = InferSchemaType<typeof emailDeliverySchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const EmailDelivery: Model<EmailDeliveryDoc> =
  (models.EmailDelivery as Model<EmailDeliveryDoc>) ??
  model<EmailDeliveryDoc>('EmailDelivery', emailDeliverySchema);
