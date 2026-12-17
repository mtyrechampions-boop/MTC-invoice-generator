import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

export const HISTORICAL_EXTRACTION_STATUSES = [
  'extracted',
  'partial',
  'manual-review-required',
  'failed',
] as const;
export type HistoricalExtractionStatus = (typeof HISTORICAL_EXTRACTION_STATUSES)[number];

export const HISTORICAL_REVIEW_STATUSES = [
  'ready',
  'review-required',
  'duplicate',
  'imported',
] as const;
export type HistoricalReviewStatus = (typeof HISTORICAL_REVIEW_STATUSES)[number];

/**
 * Archive record for a previously issued invoice PDF uploaded cleanly without
 * entering the active generator, counter, or customer/vehicle tables.
 *
 * Original PDF bytes live in the separate `historicalInvoicePdfs` GridFS bucket.
 */
const historicalInvoiceSchema = new Schema(
  {
    invoiceNumber: { type: String, default: null, trim: true, maxlength: 64 },
    /** Optional parsed trailing integer sequence (e.g. 1036 from "#1036" or "26-10-26-1036"). */
    invoiceNumberNumeric: { type: Number, default: null, min: 1 },
    invoiceDate: { type: Date, default: null },

    customerName: { type: String, default: '', trim: true, maxlength: 200 },
    customerEmail: { type: String, default: '', trim: true, lowercase: true, maxlength: 254 },
    customerAddress: { type: String, default: '', trim: true, maxlength: 600 },

    vehicleRegistration: { type: String, default: '', trim: true, uppercase: true, maxlength: 30 },
    vehicleModel: { type: String, default: '', trim: true, maxlength: 140 },

    description: { type: String, default: '', trim: true, maxlength: 2000 },

    /** Stored in pounds to match archival input/display AND in exact integer pence for precision. */
    totalAmount: { type: Number, default: null, min: 0 },
    amountPaid: { type: Number, default: null, min: 0 },
    balanceDue: { type: Number, default: null, min: 0 },
    totalAmountPence: { type: Number, default: null, min: 0 },
    amountPaidPence: { type: Number, default: null, min: 0 },
    balanceDuePence: { type: Number, default: null },
    currency: { type: String, default: 'GBP', trim: true, uppercase: true, maxlength: 8 },

    originalFilename: { type: String, required: true, trim: true, maxlength: 255 },
    fileHash: { type: String, required: true, trim: true, lowercase: true, maxlength: 128 },
    gridFsFileId: { type: Schema.Types.ObjectId, required: true },
    fileSize: { type: Number, required: true, min: 1 },

    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedAt: { type: Date, required: true, default: () => new Date() },
    importedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    importedAt: { type: Date, default: null },

    extractionStatus: {
      type: String,
      required: true,
      enum: HISTORICAL_EXTRACTION_STATUSES,
      default: 'manual-review-required',
    },
    reviewStatus: {
      type: String,
      required: true,
      enum: HISTORICAL_REVIEW_STATUSES,
      default: 'review-required',
      index: true,
    },

    missingFields: { type: [String], default: [] },
    suspiciousReasons: { type: [String], default: [] },
    duplicateConflict: {
      hasDuplicateInvoiceNumber: { type: Boolean, default: false },
      hasDuplicateFileHash: { type: Boolean, default: false },
      matchingHistoricalId: { type: Schema.Types.ObjectId, ref: 'HistoricalInvoice', default: null },
      matchingGeneratedInvoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },
      reason: { type: String, default: null, maxlength: 300 },
    },

    notes: { type: String, default: '', trim: true, maxlength: 1000 },

    /** Normalized search mirrors. */
    searchInvoiceNumber: { type: String, default: '' },
    searchCustomerName: { type: String, default: '' },
    searchRegistration: { type: String, default: '' },
  },
  { timestamps: true, collection: 'historicalinvoices' },
);

