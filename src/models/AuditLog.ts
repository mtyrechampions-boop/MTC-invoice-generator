import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';

export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.login-failed',
  'auth.logout',
  'auth.register-superadmin',
  'user.create',
  'user.update',
  'user.activate',
  'user.deactivate',
  'user.role-change',
  'user.password-reset',
  'user.sessions-revoked',
  'invoice.draft-create',
  'invoice.draft-update',
  'invoice.draft-delete',
  'invoice.finalise',
  'invoice.void',
  'invoice.duplicate',
  'invoice.pdf-download',
  'invoice.pdf-regenerate',
  'invoice.pdf-cleanup-failed',
  'invoice.email-sent',
  'invoice.email-failed',
  // An administrator testing the e-mail system on an address of their own.
  // Separate actions, because 'did we e-mail a customer' and 'did somebody
  // test the mailer' are different questions asked for different reasons.
  'email.test-sent',
  'email.test-failed',
  'invoice.delete',
  'invoice.restore',
  'customer.create',
  'customer.update',
  'customer.archive',
  'customer.restore',
  'vehicle.create',
  'vehicle.update',
  'vehicle.archive',
  'settings.update',
  'settings.calculation-rule-confirm',
  'historical-invoice.upload',
  'historical-invoice.import',
  'historical-invoice.update',
  'historical-invoice.delete',
  'historical-invoice.pdf-download',
  'historical-invoice.pdf-cleanup-failed',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const auditLogSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    userEmail: { type: String, default: '' },
    action: { type: String, required: true, enum: AUDIT_ACTIONS },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** Free-form, non-sensitive context: invoice number, changed field names, etc. */
    metadata: { type: Schema.Types.Mixed, default: {} },
    ipHash: { type: String, default: '' },
    timestamp: { type: Date, required: true, default: () => new Date() },
  },
  { collection: 'auditlogs' },
);

auditLogSchema.index({ timestamp: -1 }, { name: 'audit_time' });
auditLogSchema.index({ invoiceId: 1, timestamp: -1 }, { name: 'audit_invoice' });
auditLogSchema.index({ userId: 1, timestamp: -1 }, { name: 'audit_user' });
auditLogSchema.index({ action: 1, timestamp: -1 }, { name: 'audit_action' });

export type AuditLogDoc = InferSchemaType<typeof auditLogSchema> & { _id: Schema.Types.ObjectId };

export const AuditLog: Model<AuditLogDoc> =
  (models.AuditLog as Model<AuditLogDoc>) ?? model<AuditLogDoc>('AuditLog', auditLogSchema);
