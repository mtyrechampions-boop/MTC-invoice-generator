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
  /**
   * Re-render the PDF of an invoice that has already been issued.
   *
   * Its own permission rather than a reuse of invoice:void, because the two are
   * different acts on different things: voiding withdraws an invoice from the
   * books, regenerating replaces the document a customer may have been sent. The
   * holder set happens to be the same today, and the point of naming it
   * separately is that it does not have to stay the same -- and that the guard
   * on the route now says what the route does.
   */
  | 'invoice:pdf-regenerate'
  /**
   * Send or resend an issued invoice by e-mail.
   *
   * Deliberately held by whoever may download the invoice, and for the same
   * reason: both put the finished document in somebody else's hands, and a
   * person trusted to print an invoice for a customer at the roadside is
   * trusted to e-mail them the same file. It is named separately so that
   * narrowing one later does not silently narrow the other.
   */
  | 'invoice:email'
  | 'invoice:download'
  | 'invoice:duplicate'
  | 'invoice:view-audit'
  /**
   * Customer and vehicle records.
   *
   * A vehicle has no lifecycle of its own -- it exists under a customer and is
   * meaningless apart from one -- so it is governed by the customer
   * permissions rather than a parallel set. Two sets would double the surface
   * and invite the pair to drift, which is how a hole gets opened: someone adds
   * a check for one and forgets the other.
   *
   * Reading and editing sit with both roles because an employee preparing an
   * invoice has to be able to find a customer and correct a mistyped phone
   * number; refusing that would simply push them back to retyping the details
   * on every invoice, which is the problem this module exists to remove.
   * Archiving is held back to a superadmin, matching invoice:delete: it is the
   * action that removes something from everyone else's view.
   */
  | 'customer:read'
  | 'customer:create'
  | 'customer:update'
  | 'customer:archive'
  | 'settings:read'
  | 'settings:update'
  | 'user:manage'
  | 'historical-invoice:read'
  | 'historical-invoice:upload'
  | 'historical-invoice:update'
  | 'historical-invoice:delete'
  | 'historical-invoice:download';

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
    'invoice:pdf-regenerate',
    'invoice:email',
    'invoice:download',
    'invoice:duplicate',
    'invoice:view-audit',
    'customer:read',
    'customer:create',
    'customer:update',
    'customer:archive',
    'settings:read',
    'settings:update',
    'user:manage',
    'historical-invoice:read',
    'historical-invoice:upload',
    'historical-invoice:update',
    'historical-invoice:delete',
    'historical-invoice:download',
  ],
  employee: [
    'invoice:create',
    'invoice:read-own',
    'invoice:read-all',
    'invoice:update-draft',
    'invoice:delete-draft',
    'invoice:finalise',
    'invoice:email',
    'invoice:download',
    'invoice:duplicate',
    'customer:read',
    'customer:create',
    'customer:update',
    'settings:read',
    'historical-invoice:read',
    'historical-invoice:upload',
    'historical-invoice:download',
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

/**
 * May this viewer read this invoice?
 *
 * The rule the permission names, rather than the rule a role happens to have:
 *
 *   invoice:read-all  -> any invoice.
 *   invoice:read-own  -> only the ones this viewer created.
 *
 * Both shipped roles hold read-all, because the brief gives an employee the
 * whole invoice history, so this function returns true for every signed-in user
 * today and NOTHING about the application's behaviour changes by calling it.
 *
 * It exists because the guard and the data access had drifted apart: the invoice
 * read routes required read-own and then served any invoice regardless of owner.
 * That is correct only for as long as every role that holds read-own also holds
 * read-all. Writing the rule down here means a role added later with read-own
 * and not read-all is confined to its own invoices by the code, instead of
 * silently reading everyone's because a guard was chosen for its name.
 */
export function canReadInvoice(user: SessionUser, invoiceCreatedBy: string): boolean {
  if (roleHas(user.role, 'invoice:read-all')) return true;
  return user.id === invoiceCreatedBy;
}
