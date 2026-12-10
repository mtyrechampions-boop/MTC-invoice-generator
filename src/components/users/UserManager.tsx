'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  UserPlus,
  KeyRound,
  ShieldCheck,
  ShieldOff,
  UserX,
  UserCheck,
  Eye,
  Pencil,
  LogOut,
  RefreshCw,
  Copy,
} from 'lucide-react';
import {
  Button,
  Card,
  Dialog,
  Input,
  PasswordInput,
  Select,
  Label,
  FieldError,
  Alert,
  Badge,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  EmptyState,
  Spinner,
} from '@/components/ui';
import { formatDateTime } from '@/lib/utils';
import { appPath } from '@/lib/base-path';

export interface ManagedUser {
  id: string;
  name: string;
  email: string;
  role: 'superadmin' | 'employee';
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAtISO: string | null;
  createdAtISO: string;
  activeSessions: number;
}

interface UserDetail {
  id: string;
  name: string;
  email: string;
  role: 'superadmin' | 'employee';
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  invoiceCount: number;
  auditCount: number;
  sessions: Array<{
    createdAt: string;
    lastActivityAt: string;
    expiresAt: string;
    userAgent: string;
  }>;
}

/**
 * Generate a temporary password from the browser's cryptographic RNG.
 *
 * Deliberately not Math.random(): a predictable temporary password is a way in.
 * The employee is required to change it at first sign-in, so this value only has
 * to survive the handover -- but it still has to be unguessable while it does.
 */
function generatePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint32Array(16);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  // Guarantee the strength rules are met whatever the draw produced.
  return `${out}7Aa`;
}

type Banner = { tone: 'success' | 'danger' | 'info'; text: string } | null;

