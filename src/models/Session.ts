import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

/**
 * Server-side session records.
 *
 * The cookie carries an opaque random token; only the SHA-256 hash of that token
 * is stored here, so a database leak cannot be replayed as a login. Sessions can
 * be revoked server-side -- on logout, deactivation, role change, password reset,
 * or by an administrator -- which a stateless JWT could not offer.
 *
 * Nothing authentication-related is ever put in localStorage or sessionStorage:
 * the only client-side artefact is the HTTP-only cookie, which script cannot read.
 */
const sessionSchema = new Schema(
  {
    /** SHA-256(SESSION_SECRET + token). The token itself is never stored. */
    sessionTokenHash: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    /** Updated as the session is used, so an administrator can see activity. */
    lastActivityAt: { type: Date, required: true, default: () => new Date() },
    userAgent: { type: String, default: '', maxlength: 400 },
    ipHash: { type: String, default: '' },
    revokedAt: { type: Date, default: null },
    /** Why it was revoked: 'logout', 'rotation', 'deactivated', ... */
    revokedReason: { type: String, default: null, maxlength: 60 },
  },
  { timestamps: true, collection: 'sessions' },
);

sessionSchema.index({ sessionTokenHash: 1 }, { unique: true, name: 'uniq_session_token_hash' });
sessionSchema.index({ userId: 1, revokedAt: 1 }, { name: 'session_user' });
// Mongo removes the document once expiresAt passes.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_expires' });

export type SessionDoc = InferSchemaType<typeof sessionSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const Session: Model<SessionDoc> =
  (models.Session as Model<SessionDoc>) ?? model<SessionDoc>('Session', sessionSchema);

/**
 * Isolated local-development session collection (`sessions_local`) inside the
 * same database. Keeps local sign-in, rotation, and logout completely separate
 * from live production `sessions`.
 */
const localSessionSchema = sessionSchema.clone();
export const LocalSession: Model<SessionDoc> =
  (models.LocalSession as Model<SessionDoc>) ??
  model<SessionDoc>('LocalSession', localSessionSchema, 'sessions_local');
