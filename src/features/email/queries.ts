import 'server-only';
import { Types } from 'mongoose';
import type { FilterQuery } from 'mongoose';
import { connectToDatabase } from '@/lib/db';
import {
  EmailDelivery,
  EMAIL_STATUS_LABELS,
  EMAIL_KIND_LABELS,
  CUSTOMER_EMAIL_KINDS,
  type EmailDeliveryStatus,
  type EmailDeliveryKind,
  type EmailDeliveryDoc,
} from '@/models/EmailDelivery';
import type { z } from 'zod';
import type { emailQuerySchema } from '@/lib/validation';
import { Invoice } from '@/models/Invoice';
import { User } from '@/models/User';
import { invoiceNumberLabel } from '@/features/invoice/invoice-number';

/**
 * Reading the delivery history.
 *
 * Everything here is counted from the EmailDelivery collection and nothing is
 * inferred. In particular, an invoice with no e-mail address has no row, and an
 * absent row is NOT a failed delivery: it is an invoice that was never meant to
 * be e-mailed. Counting those as failures would put a large and permanent red
 * number on the dashboard of a business that mostly hands invoices over at the
 * roadside, which would make the figure useless and then ignored.
 */

export interface DeliveryRow {
  id: string;
  /** Empty string on an administrator's test, which has no invoice. */
  invoiceId: string;
  invoiceNumber: number | null;
  /** '15-12-26-1035', '#1024', or null. What the row prints. */
  invoiceNumberLabel: string | null;
  customerName: string;
  recipient: string;
  invoiceEmailSnapshot: string;
  recipientOverridden: boolean;
  subject: string;
  kind: EmailDeliveryKind;
  kindLabel: string;
  isTest: boolean;
  status: EmailDeliveryStatus;
  statusLabel: string;
  attemptedAtISO: string;
  sentAtISO: string | null;
  deliveredAtISO: string | null;
  failureReason: string | null;
  pdfRevision: number | null;
  attachmentFilename: string;
}

type RawDelivery = {
  _id: unknown;
  invoiceId: unknown;
  invoiceNumber?: number | null;
  invoiceNumberFormatted?: string | null;
  customerName?: string;
  recipient: string;
  invoiceEmailSnapshot?: string;
  recipientOverridden?: boolean;
  subject: string;
  kind: string;
  status: string;
  attemptedAt: Date;
  sentAt?: Date | null;
  deliveredAt?: Date | null;
  failureReason?: string | null;
  pdfRevision?: number | null;
  attachmentFilename?: string;
};

function toRow(d: RawDelivery): DeliveryRow {
  const status = d.status as EmailDeliveryStatus;
  const kind = d.kind as EmailDeliveryKind;
  return {
    id: String(d._id),
    invoiceId: d.invoiceId ? String(d.invoiceId) : '',
    invoiceNumber: d.invoiceNumber ?? null,
    invoiceNumberLabel: invoiceNumberLabel(d),
    customerName: d.customerName ?? '',
    recipient: d.recipient,
    invoiceEmailSnapshot: d.invoiceEmailSnapshot ?? '',
    recipientOverridden: Boolean(d.recipientOverridden),
    subject: d.subject,
    kind,
    kindLabel: EMAIL_KIND_LABELS[kind] ?? kind,
    isTest: kind === 'admin-test',
    status,
    statusLabel: EMAIL_STATUS_LABELS[status] ?? status,
    attemptedAtISO: new Date(d.attemptedAt).toISOString(),
    sentAtISO: d.sentAt ? new Date(d.sentAt).toISOString() : null,
    deliveredAtISO: d.deliveredAt ? new Date(d.deliveredAt).toISOString() : null,
    failureReason: d.failureReason ?? null,
    pdfRevision: d.pdfRevision ?? null,
    attachmentFilename: d.attachmentFilename ?? '',
  };
}

