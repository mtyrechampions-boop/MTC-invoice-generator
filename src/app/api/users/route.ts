import { route, parseBody, parseQuery, ok, fail } from '@/lib/api';
import { createUserSchema, userQuerySchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { User, type UserDoc } from '@/models/User';
import { Session } from '@/models/Session';
import { hashPassword, validatePasswordStrength } from '@/lib/auth';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';
import type { FilterQuery } from 'mongoose';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Escape a user string so it cannot act as a regular expression. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const GET = route(async (request) => {
  await requirePermission('user:manage');
  const query = parseQuery(request, userQuerySchema);

  await connectToDatabase();

  // The filter is assembled here from validated primitives only; no part of the
  // request object is ever spread into it.
  const filter: FilterQuery<UserDoc> = {};
  if (query.status === 'active') filter.isActive = true;
  if (query.status === 'inactive') filter.isActive = false;
  if (query.role !== 'all') filter.role = query.role;

  const search = query.search?.trim();
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { email: { $regex: safe.toLowerCase() } },
    ];
  }

  const [total, users] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter)
      .sort({ createdAt: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
  ]);

  // How many live sessions each listed account has, so an administrator can see
  // who is actually signed in and whether a revocation did anything.
  const ids = users.map((u) => u._id);
  const sessionCounts = await Session.aggregate<{ _id: unknown; count: number }>([
    { $match: { userId: { $in: ids }, revokedAt: null, expiresAt: { $gt: new Date() } } },
    { $group: { _id: '$userId', count: { $sum: 1 } } },
  ]);
  const sessionsById = new Map(sessionCounts.map((s) => [String(s._id), s.count]));

  return ok({
    users: users.map((u) => ({
      id: String(u._id),
      name: u.name,
      email: u.email,
      role: u.role,
      isActive: u.isActive,
      mustChangePassword: u.mustChangePassword,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      createdBy: u.createdBy ? String(u.createdBy) : null,
      activeSessions: sessionsById.get(String(u._id)) ?? 0,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    pageCount: Math.max(1, Math.ceil(total / query.pageSize)),
  });
});

/**
 * Create an employee account.
 *
 * Superadmin only, and the role is not a parameter: every account created here
 * is an employee. Promoting someone to administrator is a separate, separately
 * audited action (PATCH /api/users/:id), so this endpoint cannot be used to mint
 * a second administrator even by someone holding an administrator session.
 */
export const POST = route(async (request) => {
  const actor = await requirePermission('user:manage');
  assertProductionWritesAllowed('user:create');
  const body = await parseBody(request, createUserSchema);

  const weak = validatePasswordStrength(body.password);
  if (weak) return fail(weak, 422, { password: weak });

  await connectToDatabase();
  if (await User.exists({ email: body.email })) {
    return fail('An account with that e-mail address already exists.', 409, {
      email: 'Already in use.',
    });
  }

  let user;
  try {
    user = await User.create({
      name: body.name,
      email: body.email,
      passwordHash: await hashPassword(body.password),
      role: 'employee',
      isActive: body.isActive,
      mustChangePassword: body.mustChangePassword,
      createdBy: actor.id,
    });
  } catch (err) {
    // The unique index is the real guarantee; the check above is only a nicer
    // error message for the common case.
    if ((err as { code?: number }).code === 11000) {
      return fail('An account with that e-mail address already exists.', 409, {
        email: 'Already in use.',
      });
    }
    throw err;
  }

  await recordAudit({
    action: 'user.create',
    user: actor,
    targetUserId: String(user._id),
    metadata: {
      role: 'employee',
      email: user.email,
      isActive: body.isActive,
      mustChangePassword: body.mustChangePassword,
    },
  });

  return ok({ id: String(user._id) }, 201);
});
