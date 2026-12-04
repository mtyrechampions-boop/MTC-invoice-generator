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
    },

    items: { type: [itemSchema], default: [] },

    totalAmountPence: { type: Number, required: true, default: 0 },
    totalValuePence: { type: Number, required: true, default: 0 },
    totalTaxPence: { type: Number, required: true, default: 0 },
    amountPaidPence: { type: Number, required: true, default: 0, min: 0 },
    balanceDuePence: { type: Number, required: true, default: 0 },

    /** Which rule produced the figures above, and with which engine build. */
    calculationRuleId: { type: String, required: true, default: 'gross-equals-value' },
    calculationVatRateBasisPoints: { type: Number, required: true, default: 0 },
    calculationVersion: { type: Number, required: true, default: 1 },

    /** GridFS file id of the issued PDF. Present on every finalised invoice. */
    pdfFileId: { type: Schema.Types.ObjectId, default: null },
    pdfGeneratedAt: { type: Date, default: null },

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
invoiceSchema.index({ invoiceDate: -1 }, { name: 'invoice_date' });
invoiceSchema.index({ createdAt: -1 }, { name: 'created_at' });
invoiceSchema.index({ status: 1, invoiceDate: -1 }, { name: 'status_date' });
invoiceSchema.index({ createdBy: 1, status: 1 }, { name: 'creator_status' });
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
