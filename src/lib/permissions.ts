import 'server-only';
import { getSessionUser, type SessionUser } from '@/lib/auth';
import type { UserRole } from '@/models/User';

/**
 * Server-side authorisation.
 *
 * Hiding a button in the UI is presentation, not security. Every API route and
 * every server component that exposes privileged data calls one of these guards,
 * so an employee crafting a request by hand is rejected the same way.
 */

export type Permission =
  | 'invoice:create'
  | 'invoice:read-own'
  | 'invoice:read-all'
  | 'invoice:update-draft'
  | 'invoice:delete-draft'
  | 'invoice:delete'
  | 'invoice:finalise'
  | 'invoice:void'
  | 'invoice:download'
  | 'invoice:duplicate'
  | 'invoice:view-audit'
  | 'settings:read'
  | 'settings:update'
  | 'user:manage';

const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  superadmin: [
    'invoice:create',
    'invoice:read-own',
    'invoice:read-all',
    'invoice:update-draft',
    'invoice:delete-draft',
    'invoice:finalise',
    'invoice:delete',
    'invoice:void',
    'invoice:download',
    'invoice:duplicate',
    'invoice:view-audit',
    'settings:read',
    'settings:update',
    'user:manage',
  ],
  employee: [
    'invoice:create',
    'invoice:read-own',
    'invoice:read-all',
    'invoice:update-draft',
    'invoice:delete-draft',
    'invoice:finalise',
    'invoice:download',
    'invoice:duplicate',
    'settings:read',
  ],
};

export function roleHas(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function userHas(user: SessionUser | null, permission: Permission): boolean {
  if (!user) return false;
  return roleHas(user.role, permission);
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403,
  ) {
    super(message);
  }
}

/** Require a signed-in user. Throws AuthError(401) otherwise. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new AuthError('You must sign in to continue.', 401);
  return user;
}

/** Require a signed-in user holding `permission`. Throws AuthError(401/403). */
export async function requirePermission(permission: Permission): Promise<SessionUser> {
  const user = await requireUser();
  if (!roleHas(user.role, permission)) {
    throw new AuthError('You do not have permission to perform this action.', 403);
  }
  return user;
}

/**
 * Employees may read every invoice (the brief gives them "view authorised invoice
 * history"), but only a superadmin may modify a draft they do not own. Drafts are
 * working documents; letting one employee overwrite another's in-progress invoice
 * would lose work silently.
 */
export function canEditDraft(user: SessionUser, draftCreatedBy: string): boolean {
  if (user.role === 'superadmin') return true;
  return user.id === draftCreatedBy;
}
