import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

export type InvoiceStatus = 'draft' | 'finalised' | 'void';
export const INVOICE_STATUSES: InvoiceStatus[] = ['draft', 'finalised', 'void'];

/**
 * A frozen copy of the company details as they stood when the invoice was
 * finalised. Settings changes never alter an issued invoice.
 */
const companySnapshotSchema = new Schema(
  {
    companyName: { type: String, required: true },
    companyRegistration: { type: String, required: true },
    /**
     * The company VAT registration number, as it stood when the invoice was
     * issued.
     *
     * Optional, with no default, and deliberately so on both counts.
     *
     * Not required, because a business that is not VAT registered has none and
     * the letterhead omits the line rather than printing a label with nothing
     * after it. No default, because Mongoose fills a missing path in on
     * hydration: give this one today's number and every invoice issued before
     * the field existed would silently acquire a VAT number it never carried --
     * on a document that has already gone to a customer and into their records.
     * Absent stays absent, and toCompanyDetails reads it as empty.
     *
     * It has to be declared here at all because the schema is strict: the
     * snapshot handed to Mongoose at finalisation does carry the number, and a
     * path that is not declared is dropped on the way to the database. Without
     * this line the number showed on the draft preview, which renders from live
     * settings, and then vanished from the issued PDF, which renders from this
     * snapshot.
     */
    vatNumber: { type: String, trim: true, maxlength: 40 },
    accountName: { type: String, required: true },
    sortCode: { type: String, required: true },
    accountNumber: { type: String, required: true },
    phoneNumber: { type: String, required: true },
    website: { type: String, required: true },
    email: { type: String, required: true },
    footerSafetyNotice: { type: String, required: true },
    footerPromoLine: { type: String, required: true },
    footerAddressLine: { type: String, required: true },
    logoPath: { type: String, required: true },
    watermarkPath: { type: String, required: true },
  },
  { _id: false },
);

const itemSchema = new Schema(
  {
    partNumber: { type: String, default: '', trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 400 },
    /** Canonical decimal string, e.g. "2" or "1.5". Stored as a string to stay exact. */
    quantity: { type: String, required: true, default: '0' },
    pricePence: { type: Number, required: true, default: 0, min: 0 },
    valuePence: { type: Number, required: true, default: 0, min: 0 },
    grossPence: { type: Number, required: true, default: 0, min: 0 },
    /**
     * The VAT rate applied to this line, in basis points, and the VAT it
     * produced.
     *
     * Defaulted to 0 rather than required, so that every line stored before VAT
     * existed still loads: a pre-VAT invoice had no VAT, and 0/0 is the truth
     * about it, not a placeholder. New lines always write both.
     */
    vatRateBasisPoints: { type: Number, default: 0, min: 0, max: 10_000 },
    vatPence: { type: Number, default: 0 },
  },
  { _id: false },
);

