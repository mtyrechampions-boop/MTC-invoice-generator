import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * A customer the business bills, kept as a record in its own right.
 *
 * WHAT THIS IS NOT
 *
 * It is not where an invoice gets its customer details from. An invoice carries
 * its own `customerDetails`, written when it was prepared and frozen when it was
 * issued, and that is what prints on the document. This record is for finding
 * people again and for seeing their history -- it is never dereferenced at
 * render time. Correcting an address here must not, and cannot, alter an invoice
 * that has already gone to the customer and into their accounts.
 *
 * The same principle already governs `companyDetailsSnapshot` on the invoice,
 * and it is the reason this module can be added to a live system holding a
 * thousand issued invoices without migrating any of them.
 *
 * ON `name` BEING REQUIRED HERE
 *
 * An invoice may be issued with every customer field blank -- the business bills
 * work where there is nobody to deliver to -- and that stays true. A customer
 * *record*, by contrast, is created deliberately so it can be found later, and
 * one with no name can never be found or sensibly shown in a list. Requiring a
 * name on this collection does not make it required on an invoice; the two are
 * separate decisions about separate things.
 */
const customerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },

    /**
     * As the user typed it: "07700 900123", "+44 7700 900123", "(01204) 555123".
     *
     * Kept verbatim because a phone number's spacing is how its owner reads it
     * back, and normalising it for display would make the record look wrong to
     * the person who entered it. Matching is done on `searchPhone` instead.
     */
    phone: { type: String, default: '', trim: true, maxlength: 40 },
    email: { type: String, default: '', trim: true, lowercase: true, maxlength: 254 },
    address: { type: String, default: '', trim: true, maxlength: 600 },
    notes: { type: String, default: '', trim: true, maxlength: 2000 },

    /**
     * Lowercased and digits-only mirrors, maintained by the hook below.
     *
     * The same device the invoice uses for `searchCustomerName` and
     * `searchRegistration`: match against a normalised copy so a search never
     * has to case-fold or strip punctuation across the collection at query time.
     */
    searchName: { type: String, default: '', index: true },
    searchPhone: { type: String, default: '', index: true },

    /**
     * Archive rather than delete, as issued invoices are soft-deleted rather
     * than removed. A customer's record is attached to their invoice history,
     * which is kept for HMRC; removing the record would orphan that history
     * while deleting nothing that matters.
     */
    isActive: { type: Boolean, required: true, default: true },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'customers' },
);

customerSchema.index({ isActive: 1, searchName: 1 }, { name: 'active_name' });
customerSchema.index({ createdAt: -1 }, { name: 'customer_created' });

/** Digits only, so "07700 900123" and "+44 7700 900123" are both findable. */
export function normalisePhone(value: string): string {
  return (value ?? '').replace(/\D+/g, '');
}

customerSchema.pre('save', function syncSearchMirrors(next) {
  this.searchName = (this.name ?? '').trim().toLowerCase();
  this.searchPhone = normalisePhone(this.phone ?? '');
  next();
});

export type CustomerDoc = InferSchemaType<typeof customerSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const Customer: Model<CustomerDoc> =
  (models.Customer as Model<CustomerDoc>) ?? model<CustomerDoc>('Customer', customerSchema);
