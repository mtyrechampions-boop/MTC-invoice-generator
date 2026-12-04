import { requireUser, userHas } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { User, type UserDoc } from '@/models/User';
import { Session } from '@/models/Session';
import { userQuerySchema } from '@/lib/validation';
import { UserManager, type ManagedUser } from '@/components/users/UserManager';
import { UserFilters } from '@/components/users/UserFilters';
import { Pagination } from '@/components/invoices/InvoiceFilters';
import { Alert, Card } from '@/components/ui';
import type { FilterQuery } from 'mongoose';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Users' };

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Superadmin only, checked here on the server rather than by hiding the nav
  // link -- and /api/users and /api/users/[id] check the same permission
  // independently, so neither layer is load-bearing on its own.
  const actor = await requireUser();
  if (!userHas(actor, 'user:manage')) {
    return (
      <div className="mx-auto max-w-xl">
        <Alert tone="danger" title="Administrators only">
          User management is restricted to administrator accounts. Ask an administrator if you need
          an account created or changed.
        </Alert>
      </div>
    );
  }

  // A malformed or hand-edited query string degrades to the default view rather
  // than throwing a page error.
  const raw = await searchParams;
  const parsed = userQuerySchema.safeParse(raw);
  const query = parsed.success ? parsed.data : userQuerySchema.parse({});

  await connectToDatabase();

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

  const [total, docs, activeSuperadmins] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter)
      .sort({ createdAt: 1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
    User.countDocuments({ role: 'superadmin', isActive: true }),
  ]);

  const sessionCounts = await Session.aggregate<{ _id: unknown; count: number }>([
    {
      $match: {
        userId: { $in: docs.map((u) => u._id) },
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      },
    },
    { $group: { _id: '$userId', count: { $sum: 1 } } },
  ]);
  const sessionsById = new Map(sessionCounts.map((s) => [String(s._id), s.count]));

  const users: ManagedUser[] = docs.map((u) => ({
    id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role as 'superadmin' | 'employee',
    isActive: u.isActive,
    mustChangePassword: u.mustChangePassword,
    lastLoginAtISO: u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : null,
    createdAtISO: new Date(u.createdAt).toISOString(),
    activeSessions: sessionsById.get(String(u._id)) ?? 0,
  }));

  const pageCount = Math.max(1, Math.ceil(total / query.pageSize));

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Users</h1>
        <p className="text-sm text-muted-foreground">
          Who can sign in to the invoice generator, and what they are allowed to do.
        </p>
      </div>

      <Card className="mb-4 overflow-hidden">
        <UserFilters search={search ?? ''} status={query.status} role={query.role} />
        {total > query.pageSize ? (
          <Pagination
            page={query.page}
            pageCount={pageCount}
            total={total}
            pageSize={query.pageSize}
          />
        ) : (
          <p className="px-5 py-3 text-xs text-muted-foreground">
            <span className="tnum">{total}</span> account{total === 1 ? '' : 's'}
          </p>
        )}
      </Card>

      <UserManager
        users={users}
        currentUserId={actor.id}
        activeSuperadmins={activeSuperadmins}
      />
    </div>
  );
}
