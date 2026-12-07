import { route, parseBody, ok, fail } from '@/lib/api';
import { updateUserSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import {
  hashPassword,
  validatePasswordStrength,
  revokeAllSessionsForUser,
  activeSessionsForUser,
} from '@/lib/auth';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';
import { AuditLog, type AuditAction } from '@/models/AuditLog';
import { Invoice } from '@/models/Invoice';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Full detail for one account, for the "View details" panel.
 *
 * Includes the live sessions so an administrator can see whether someone is
 * currently signed in, and the invoice and audit counts, because those decide
 * whether the account may ever be removed rather than deactivated.
 */
export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('user:manage');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const user = await User.findById(id).lean();
  if (!user) return fail('Account not found.', 404);

  const [sessions, invoiceCount, auditCount] = await Promise.all([
    activeSessionsForUser(id),
    Invoice.countDocuments({ createdBy: user._id }),
    AuditLog.countDocuments({ $or: [{ userId: user._id }, { targetUserId: user._id }] }),
  ]);

  return ok({
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      role: user.role,
      isActive: user.isActive,
      mustChangePassword: user.mustChangePassword,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      createdBy: user.createdBy ? String(user.createdBy) : null,
      invoiceCount,
      auditCount,
      sessions: sessions.map((s) => ({
        createdAt: s.createdAt,
        lastActivityAt: s.lastActivityAt,
        expiresAt: s.expiresAt,
        userAgent: s.userAgent,
      })),
    },
  });
});

export const PATCH = route(async (request, ctx: Ctx) => {
  const actor = await requirePermission('user:manage');
  assertProductionWritesAllowed('user:update');
  const { id } = await ctx.params;
  objectId.parse(id);

  const body = await parseBody(request, updateUserSchema);

  await connectToDatabase();
  const target = await User.findById(id);
  if (!target) return fail('Account not found.', 404);

  // Guard rails that stop an administrator locking the whole company out.
  const isSelf = actor.id === id;
  if (isSelf && body.isActive === false) {
    return fail('You cannot deactivate your own account.', 400);
  }
  if (isSelf && body.role && body.role !== 'superadmin') {
    return fail('You cannot remove your own administrator role.', 400);
  }
  if (
    (body.isActive === false || (body.role && body.role !== 'superadmin')) &&
    target.role === 'superadmin'
  ) {
    const otherAdmins = await User.countDocuments({
      role: 'superadmin',
      isActive: true,
      _id: { $ne: target._id },
    });
    if (otherAdmins === 0) {
      return fail('There must always be at least one active administrator.', 400);
    }
  }

  const actions: AuditAction[] = [];

  if (body.name !== undefined) {
    target.name = body.name;
    actions.push('user.update');
  }
  if (body.role !== undefined && body.role !== target.role) {
    target.role = body.role;
    actions.push('user.role-change');
  }
  if (body.isActive !== undefined && body.isActive !== target.isActive) {
    target.isActive = body.isActive;
    actions.push(body.isActive ? 'user.activate' : 'user.deactivate');
  }
  if (body.password !== undefined) {
    const weak = validatePasswordStrength(body.password);
    if (weak) return fail(weak, 422, { password: weak });
    target.passwordHash = await hashPassword(body.password);
    target.mustChangePassword = true;
    actions.push('user.password-reset');
  }

  await target.save();

  // A deactivation, role change or password reset must take effect at once,
  // not whenever the person's existing session happens to expire.
  if (
    body.isActive === false ||
    body.password !== undefined ||
    (body.role !== undefined && actions.includes('user.role-change'))
  ) {
    await revokeAllSessionsForUser(
      id,
      body.isActive === false
        ? 'deactivated'
        : body.password !== undefined
          ? 'password-reset'
          : 'role-changed',
    );
  }

  for (const action of actions) {
    await recordAudit({ action, user: actor, targetUserId: id, metadata: { email: target.email } });
  }

  return ok({ ok: true });
});
