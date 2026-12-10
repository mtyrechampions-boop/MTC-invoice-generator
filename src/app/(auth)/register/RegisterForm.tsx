'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Check, X } from 'lucide-react';
import {
  Button, Card, CardContent, Input, PasswordInput, Label, FieldError, Alert,
} from '@/components/ui';
import { appPath } from '@/lib/base-path';

const RULES: Array<{ label: string; test: (v: string) => boolean }> = [
  { label: 'At least 12 characters', test: (v) => v.length >= 12 },
  { label: 'An upper-case letter', test: (v) => /[A-Z]/.test(v) },
  { label: 'A lower-case letter', test: (v) => /[a-z]/.test(v) },
  { label: 'A digit', test: (v) => /[0-9]/.test(v) },
];

export function RegisterForm() {
  const router = useRouter();
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirm] = React.useState('');
  const [touched, setTouched] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(false);
  const [done, setDone] = React.useState(false);

  const unmet = RULES.filter((r) => !r.test(password));
  const mismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const canSubmit =
    name.trim().length > 0 &&
    email.trim().length > 0 &&
    unmet.length === 0 &&
    confirmPassword.length > 0 &&
    !mismatch;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!canSubmit) return;

    setLoading(true);
    setError(null);
    setFields({});
    try {
      const res = await fetch(appPath('/api/auth/register'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, confirmPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'The account could not be created.');
        setFields(data.fields ?? {});
        return;
      }

      // Deliberately not signed in: the password is proved at /login first.
      setDone(true);
      setTimeout(() => {
        router.replace('/login?registered=1');
        router.refresh();
      }, 1200);
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <Card>
        <CardContent className="pt-5">
          <Alert tone="success" title="Administrator account created">
            Taking you to the sign-in page...
          </Alert>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="pt-5">
        {/*
          method="post" matters even though onSubmit handles the real submission.
          Without it the element's default method is GET, so a submit that lands
          before React has hydrated -- a fast typist on a slow connection, or a
          hydration error -- sends the e-mail and the PASSWORD as query
          parameters. That puts the password in the address bar, in browser
          history, in the Referer header and in any proxy or server access log.
          With method="post" the same early submit carries the credentials in a
          request body instead, where they are not recorded.
        */}
        <form method="post" onSubmit={onSubmit} noValidate>
          {error ? (
            <Alert tone="danger" className="mb-4">
              {error}
            </Alert>
          ) : null}

          <div className="mb-4">
            <Label htmlFor="name">Full name</Label>
            <Input
              id="name"
              name="name"
              autoComplete="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={Boolean(fields.name) || (touched && name.trim() === '')}
              autoFocus
            />
            <FieldError>
              {fields.name ?? (touched && name.trim() === '' ? 'Enter your name.' : undefined)}
            </FieldError>
          </div>

          <div className="mb-4">
            <Label htmlFor="email">E-mail address</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={Boolean(fields.email)}
            />
            <FieldError>{fields.email}</FieldError>
          </div>

          <div className="mb-4">
            <Label htmlFor="password">Password</Label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(fields.password) || (touched && unmet.length > 0)}
              aria-describedby="password-rules"
            />
            <ul id="password-rules" className="mt-2 space-y-1">
              {RULES.map((rule) => {
                const met = rule.test(password);
                return (
                  <li
                    key={rule.label}
                    className={`flex items-center gap-1.5 text-xs ${
                      met ? 'text-status-paid-ink' : 'text-muted-foreground'
                    }`}
                  >
                    {met ? (
                      <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    ) : (
                      <X className="h-3.5 w-3.5 shrink-0 opacity-40" aria-hidden />
                    )}
                    {rule.label}
                  </li>
                );
              })}
            </ul>
            <FieldError>{fields.password}</FieldError>
          </div>

          <div className="mb-5">
            <Label htmlFor="confirmPassword">Confirm password</Label>
            <PasswordInput
              id="confirmPassword"
              name="confirmPassword"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirm(e.target.value)}
              aria-invalid={Boolean(fields.confirmPassword) || mismatch}
            />
            <FieldError>
              {fields.confirmPassword ??
                (mismatch ? 'The two passwords do not match.' : undefined)}
            </FieldError>
          </div>

          <Button type="submit" className="w-full" loading={loading} disabled={touched && !canSubmit}>
            Create administrator account
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
