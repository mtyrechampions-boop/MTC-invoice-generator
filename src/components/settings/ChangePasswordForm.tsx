'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Button, Card, CardContent, CardFooter, Input, Label, FieldError, Alert,
} from '@/components/ui';
import { appPath } from '@/lib/base-path';

const RULES = [
  'At least 12 characters',
  'One upper-case letter',
  'One lower-case letter',
  'One digit',
];

export function ChangePasswordForm({ mustChange }: { mustChange: boolean }) {
  const router = useRouter();
  const [currentPassword, setCurrent] = React.useState('');
  const [newPassword, setNew] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFields({});

    if (newPassword !== confirm) {
      setFields({ confirm: 'The two passwords do not match.' });
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(appPath('/api/auth/change-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not change your password.');
        setFields(data.fields ?? {});
        return;
      }
      setDone(true);
      setCurrent('');
      setNew('');
      setConfirm('');
      router.refresh();
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      {/*
        method="post" so a submit landing before hydration carries the current
        and new passwords in a request body rather than as query parameters in
        the URL, the browser history and the access logs. See the forms test in
        tests/security.test.ts.
      */}
      <form method="post" onSubmit={submit}>
        <CardContent className="grid gap-3 pt-5">
          {mustChange && !done ? (
            <Alert tone="warning" title="Please choose your own password">
              Your account was created with a password set by an administrator.
            </Alert>
          ) : null}
          {done ? <Alert tone="success">Your password has been changed.</Alert> : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}

          <div>
            <Label htmlFor="currentPassword">Current password</Label>
            <Input
              id="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrent(e.target.value)}
              required
              aria-invalid={Boolean(fields.currentPassword)}
            />
            <FieldError>{fields.currentPassword}</FieldError>
          </div>

          <div>
            <Label htmlFor="newPassword">New password</Label>
            <Input
              id="newPassword"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNew(e.target.value)}
              required
              aria-invalid={Boolean(fields.newPassword)}
            />
            <ul className="mt-1.5 space-y-0.5">
              {RULES.map((rule) => (
                <li key={rule} className="text-xs text-muted-foreground">
                  · {rule}
                </li>
              ))}
            </ul>
            <FieldError>{fields.newPassword}</FieldError>
          </div>

          <div>
            <Label htmlFor="confirm">Confirm new password</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              aria-invalid={Boolean(fields.confirm)}
            />
            <FieldError>{fields.confirm}</FieldError>
          </div>
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" loading={busy}>
            Change password
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