/** Every attempt for one invoice, newest first. */
export async function invoiceDeliveries(invoiceId: string, limit = 25): Promise<DeliveryRow[]> {
  await connectToDatabase();
  const docs = await EmailDelivery.find({
    invoiceId: new Types.ObjectId(invoiceId),
    // An administrator's test of the system is not part of an invoice's
    // delivery history, even when it borrowed that invoice's PDF.
    kind: { $in: CUSTOMER_EMAIL_KINDS },
  })
    .sort({ attemptedAt: -1, _id: -1 })
    .limit(limit)
    .lean();
  return (docs as unknown as RawDelivery[]).map(toRow);
}

/**
 * The newest attempt for each of several invoices, in one query.
 *
 * Used by the history table, which would otherwise issue a query per row. The
 * sort runs before the group so `$first` is genuinely the latest attempt.
 */
export async function latestDeliveryByInvoice(
  invoiceIds: string[],
): Promise<Map<string, DeliveryRow>> {
  if (invoiceIds.length === 0) return new Map();
  await connectToDatabase();

  const ids = invoiceIds.map((id) => new Types.ObjectId(id));
  const docs = await EmailDelivery.aggregate<{ _id: unknown; latest: RawDelivery }>([
    { $match: { invoiceId: { $in: ids }, kind: { $in: CUSTOMER_EMAIL_KINDS } } },
    { $sort: { attemptedAt: -1, _id: -1 } },
    { $group: { _id: '$invoiceId', latest: { $first: '$$ROOT' } } },
  ]);

  const out = new Map<string, DeliveryRow>();
  for (const doc of docs) out.set(String(doc._id), toRow(doc.latest));
  return out;
}

export interface TestEmailStats {
  submitted: number;
  delivered: number;
  failed: number;
  total: number;
}

export interface EmailStats {
  /** Attempts that reached the provider: sent, delivered, delayed. */
  submitted: number;
  delivered: number;
  failed: number;
  /**
   * Counted on its own, NOT inside `failed`.
   *
   * A bounce and a send failure are different problems with different fixes: a
   * send failure means we could not hand the message over, a bounce means we
   * handed it over and the address does not exist. Folding them together would
   * also double-count them, because the Email Center shows a card for each.
   */
  bounced: number;
  pending: number;
  total: number;
  /**
   * The administrator's own tests, counted separately and never added into the
   * figures above. A test e-mail says nothing about whether customers are
   * receiving their invoices, so letting it move those numbers would make the
   * page lie in the one direction that matters.
   */
  test: TestEmailStats;
}

/**
 * The dashboard's four figures, from one pass over the collection.
 *
 * `submitted` counts attempts the provider accepted, which is a superset of
 * `delivered`: an attempt that has been accepted but not yet confirmed is still
 * submitted. They are deliberately not made to add up to `total` -- a figure
 * that is forced to reconcile ends up lying about one of its parts.
 */
export async function emailStats(): Promise<EmailStats> {
  await connectToDatabase();
  /**
   * One pass, grouped by kind AND status, then split here.
   *
   * Two queries would be two chances for the customer figures and the test
   * figures to be counted at different moments, which on a busy afternoon shows
   * as a page whose parts disagree.
   */
  const rows = await EmailDelivery.aggregate<{ _id: { kind: string; status: string }; count: number }>([
    { $group: { _id: { kind: '$kind', status: '$status' }, count: { $sum: 1 } } },
  ]);

  const customer = new Map<string, number>();
  const test = new Map<string, number>();
  for (const row of rows) {
    const bucket = row._id.kind === 'admin-test' ? test : customer;
    bucket.set(row._id.status, (bucket.get(row._id.status) ?? 0) + row.count);
  }
  const n = (by: Map<string, number>, status: string) => by.get(status) ?? 0;
  const sum = (by: Map<string, number>) => [...by.values()].reduce((a, c) => a + c, 0);

  return {
    submitted: n(customer, 'sent') + n(customer, 'delivered') + n(customer, 'delayed'),
    delivered: n(customer, 'delivered'),
    failed: n(customer, 'failed') + n(customer, 'complained'),
    bounced: n(customer, 'bounced'),
    pending: n(customer, 'pending'),
    total: sum(customer),
    test: {
      submitted: n(test, 'sent') + n(test, 'delivered') + n(test, 'delayed'),
      delivered: n(test, 'delivered'),
      failed: n(test, 'failed') + n(test, 'bounced') + n(test, 'complained'),
      total: sum(test),
    },
  };
}

