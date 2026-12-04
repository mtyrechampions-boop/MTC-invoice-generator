'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Button, Card, CardContent, Input, PasswordInput, Label, FieldError, Alert,
} from '@/components/ui';

/**
 * Only an in-application dashboard path is accepted as a post-sign-in
 * destination. Anything else -- an absolute URL, a protocol-relative '//host',
 * a path outside /dashboard -- is discarded, so a crafted link cannot use the
 * sign-in page as an open redirect.
 */
function safeNext(value: string | null): string {
  if (!value) return '/dashboard';
  if (!value.startsWith('/dashboard')) return '/dashboard';
  if (value.startsWith('//')) return '/dashboard';
  return value;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setFields({});
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not sign in.');
        setFields(data.fields ?? {});
        return;
      }
      router.replace(
        data.user?.mustChangePassword
          ? '/dashboard/settings/password'
          : safeNext(params.get('next')),
      );
      router.refresh();
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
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
          {error ? <Alert tone="danger" className="mb-4">{error}</Alert> : null}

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
              autoFocus
            />
            <FieldError>{fields.email}</FieldError>
          </div>

          <div className="mb-5">
            <Label htmlFor="password">Password</Label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(fields.password)}
            />
            <FieldError>{fields.password}</FieldError>
          </div>

          <Button type="submit" className="w-full" loading={loading}>
            Sign in
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
