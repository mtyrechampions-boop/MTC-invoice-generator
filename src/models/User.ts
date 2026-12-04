import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

export type UserRole = 'superadmin' | 'employee';
export const USER_ROLES: UserRole[] = ['superadmin', 'employee'];

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      // Stored lowercase; the unique index below is therefore case-insensitive in effect.
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, required: true, enum: USER_ROLES, default: 'employee' },
    isActive: { type: Boolean, required: true, default: true },
    /** Set when an administrator creates the account; the user must set a password. */
    mustChangePassword: { type: Boolean, required: true, default: false },
    lastLoginAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'users' },
);

userSchema.index({ email: 1 }, { unique: true, name: 'uniq_email' });
userSchema.index({ role: 1, isActive: 1 }, { name: 'role_active' });

export type UserDoc = InferSchemaType<typeof userSchema> & {
  _id: Schema.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const User: Model<UserDoc> =
  (models.User as Model<UserDoc>) ?? model<UserDoc>('User', userSchema);
