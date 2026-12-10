import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * A vehicle belonging to a customer.
 *
 * ON REGISTRATION NUMBERS NOT BEING UNIQUE
 *
 * A registration identifies a vehicle, not an owner, and it outlives both. Cars
 * are sold; plates are transferred; a private plate moves between vehicles. So
 * there is deliberately NO global unique index on the registration, and there
 * must never be one: the first time a customer sells a van to another customer
 * the business bills, a global constraint would refuse the second record and the
 * only way out would be to edit the first -- silently reattributing years of
 * invoices to somebody who never bought that work.
 *
 * What IS enforced is uniqueness within one customer, which is the duplicate
 * worth preventing: the same plate added twice to the same person by mistake.
 *
 * An ownership change therefore creates a NEW record under the new customer and
 * archives the old one. The vehicle is never moved between customers, so each
 * customer keeps the invoice history they actually generated. Searching a plate
 * legitimately returns several records, and the UI shows the customer beside
 * each so the right one is chosen rather than guessed.
 *
 * As with the customer record, nothing here is read when an invoice renders. The
 * invoice keeps its own registration, model and colour from the day it was
 * prepared.
 */
const vehicleSchema = new Schema(
  {
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },

    /** As entered, for display: "AB12 CDE". */
    registrationNumber: { type: String, default: '', trim: true, maxlength: 20 },
    /**
     * Upper-cased with all whitespace removed, for matching: "AB12CDE".
     *
     * The invoice's own `searchRegistration` mirror does the same thing in
     * lower case; this one is upper because a registration is shown in upper
     * case everywhere in this application, and the two are never compared to
     * each other -- each is matched against a term normalised the same way.
     */
    registrationNormalised: { type: String, default: '', index: true },

    vehicleModel: { type: String, default: '', trim: true, maxlength: 120 },
    colour: { type: String, default: '', trim: true, maxlength: 60 },

    /** Set when the vehicle leaves this customer. Never deleted. */
    archivedAt: { type: Date, default: null },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'vehicles' },
);

/**
 * One customer may not hold the same registration twice.
 *
 * Partial, so the many vehicles recorded without a registration -- a customer
 * may be added with a model and colour and nothing else -- do not all collide
 * on the empty string.
 */
vehicleSchema.index(
  { customerId: 1, registrationNormalised: 1 },
  {
    unique: true,
    name: 'uniq_customer_registration',
    partialFilterExpression: { registrationNormalised: { $gt: '' } },
  },
);
vehicleSchema.index({ customerId: 1, archivedAt: 1 }, { name: 'customer_archived' });

/** Upper-cased, whitespace stripped. */
export function normaliseRegistration(value: string): string {
  return (value ?? '').replace(/\s+/g, '').toUpperCase();
}

vehicleSchema.pre('save', function syncRegistrationMirror(next) {
  this.registrationNormalised = normaliseRegistration(this.registrationNumber ?? '');
  next();
});

export type VehicleDoc = InferSchemaType<typeof vehicleSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const Vehicle: Model<VehicleDoc> =
  (models.Vehicle as Model<VehicleDoc>) ?? model<VehicleDoc>('Vehicle', vehicleSchema);
