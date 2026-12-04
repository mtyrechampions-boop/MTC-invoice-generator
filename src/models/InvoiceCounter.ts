import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * Atomic sequence source for invoice numbers.
 *
 * Numbers are allocated with a single findOneAndUpdate($inc) so two concurrent
 * finalisations can never receive the same value. The counter is seeded at 1020
 * so that the first allocation returns 1021, matching the number that follows the
 * #1020 printed on the supplied Word template.
 *
 * Numbers are never returned to the pool: voiding an invoice does not decrement
 * the counter and does not free its number for reuse.
 */
const invoiceCounterSchema = new Schema(
  {
    counterName: { type: String, required: true, trim: true },
    currentValue: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: true }, collection: 'invoicecounters' },
);

invoiceCounterSchema.index({ counterName: 1 }, { unique: true, name: 'uniq_counter_name' });

export type InvoiceCounterDoc = InferSchemaType<typeof invoiceCounterSchema> & {
  _id: Schema.Types.ObjectId;
};

export const InvoiceCounter: Model<InvoiceCounterDoc> =
  (models.InvoiceCounter as Model<InvoiceCounterDoc>) ??
  model<InvoiceCounterDoc>('InvoiceCounter', invoiceCounterSchema);

export const INVOICE_NUMBER_COUNTER = 'invoiceNumber';
/** Seed value; the first allocated number is SEED + 1 = 1021. */
export const INVOICE_NUMBER_SEED = 1020;