export interface EmailActivityRow {
  id: string;
  invoiceId: string;
  invoiceNumber: number | null;
  /** '15-12-26-1035', '#1024', or null. What the panel prints. */
  invoiceNumberLabel: string | null;
  recipient: string;
  status: EmailDeliveryStatus;
  statusLabel: string;
  kind: EmailDeliveryKind;
  kindLabel: string;
  isTest: boolean;
  atISO: string;
}

/** The most recent attempts across all invoices, for the dashboard panel. */
export async function recentEmailActivity(limit = 6): Promise<EmailActivityRow[]> {
  await connectToDatabase();
  const docs = await EmailDelivery.find({})
    .sort({ attemptedAt: -1, _id: -1 })
    .limit(limit)
    .select('invoiceId invoiceNumber invoiceNumberFormatted recipient status kind attemptedAt')
    .lean();

  return (docs as unknown as RawDelivery[]).map((d) => {
    const status = d.status as EmailDeliveryStatus;
    const kind = d.kind as EmailDeliveryKind;
    return {
      id: String(d._id),
      invoiceId: d.invoiceId ? String(d.invoiceId) : '',
      invoiceNumber: d.invoiceNumber ?? null,
      invoiceNumberLabel: invoiceNumberLabel(d),
      recipient: d.recipient,
      status,
      statusLabel: EMAIL_STATUS_LABELS[status] ?? status,
      kind,
      kindLabel: EMAIL_KIND_LABELS[kind] ?? kind,
      isTest: kind === 'admin-test',
      atISO: new Date(d.attemptedAt).toISOString(),
    };
  });
}

export type EmailQuery = z.infer<typeof emailQuerySchema>;

/** Escape a user string so it cannot act as a regular expression. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build the Mongo filter for the Email Center.
 *
 * The same discipline as `buildInvoiceFilter`: every value in the returned
 * filter is constructed here, and any user text is escaped before it becomes a
 * regex, so a search term can neither turn into an operator nor into a pattern
 * that pins the CPU.
 *
 * Search runs against the lowercased mirror `searchCustomerName` and against
 * `recipient`, which the schema stores lowercased, rather than with
 * `$options: 'i'`: a case-insensitive regex cannot use an index, so it would
 * turn every keystroke into a collection scan.
 */