function syncMoneyAndSearch(doc: {
  invoiceNumber?: string | null;
  invoiceNumberNumeric?: number | null;
  customerName?: string;
  vehicleRegistration?: string;
  totalAmount?: number | null;
  amountPaid?: number | null;
  balanceDue?: number | null;
  totalAmountPence?: number | null;
  amountPaidPence?: number | null;
  balanceDuePence?: number | null;
  searchInvoiceNumber?: string;
  searchCustomerName?: string;
  searchRegistration?: string;
}) {
  const num = (doc.invoiceNumber ?? '').trim();
  doc.searchInvoiceNumber = num.toLowerCase().replace(/^#/, '');
  if (num) {
    const m = /(?:^|#|-)(\d+)$/.exec(num);
    if (m) doc.invoiceNumberNumeric = Number(m[1]);
  } else {
    doc.invoiceNumberNumeric = null;
  }

  doc.searchCustomerName = (doc.customerName ?? '').trim().toLowerCase();
  doc.searchRegistration = (doc.vehicleRegistration ?? '').trim().toLowerCase().replace(/\s+/g, '');

  if (doc.totalAmountPence !== null && doc.totalAmountPence !== undefined) {
    doc.totalAmount = Number((doc.totalAmountPence / 100).toFixed(2));
  } else if (doc.totalAmount !== null && doc.totalAmount !== undefined) {
    doc.totalAmountPence = Math.round(doc.totalAmount * 100);
    doc.totalAmount = Number((doc.totalAmountPence / 100).toFixed(2));
  }

  if (doc.amountPaidPence !== null && doc.amountPaidPence !== undefined) {
    doc.amountPaid = Number((doc.amountPaidPence / 100).toFixed(2));
  } else if (doc.amountPaid !== null && doc.amountPaid !== undefined) {
    doc.amountPaidPence = Math.round(doc.amountPaid * 100);
    doc.amountPaid = Number((doc.amountPaidPence / 100).toFixed(2));
  }

  if (doc.balanceDuePence !== null && doc.balanceDuePence !== undefined) {
    doc.balanceDue = Number((doc.balanceDuePence / 100).toFixed(2));
  } else if (doc.balanceDue !== null && doc.balanceDue !== undefined) {
    doc.balanceDuePence = Math.round(doc.balanceDue * 100);
    doc.balanceDue = Number((doc.balanceDuePence / 100).toFixed(2));
  }
}

historicalInvoiceSchema.pre('save', function preSaveSync(next) {
  syncMoneyAndSearch(this);
  next();
});

// Prevent storing identical PDF bytes twice at the database layer.
historicalInvoiceSchema.index({ fileHash: 1 }, { unique: true, name: 'uniq_historical_file_hash' });
historicalInvoiceSchema.index({ gridFsFileId: 1 }, { name: 'historical_gridfs_file' });
historicalInvoiceSchema.index({ reviewStatus: 1, uploadedAt: -1 }, { name: 'historical_review_uploaded' });
historicalInvoiceSchema.index({ invoiceNumber: 1 }, { name: 'historical_invoice_number' });
historicalInvoiceSchema.index({ invoiceNumberNumeric: 1 }, { name: 'historical_invoice_number_num', sparse: true });
historicalInvoiceSchema.index({ searchInvoiceNumber: 1 }, { name: 'historical_search_inv_num' });
historicalInvoiceSchema.index({ customerName: 1 }, { name: 'historical_customer_name' });
historicalInvoiceSchema.index({ searchCustomerName: 1 }, { name: 'historical_search_customer' });
historicalInvoiceSchema.index({ vehicleRegistration: 1 }, { name: 'historical_registration' });
historicalInvoiceSchema.index({ searchRegistration: 1 }, { name: 'historical_search_reg' });
historicalInvoiceSchema.index({ invoiceDate: -1 }, { name: 'historical_invoice_date' });
historicalInvoiceSchema.index({ uploadedAt: -1 }, { name: 'historical_uploaded_at' });
historicalInvoiceSchema.index({ uploadedBy: 1, reviewStatus: 1 }, { name: 'historical_uploader_status' });

export type HistoricalInvoiceDoc = InferSchemaType<typeof historicalInvoiceSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const HistoricalInvoice: Model<HistoricalInvoiceDoc> =
  (models.HistoricalInvoice as Model<HistoricalInvoiceDoc>) ??
  model<HistoricalInvoiceDoc>('HistoricalInvoice', historicalInvoiceSchema);
