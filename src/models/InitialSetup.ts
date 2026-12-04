import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * ONE-TIME INITIAL SETUP LATCH
 * ============================
 *
 * Public registration is open exactly once, to create the first superadmin, and
 * is then closed permanently. The latch is this collection.
 *
 * Why a collection and not a count of users:
 *
 *   `if ((await User.countDocuments()) === 0) { createAdmin() }`
 *
 * is a check-then-act race. Two requests arriving together both read zero, both
 * pass the check, and both create a superadmin. The window is small but it is
 * exactly the window an attacker would aim at, because the prize is an
 * administrator account on a system with no other way in.
 *
 * Instead, the registration handler inserts a document with `latch: 'complete'`
 * BEFORE creating the user. A unique index on that field means the second
 * concurrent insert fails with E11000 at the database, not in application code,
 * so only one request can ever proceed. Mongo guarantees this without a
 * transaction and therefore works on a standalone server as well as a replica
 * set.
 *
 * The record is never removed. Reopening registration is deliberately not a
 * feature: an administrator who has lost access is recovered with
 * `npm run seed:admin -- --reset-password`, which requires shell access to the
 * server.
 */
const initialSetupSchema = new Schema(
  {
    /** Always the literal 'complete'. The unique index on it is the latch. */
    latch: { type: String, required: true, default: 'complete', immutable: true },
    completedAt: { type: Date, required: true, default: () => new Date() },
    /** The account that was created. Kept for the audit trail. */
    superadminUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    superadminEmail: { type: String, default: '' },
  },
  { timestamps: true, collection: 'initialsetup' },
);

initialSetupSchema.index({ latch: 1 }, { unique: true, name: 'uniq_initial_setup' });

export const INITIAL_SETUP_LATCH = 'complete';

export type InitialSetupDoc = InferSchemaType<typeof initialSetupSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const InitialSetup: Model<InitialSetupDoc> =
  (models.InitialSetup as Model<InitialSetupDoc>) ??
  model<InitialSetupDoc>('InitialSetup', initialSetupSchema);
