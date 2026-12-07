import 'server-only';
import { connectToDatabase } from '@/lib/db';
import { AuditLog, type AuditAction } from '@/models/AuditLog';
import { clientIp, hashIp, type SessionUser } from '@/lib/auth';
import { isProductionReadOnlyMode } from '@/lib/write-guard';

export interface AuditEntry {
  action: AuditAction;
  user?: SessionUser | null;
  userEmail?: string;
  invoiceId?: string | null;
  targetUserId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only audit trail. Failures are logged but never propagate: an audit
 * write must not be able to roll back or block the business action it describes.
 */
export async function recordAudit(entry: AuditEntry): Promise<void> {
  if (isProductionReadOnlyMode()) return;
  try {
    await connectToDatabase();
    await AuditLog.create({
      userId: entry.user?.id ?? null,
      userEmail: entry.user?.email ?? entry.userEmail ?? '',
      action: entry.action,
      invoiceId: entry.invoiceId ?? null,
      targetUserId: entry.targetUserId ?? null,
      metadata: entry.metadata ?? {},
      ipHash: hashIp(await clientIp()),
      timestamp: new Date(),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[mtc-invoice-generator] audit write failed:', err);
  }
}