const invoiceSchema = new Schema(
  {
    /**
     * Null while the invoice is a draft. Allocated atomically at finalisation and
     * never reused, including when an invoice is later voided.
     */
    invoiceNumber: { type: Number, default: null, min: 1 },

    /**
     * The number as it was issued to the customer: DD-MM-YY-SEQUENCE, e.g.
     * '15-12-26-1035'.
     *
     * Written once, in the same save that allocates invoiceNumber, from the
     * sequence above and the instant of allocation in business time. Never
     * recomputed: an invoice that has gone to a customer keeps the identifier
     * it went out with, whatever the formatting code does afterwards.
     *
     * Null on every invoice issued before the format existed, and on every
     * draft. No default and nothing backfilled, for the same reason the VAT
     * snapshot has none -- a default would hand a formatted number, built from
     * today, to invoices that were never issued with one. Absent stays absent,
     * and invoiceNumberLabel reads it as '#1024'.
     */
    invoiceNumberFormatted: { type: String, default: null, trim: true, maxlength: 32 },
    invoiceDate: { type: Date, required: true },
    status: { type: String, required: true, enum: INVOICE_STATUSES, default: 'draft', index: true },

    companyDetailsSnapshot: { type: companySnapshotSchema, default: null },

    vehicleDetails: {
      registrationNumber: { type: String, default: '', trim: true, maxlength: 20 },
      vehicleModel: { type: String, default: '', trim: true, maxlength: 120 },
      colour: { type: String, default: '', trim: true, maxlength: 60 },
    },

    customerDetails: {
      name: { type: String, default: '', trim: true, maxlength: 200 },
      address: { type: String, default: '', trim: true, maxlength: 600 },
      /**
       * Where this invoice was sent, snapshotted like the name and address.
       *
       * Optional in every sense: an invoice may be issued with no e-mail at
       * all, and the great majority historically were. It defaults to the
       * empty string rather than null so that every reader -- the detail
       * page, the history row, the delivery service -- has one falsy value to
       * test and no null check to forget.
       *
       * It is a SNAPSHOT. Changing the saved customer record afterwards does
       * not change where an invoice that has already gone out was addressed,
       * and a manual resend to a different address does not rewrite it
       * either: that recipient is recorded on the delivery, not here. An
       * issued invoice is immutable, and this field is part of what is frozen.
       *
       * It is NOT printed on the PDF. The document a customer receives is
       * unchanged by this feature, so no revision, no regeneration and no
       * migration follows from adding it.
       */
      email: { type: String, default: '', trim: true, lowercase: true, maxlength: 254 },
    },

    /**
     * The saved customer and vehicle this invoice was prepared from, when one
     * was chosen.
     *
     * FOR NAVIGATION AND REPORTING ONLY. Nothing that renders an invoice may
     * read through these -- not the preview, not the PDF, not a reprint. The
     * details above are what was agreed and what was sent, and they stay that
     * way however the customer record changes afterwards. Dereferencing these
     * at render time would quietly rewrite documents that are already in a
     * customer's accounts, which is the one thing this application may not do.
     *
     * Null on every invoice issued before this existed, and on every invoice
     * typed in freehand, which stays a first-class way to work. Nothing is
     * backfilled and no migration is required: a null here simply means the
     * invoice is not linked, and every reader already copes with that.
     */
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    vehicleId: { type: Schema.Types.ObjectId, ref: 'Vehicle', default: null },

    items: { type: [itemSchema], default: [] },

    totalAmountPence: { type: Number, required: true, default: 0 },
    totalValuePence: { type: Number, required: true, default: 0 },
    totalTaxPence: { type: Number, required: true, default: 0 },
    /**
     * Sum of the per-line VAT. Equal to totalTaxPence for every rule that
     * derives Gross, and recorded separately so a VAT return can be produced
     * from the line figures that were actually printed.
     */
    totalVatPence: { type: Number, default: 0 },
    amountPaidPence: { type: Number, required: true, default: 0, min: 0 },
    balanceDuePence: { type: Number, required: true, default: 0 },

    /** Which rule produced the figures above, and with which engine build. */
    calculationRuleId: { type: String, required: true, default: 'gross-equals-value' },
    calculationVatRateBasisPoints: { type: Number, required: true, default: 0 },
    calculationVersion: { type: Number, required: true, default: 1 },

    /**
     * GridFS file id of the issued PDF. Present on every finalised invoice,
     * including those issued before Cloudinary was introduced -- this is the
     * copy that lives in the same database as the invoice itself, and it is
     * what download falls back to.
     */
    pdfFileId: { type: Schema.Types.ObjectId, default: null },
    pdfGeneratedAt: { type: Date, default: null },

    /**
     * The primary store: the same PDF held by Cloudinary, with the figures from
     * the compression pass that produced it.
     *
     * Null on an invoice issued before this existed, and on one issued while
     * Cloudinary was unreachable. Nothing is backfilled and nothing is
     * migrated; readers fall back to pdfFileId, so an older invoice downloads
     * exactly like a new one.
     *
     * compressionStatus is recorded honestly: 'no-reduction' when optimisation
     * made the file no smaller and the original was kept, 'failed' when the
     * pass itself could not run. Neither stops an invoice being issued.
     */
    pdfStorage: {
      type: new Schema(
        {
          /**
           * Where the PDF is. 'database' is a real answer, not a failure: with
           * no Cloudinary account configured the document is still stored, and
           * the sizes below are still worth recording. Keeping one shape for
           * both means the invoice page has one thing to read.
           */
          provider: { type: String, required: true, enum: ['cloudinary', 'database'] },
          secureUrl: { type: String, default: null },
          publicId: { type: String, default: null },
          resourceType: { type: String, required: true, default: 'raw' },
          format: { type: String, required: true, default: 'pdf', enum: ['pdf'] },

          /** Bytes as Chromium rendered it, before the optimisation pass. */
          originalSize: { type: Number, required: true, min: 0 },
          /** Bytes actually stored. Equals originalSize when nothing was saved. */
          compressedSize: { type: Number, required: true, min: 0 },
          compressionSavedBytes: { type: Number, required: true, default: 0, min: 0 },
          compressionPercentage: { type: Number, required: true, default: 0, min: 0 },
          compressionStatus: {
            type: String,
            required: true,
            enum: ['compressed', 'no-reduction', 'failed', 'skipped'],
          },

          /** Cloudinary's MD5 of the stored bytes, checked against ours on upload. */
          etag: { type: String, default: null },
          uploadedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },

    /**
     * Append-only audit of every PDF revision generated or regenerated for this
     * invoice, retaining GridFS and Cloudinary references for historical traceability.
     */
    pdfRevisions: {
      type: [
        new Schema(
          {
            revision: { type: Number, required: true, min: 1 },
            gridFsFileId: { type: Schema.Types.ObjectId, required: true },
            cloudinaryPublicId: { type: String, default: null },
            generatedAt: { type: Date, required: true },
            generatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
            invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
      validate: {
        validator(revisions: Array<{ revision: number }>) {
          const seen = new Set<number>();
          for (const r of revisions) {
            if (seen.has(r.revision)) return false;
            seen.add(r.revision);
          }
          return true;
        },
        message: 'Duplicate PDF revision numbers are not permitted on a single invoice.',
      },
    },

    /**
     * Why the primary store does not hold this invoice, when it does not.
     * Kept so an administrator can see which invoices need pushing up after an
     * outage, rather than having to infer it from a null.
     */
    pdfStorageError: { type: String, default: null, maxlength: 500 },

    /**
     * Deletion state for an issued invoice.
     *
     * Issued invoices are soft-deleted, never removed. An invoice number has
     * been given to a customer and may appear in their accounts, in a bank
     * statement and in HMRC records; destroying the only copy of it to tidy up a
     * list is not a trade a business should be able to make by clicking a
     * button. So a deleted invoice disappears from the history and stays in the
     * database, with its audit trail, recoverable by a superadmin.
     *
     * The number it consumed is never released. See InvoiceCounter.
     */
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletionReason: { type: String, default: null, maxlength: 500 },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    finalisedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    finalisedAt: { type: Date, default: null },

    /** Void-and-reissue trail. */
    voidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    voidedAt: { type: Date, default: null },
    voidReason: { type: String, default: null, maxlength: 500 },
    replacedByInvoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },
    duplicatedFromInvoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },

    /** Lowercased mirrors used for case-insensitive search without regex scans. */
    searchCustomerName: { type: String, default: '', index: true },
    searchRegistration: { type: String, default: '', index: true },
  },
  { timestamps: true, collection: 'invoices' },
);

// A finalised invoice number must be unique. The partial filter lets every draft
// keep invoiceNumber: null without colliding.
invoiceSchema.index(
  { invoiceNumber: 1 },
  {
    unique: true,
    name: 'uniq_invoice_number',
    partialFilterExpression: { invoiceNumber: { $type: 'number' } },
  },
);
// The issued identifier is unique too. Redundant in arithmetic -- the sequence
// it ends in is already unique above -- and kept because this is the string the
// business and the customer call the invoice by, and the cheapest honest proof
// that no two invoices can answer to it is the database refusing the second
// one. Partial, so drafts and pre-format invoices share a null without
// colliding.
invoiceSchema.index(
  { invoiceNumberFormatted: 1 },
  {
    unique: true,
    name: 'uniq_invoice_number_formatted',
    partialFilterExpression: { invoiceNumberFormatted: { $type: 'string' } },
  },
);
invoiceSchema.index({ invoiceDate: -1 }, { name: 'invoice_date' });
invoiceSchema.index({ createdAt: -1 }, { name: 'created_at' });
invoiceSchema.index({ status: 1, invoiceDate: -1 }, { name: 'status_date' });
invoiceSchema.index({ createdBy: 1, status: 1 }, { name: 'creator_status' });
// Sparse: the great majority of invoices carry no reference, and an index entry
// per null would be a large index that answers no question anyone asks.
invoiceSchema.index(
  { customerId: 1, invoiceDate: -1 },
  { name: 'customer_invoices', sparse: true },
);
invoiceSchema.index({ vehicleId: 1, invoiceDate: -1 }, { name: 'vehicle_invoices', sparse: true });
invoiceSchema.index({ 'pdfRevisions.gridFsFileId': 1 }, { name: 'pdf_revision_file' });
invoiceSchema.index(
  { searchCustomerName: 'text', searchRegistration: 'text' },
  { name: 'text_search', weights: { searchCustomerName: 2, searchRegistration: 3 } },
);

invoiceSchema.pre('save', function syncSearchMirrors(next) {
  this.searchCustomerName = (this.customerDetails?.name ?? '').toLowerCase();
  this.searchRegistration = (this.vehicleDetails?.registrationNumber ?? '')
    .toLowerCase()
    .replace(/\s+/g, '');
  next();
});

// InferSchemaType does not add the `timestamps: true` fields, so they are
// declared here — queries and pages read both.
export type InvoiceDoc = InferSchemaType<typeof invoiceSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const Invoice: Model<InvoiceDoc> =
  (models.Invoice as Model<InvoiceDoc>) ?? model<InvoiceDoc>('Invoice', invoiceSchema);