export function UserManager({
  users,
  currentUserId,
  activeSuperadmins,
}: {
  users: ManagedUser[];
  currentUserId: string;
  /** Lets the UI explain the last-administrator guard rather than merely trip it. */
  activeSuperadmins: number;
}) {
  const router = useRouter();
  const [banner, setBanner] = React.useState<Banner>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  // ------------------------------------------------------------------ Create
  const emptyForm = {
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    isActive: 'true',
    mustChangePassword: true,
  };
  const [createOpen, setCreateOpen] = React.useState(false);
  const [form, setForm] = React.useState(emptyForm);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [created, setCreated] = React.useState<{ email: string; password: string } | null>(null);

  // ------------------------------------------------------------- Row dialogs
  const [renameFor, setRenameFor] = React.useState<ManagedUser | null>(null);
  const [newName, setNewName] = React.useState('');
  const [resetFor, setResetFor] = React.useState<ManagedUser | null>(null);
  const [resetPassword, setResetPassword] = React.useState('');
  const [revokeFor, setRevokeFor] = React.useState<ManagedUser | null>(null);
  const [roleFor, setRoleFor] = React.useState<ManagedUser | null>(null);
  const [detailFor, setDetailFor] = React.useState<ManagedUser | null>(null);
  const [detail, setDetail] = React.useState<UserDetail | null>(null);
  const [detailError, setDetailError] = React.useState<string | null>(null);

  async function patch(id: string, body: Record<string, unknown>, label: string) {
    setBusy(id);
    setBanner(null);
    try {
      const res = await fetch(appPath(`/api/users/${id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ tone: 'danger', text: data.error ?? 'The change could not be saved.' });
        return false;
      }
      setBanner({ tone: 'success', text: label });
      router.refresh();
      return true;
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setFields({});
    setBanner(null);

    if (form.password !== form.confirmPassword) {
      setFields({ confirmPassword: 'The two passwords do not match.' });
      return;
    }

    setBusy('create');
    try {
      const res = await fetch(appPath('/api/users'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          email: form.email,
          password: form.password,
          confirmPassword: form.confirmPassword,
          isActive: form.isActive === 'true',
          mustChangePassword: form.mustChangePassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ tone: 'danger', text: data.error ?? 'The account could not be created.' });
        setFields(data.fields ?? {});
        return;
      }
      // Show the credentials once, here, so the administrator can hand them over.
      // They are never e-mailed, and the password is never stored in readable form.
      setCreated({ email: form.email.trim().toLowerCase(), password: form.password });
      setCreateOpen(false);
      setForm(emptyForm);
      router.refresh();
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setBusy(null);
    }
  }

  async function doReset() {
    if (!resetFor) return;
    if (resetPassword.length < 12) {
      setFields({ resetPassword: 'Use at least 12 characters.' });
      return;
    }
    setFields({});
    const done = await patch(
      resetFor.id,
      { password: resetPassword },
      `Password reset for ${resetFor.email}. They must change it at next sign-in, and their existing sessions have been signed out.`,
    );
    if (done) {
      setCreated({ email: resetFor.email, password: resetPassword });
      setResetFor(null);
      setResetPassword('');
    }
  }

  async function doRevoke() {
    if (!revokeFor) return;
    const target = revokeFor;
    setBusy(target.id);
    setBanner(null);
    try {
      const res = await fetch(appPath(`/api/users/${target.id}/sessions`), { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ tone: 'danger', text: data.error ?? 'The sessions could not be revoked.' });
        return;
      }
      setRevokeFor(null);
      setBanner({
        tone: 'success',
        text: `${data.revoked ?? 0} session${data.revoked === 1 ? '' : 's'} signed out for ${target.email}.`,
      });
      if (target.id === currentUserId) {
        // The administrator has just signed themselves out everywhere, including
        // the tab they are reading, so send them to sign in rather than letting
        // the next navigation fail.
        window.location.href = appPath('/login');
        return;
      }
      router.refresh();
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setBusy(null);
    }
  }

  // The detail panel loads on demand: the list endpoint deliberately does not
  // carry session details for every row.
  React.useEffect(() => {
    if (!detailFor) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetail(null);
    setDetailError(null);
    fetch(appPath(`/api/users/${detailFor.id}`))
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setDetailError(data.error ?? 'The account could not be loaded.');
        else setDetail(data.user as UserDetail);
      })
      .catch(() => {
        if (!cancelled) setDetailError('Could not reach the server.');
      });
    return () => {
      cancelled = true;
    };
  }, [detailFor]);

  const lastAdminNote =
    activeSuperadmins <= 1
      ? 'This installation has only one active administrator, so that account cannot be deactivated or demoted.'
      : undefined;

  return (
    <>
      {banner ? (
        <Alert tone={banner.tone} className="mb-4">
          {banner.text}
        </Alert>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">
          New accounts are created as employees. Administrator access is granted separately, so it
          is always a deliberate and recorded decision.
        </p>
        <Button onClick={() => setCreateOpen(true)}>
          <UserPlus className="h-4 w-4" />
          Add employee
        </Button>
      </div>

      <Card className="overflow-hidden">
        {users.length === 0 ? (
          <EmptyState
            title="No accounts match these filters"
            description="Clear the search, or change the status and role filters, to see more."
          />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>E-mail address</TH>
                <TH>Role</TH>
                <TH>Status</TH>
                <TH>Created</TH>
                <TH>Last sign-in</TH>
                <TH className="text-right">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {users.map((u) => {
                const isSelf = u.id === currentUserId;
                const protectedAdmin = u.role === 'superadmin' && activeSuperadmins <= 1;
                return (
                  <TR key={u.id}>
                    <TD>
                      <span className="font-medium">{u.name}</span>
                      {isSelf ? (
                        <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                      ) : null}
                      {u.mustChangePassword ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          Must change password at next sign-in
                        </span>
                      ) : null}
                    </TD>
                    <TD className="text-muted-foreground">{u.email}</TD>
                    <TD>
                      <Badge tone={u.role === 'superadmin' ? 'info' : 'neutral'}>
                        {u.role === 'superadmin' ? 'Administrator' : 'Employee'}
                      </Badge>
                    </TD>
                    <TD>
                      <Badge tone={u.isActive ? 'success' : 'danger'}>
                        {u.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                      {u.activeSessions > 0 ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground tnum">
                          {u.activeSessions} signed in
                        </span>
                      ) : null}
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground tnum">
                      {formatDateTime(u.createdAtISO)}
                    </TD>
                    <TD className="whitespace-nowrap text-muted-foreground tnum">
                      {u.lastLoginAtISO ? formatDateTime(u.lastLoginAtISO) : 'Never'}
                    </TD>
                    <TD className="text-right">
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setDetailFor(u)}>
                          <Eye className="h-4 w-4" />
                          Details
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRenameFor(u);
                            setNewName(u.name);
                            setFields({});
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                          Name
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setResetFor(u);
                            setResetPassword(generatePassword());
                            setFields({});
                          }}
                        >
                          <KeyRound className="h-4 w-4" />
                          Password
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={u.activeSessions === 0}
                          onClick={() => setRevokeFor(u)}
                          title={
                            u.activeSessions === 0
                              ? 'This account has no active sessions.'
                              : 'Sign this account out on every device'
                          }
                        >
                          <LogOut className="h-4 w-4" />
                          Sessions
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setRoleFor(u)}
                          disabled={isSelf || protectedAdmin}
                          title={
                            isSelf
                              ? 'You cannot change your own role.'
                              : protectedAdmin
                                ? lastAdminNote
                                : undefined
                          }
                        >
                          {u.role === 'superadmin' ? (
                            <ShieldOff className="h-4 w-4" />
                          ) : (
                            <ShieldCheck className="h-4 w-4" />
                          )}
                          {u.role === 'superadmin' ? 'Demote' : 'Promote'}
                        </Button>
                        {u.isActive ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={busy === u.id}
                            disabled={isSelf || protectedAdmin}
                            title={
                              isSelf
                                ? 'You cannot deactivate your own account.'
                                : protectedAdmin
                                  ? lastAdminNote
                                  : undefined
                            }
                            onClick={() =>
                              patch(
                                u.id,
                                { isActive: false },
                                `${u.email} can no longer sign in, and their sessions have been signed out.`,
                              )
                            }
                          >
                            <UserX className="h-4 w-4" />
                            Deactivate
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={busy === u.id}
                            onClick={() =>
                              patch(u.id, { isActive: true }, `${u.email} can sign in again.`)
                            }
                          >
                            <UserCheck className="h-4 w-4" />
                            Activate
                          </Button>
                        )}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>

      <p className="mt-3 text-xs text-muted-foreground">
        Accounts are never deleted. An employee who leaves is deactivated, which signs them out
        everywhere and blocks sign-in, while the invoices they issued and the audit trail that
        references them stay intact.
      </p>

      {/* ------------------------------------------------------------ Create */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add an employee account"
        description="The account is created as an employee. Hand the temporary password over in person or by phone — it is shown once and is never stored in readable form."
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setCreateOpen(false)}
              disabled={busy === 'create'}
            >
              Cancel
            </Button>
            <Button type="submit" form="createUserForm" loading={busy === 'create'}>
              Create account
            </Button>
          </>
        }
      >
        <form id="createUserForm" onSubmit={create} noValidate>
          <div className="mb-4">
            <Label htmlFor="newName">Full name</Label>
            <Input
              id="newName"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              autoComplete="off"
              required
              aria-invalid={Boolean(fields.name)}
            />
            <FieldError>{fields.name}</FieldError>
          </div>

          <div className="mb-4">
            <Label htmlFor="newEmail">E-mail address</Label>
            <Input
              id="newEmail"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              autoComplete="off"
              required
              aria-invalid={Boolean(fields.email)}
            />
            <FieldError>{fields.email}</FieldError>
          </div>

          <div className="mb-4">
            <div className="flex items-end justify-between gap-2">
              <Label htmlFor="newPassword">Temporary password</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  const generated = generatePassword();
                  setForm((f) => ({ ...f, password: generated, confirmPassword: generated }));
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Generate
              </Button>
            </div>
            <PasswordInput
              id="newPassword"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              autoComplete="new-password"
              required
              aria-invalid={Boolean(fields.password)}
            />
            <FieldError>{fields.password}</FieldError>
            <p className="mt-1 text-xs text-muted-foreground">At least 12 characters.</p>
          </div>

          <div className="mb-4">
            <Label htmlFor="newConfirm">Confirm temporary password</Label>
            <PasswordInput
              id="newConfirm"
              value={form.confirmPassword}
              onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
              autoComplete="new-password"
              required
              aria-invalid={Boolean(fields.confirmPassword)}
            />
            <FieldError>{fields.confirmPassword}</FieldError>
          </div>

          <div className="mb-4">
            <Label htmlFor="newStatus">Account status</Label>
            <Select
              id="newStatus"
              value={form.isActive}
              onChange={(e) => setForm({ ...form, isActive: e.target.value })}
            >
              <option value="true">Active — can sign in straight away</option>
              <option value="false">Inactive — cannot sign in yet</option>
            </Select>
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-input"
              checked={form.mustChangePassword}
              onChange={(e) => setForm({ ...form, mustChangePassword: e.target.checked })}
            />
            <span>
              Require a new password at first sign-in
              <span className="block text-xs text-muted-foreground">
                Recommended, so the password you hand over cannot be used indefinitely.
              </span>
            </span>
          </label>
        </form>
      </Dialog>

      {/* --------------------------------------------- Credentials, shown once */}
      <Dialog
        open={Boolean(created)}
        onClose={() => setCreated(null)}
        title="Hand these over now"
        description="This is the only time the password is shown. If it is lost, reset it — it cannot be read back."
        footer={<Button onClick={() => setCreated(null)}>Done</Button>}
      >
        {created ? (
          <div className="space-y-3">
            <div>
              <Label>E-mail address</Label>
              <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
                {created.email}
              </p>
            </div>
            <div>
              <Label>Temporary password</Label>
              <div className="flex items-center gap-2">
                <p className="flex-1 rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-sm">
                  {created.password}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(created.password);
                  }}
                >
                  <Copy className="h-4 w-4" />
                  Copy
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>

      {/* ------------------------------------------------------------ Rename */}
      <Dialog
        open={Boolean(renameFor)}
        onClose={() => setRenameFor(null)}
        title="Edit name"
        description={renameFor?.email}
        footer={
          <>
            <Button variant="outline" onClick={() => setRenameFor(null)}>
              Cancel
            </Button>
            <Button
              loading={busy === renameFor?.id}
              onClick={async () => {
                if (!renameFor) return;
                if (newName.trim().length === 0) {
                  setFields({ newName: 'Enter a name.' });
                  return;
                }
                setFields({});
                const done = await patch(
                  renameFor.id,
                  { name: newName.trim() },
                  'The name has been updated.',
                );
                if (done) setRenameFor(null);
              }}
            >
              Save name
            </Button>
          </>
        }
      >
        <Label htmlFor="editName">Full name</Label>
        <Input
          id="editName"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          aria-invalid={Boolean(fields.newName)}
        />
        <FieldError>{fields.newName}</FieldError>
      </Dialog>

      {/* ---------------------------------------------------- Reset password */}
      <Dialog
        open={Boolean(resetFor)}
        onClose={() => setResetFor(null)}
        title="Reset password"
        description={
          resetFor
            ? `Set a new temporary password for ${resetFor.email}. They will have to change it at next sign-in, and every device they are signed in on will be signed out.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setResetFor(null)}>
              Cancel
            </Button>
            <Button loading={busy === resetFor?.id} onClick={doReset}>
              Reset password
            </Button>
          </>
        }
      >
        <div className="flex items-end justify-between gap-2">
          <Label htmlFor="resetPassword">Temporary password</Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setResetPassword(generatePassword())}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Generate
          </Button>
        </div>
        <PasswordInput
          id="resetPassword"
          value={resetPassword}
          onChange={(e) => setResetPassword(e.target.value)}
          autoComplete="new-password"
          aria-invalid={Boolean(fields.resetPassword)}
        />
        <FieldError>{fields.resetPassword}</FieldError>
      </Dialog>

      {/* --------------------------------------------------- Revoke sessions */}
      <Dialog
        open={Boolean(revokeFor)}
        onClose={() => setRevokeFor(null)}
        title="Sign this account out everywhere?"
        description={
          revokeFor
            ? `${revokeFor.email} has ${revokeFor.activeSessions} active session${
                revokeFor.activeSessions === 1 ? '' : 's'
              }. Revoking them forces a fresh sign-in on every device.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setRevokeFor(null)}>
              Cancel
            </Button>
            <Button variant="destructive" loading={busy === revokeFor?.id} onClick={doRevoke}>
              Revoke sessions
            </Button>
          </>
        }
      >
        {revokeFor?.id === currentUserId ? (
          <Alert tone="warning">
            This is your own account, so you will be signed out of this browser as well.
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">
            The account stays active and the password is unchanged — only the existing sessions are
            ended.
          </p>
        )}
      </Dialog>

      {/* -------------------------------------------------------- Role change */}
      <Dialog
        open={Boolean(roleFor)}
        onClose={() => setRoleFor(null)}
        title={
          roleFor?.role === 'superadmin'
            ? 'Remove administrator access?'
            : 'Grant administrator access?'
        }
        description={roleFor?.email}
        footer={
          <>
            <Button variant="outline" onClick={() => setRoleFor(null)}>
              Cancel
            </Button>
            <Button
              variant={roleFor?.role === 'superadmin' ? 'destructive' : 'default'}
              loading={busy === roleFor?.id}
              onClick={async () => {
                if (!roleFor) return;
                const next = roleFor.role === 'superadmin' ? 'employee' : 'superadmin';
                const done = await patch(
                  roleFor.id,
                  { role: next },
                  next === 'superadmin'
                    ? `${roleFor.email} is now an administrator.`
                    : `${roleFor.email} is now an employee.`,
                );
                if (done) setRoleFor(null);
              }}
            >
              {roleFor?.role === 'superadmin' ? 'Remove access' : 'Grant access'}
            </Button>
          </>
        }
      >
        {roleFor?.role === 'superadmin' ? (
          <p className="text-sm text-muted-foreground">
            They keep their account and their invoices, but lose user management, company settings
            and the audit trail. Their sessions are ended so the change takes effect at once.
          </p>
        ) : (
          <Alert tone="warning">
            An administrator can manage every account, change the company details printed on
            invoices, void issued invoices and read the audit trail. Grant this only to someone who
            needs it.
          </Alert>
        )}
      </Dialog>

      {/* ------------------------------------------------------------ Details */}
      <Dialog
        open={Boolean(detailFor)}
        onClose={() => setDetailFor(null)}
        title={detailFor?.name ?? 'Account details'}
        description={detailFor?.email}
        width="max-w-xl"
        footer={
          <Button variant="outline" onClick={() => setDetailFor(null)}>
            Close
          </Button>
        }
      >
        {detailError ? (
          <Alert tone="danger">{detailError}</Alert>
        ) : !detail ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Spinner />
            Loading account details…
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <dt className="text-muted-foreground">Role</dt>
              <dd>{detail.role === 'superadmin' ? 'Administrator' : 'Employee'}</dd>
              <dt className="text-muted-foreground">Status</dt>
              <dd>{detail.isActive ? 'Active' : 'Inactive'}</dd>
              <dt className="text-muted-foreground">Created</dt>
              <dd className="tnum">{formatDateTime(detail.createdAt)}</dd>
              <dt className="text-muted-foreground">Last sign-in</dt>
              <dd className="tnum">
                {detail.lastLoginAt ? formatDateTime(detail.lastLoginAt) : 'Never'}
              </dd>
              <dt className="text-muted-foreground">Password change required</dt>
              <dd>{detail.mustChangePassword ? 'Yes, at next sign-in' : 'No'}</dd>
              <dt className="text-muted-foreground">Invoices created</dt>
              <dd className="tnum">{detail.invoiceCount}</dd>
              <dt className="text-muted-foreground">Audit entries</dt>
              <dd className="tnum">{detail.auditCount}</dd>
            </dl>

            <div>
              <p className="mb-2 font-medium">Active sessions</p>
              {detail.sessions.length === 0 ? (
                <p className="text-muted-foreground">Not signed in on any device.</p>
              ) : (
                <ul className="space-y-2">
                  {detail.sessions.map((s, i) => (
                    <li key={i} className="rounded-md border border-border px-3 py-2">
                      <p className="tnum">
                        Signed in {formatDateTime(s.createdAt)} · last active{' '}
                        {formatDateTime(s.lastActivityAt)}
                      </p>
                      <p className="mt-0.5 break-words text-xs text-muted-foreground">
                        {s.userAgent || 'Unknown device'}
                      </p>
                      <p className="text-xs text-muted-foreground tnum">
                        Expires {formatDateTime(s.expiresAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {detail.invoiceCount > 0 || detail.auditCount > 0 ? (
              <Alert tone="info">
                This account is referenced by {detail.invoiceCount} invoice
                {detail.invoiceCount === 1 ? '' : 's'} and {detail.auditCount} audit entr
                {detail.auditCount === 1 ? 'y' : 'ies'}, so it cannot be deleted. Deactivate it
                instead.
              </Alert>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  );
}
