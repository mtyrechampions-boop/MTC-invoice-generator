import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * Login rate limiting. One document per (key, window) where key is a hash of the
 * e-mail address or client IP, so raw addresses are never stored.
 */
const loginAttemptSchema = new Schema(
  {
    key: { type: String, required: true },
    count: { type: Number, required: true, default: 0 },
    firstAttemptAt: { type: Date, required: true, default: () => new Date() },
    expiresAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
  },
  { collection: 'loginattempts' },
);

loginAttemptSchema.index({ key: 1 }, { unique: true, name: 'uniq_key' });
loginAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires' });

export type LoginAttemptDoc = InferSchemaType<typeof loginAttemptSchema> & {
  _id: Schema.Types.ObjectId;
};

export const LoginAttempt: Model<LoginAttemptDoc> =
  (models.LoginAttempt as Model<LoginAttemptDoc>) ??
  model<LoginAttemptDoc>('LoginAttempt', loginAttemptSchema);