export function buildEmailFilter(query: EmailQuery): FilterQuery<EmailDeliveryDoc> {
  const filter: FilterQuery<EmailDeliveryDoc> = {};

  if (query.status !== 'all') filter.status = query.status;
  if (query.kind !== 'all') filter.kind = query.kind;

  const search = query.search?.trim();
  if (search) {
    const safe = escapeRegex(search.toLowerCase());
    const asNumber = Number(search.replace(/^#/, ''));
    const or: FilterQuery<EmailDeliveryDoc>[] = [
      { searchCustomerName: { $regex: safe } },
      // `recipient` is stored lowercased by the schema, so the lowercased
      // search term matches it directly and no second mirror field is needed.
      { recipient: { $regex: safe } },
      /**
       * The issued identifier, as text, exactly as the invoice history
       * searches it: the whole number, the sequence alone, or the day's
       * date all match, because each is a substring of what is stored.
       */
      { invoiceNumberFormatted: { $regex: safe } },
    ];
    if (Number.isInteger(asNumber) && asNumber > 0) or.push({ invoiceNumber: asNumber });
    filter.$or = or;
  }

  // The date range is on `attemptedAt`, the moment we tried -- not on the
  // delivery confirmation, which may never arrive. Filtering on a timestamp
  // that can stay null would silently drop rows the user can plainly see.
  const range: Record<string, Date> = {};
  if (query.from) range.$gte = new Date(`${query.from}T00:00:00.000Z`);
  if (query.to) range.$lte = new Date(`${query.to}T23:59:59.999Z`);
  if (Object.keys(range).length) filter.attemptedAt = range;

  return filter;
}

export interface EmailPage {
  rows: DeliveryRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/**
 * One page of delivery history, filtered and counted on the server.
 *
 * The sort ends with `_id` so paging is stable: two attempts written in the
 * same millisecond -- which happens, because finalising several invoices in a
 * batch writes several rows at once -- would otherwise be free to swap places
 * between page 1 and page 2, and a row would then appear twice or not at all.
 */
export async function listEmailDeliveries(query: EmailQuery): Promise<EmailPage> {
  await connectToDatabase();

  const filter = buildEmailFilter(query);
  const pageSize = query.pageSize;

  const total = await EmailDelivery.countDocuments(filter);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  // A filter change can leave the caller on a page that no longer exists. Clamp
  // rather than return an empty table, which reads as "no results" and sends
  // the user looking for a filter they never set.
  const page = Math.min(query.page, pageCount);

  const docs = await EmailDelivery.find(filter)
    .sort({ attemptedAt: -1, _id: -1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .lean();

  return {
    rows: (docs as unknown as RawDelivery[]).map(toRow),
    total,
    page,
    pageSize,
    pageCount,
  };
}

export interface DeliveryDetail extends DeliveryRow {
  providerMessageId: string | null;
  attemptCount: number;
  requestedByName: string | null;
  attachmentBytes: number | null;
  /** The invoice's customer, read live -- for the detail panel's contact block. */
  customerPhone: string;
  customerAddress: string;
  registrationNumber: string;
  /** Earlier attempts on the same invoice, newest first, excluding this one. */
  previousAttempts: DeliveryRow[];
}

/**
 * One delivery, with enough context to explain itself.
 *
 * The customer block comes from the invoice's own snapshot, not from the
 * Customer record: this panel documents what was sent, and a customer who has
 * since changed their name or number must not retroactively change the history
 * of a message already delivered.
 */
export async function deliveryDetail(id: string): Promise<DeliveryDetail | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  await connectToDatabase();

  const doc = (await EmailDelivery.findById(id).lean()) as unknown as
    | (RawDelivery & {
        providerMessageId?: string | null;
        attemptCount?: number;
        attachmentBytes?: number | null;
        requestedBy?: unknown;
      })
    | null;
  if (!doc) return null;

  const [invoice, siblings, requester] = await Promise.all([
    Invoice.findById(doc.invoiceId)
      .select('customerDetails vehicleDetails')
      .lean() as Promise<{
        customerDetails?: { phone?: string; address?: string };
        vehicleDetails?: { registrationNumber?: string };
      } | null>,
    EmailDelivery.find({ invoiceId: doc.invoiceId, _id: { $ne: doc._id } })
      .sort({ attemptedAt: -1, _id: -1 })
      .limit(20)
      .lean(),
    doc.requestedBy
      ? (User.findById(doc.requestedBy).select('name').lean() as Promise<{ name?: string } | null>)
      : Promise.resolve(null),
  ]);

  return {
    ...toRow(doc),
    providerMessageId: doc.providerMessageId ?? null,
    attemptCount: doc.attemptCount ?? 1,
    requestedByName: requester?.name ?? null,
    attachmentBytes: doc.attachmentBytes ?? null,
    customerPhone: invoice?.customerDetails?.phone ?? '',
    customerAddress: invoice?.customerDetails?.address ?? '',
    registrationNumber: invoice?.vehicleDetails?.registrationNumber ?? '',
    previousAttempts: (siblings as unknown as RawDelivery[]).map(toRow),
  };
}
