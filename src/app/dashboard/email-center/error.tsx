'use client';

import * as React from 'react';
import Link from 'next/link';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, Button, Alert } from '@/components/ui';

/**
 * The Email Center when the query fails.
 *
 * It says what did not work, offers the one action that might fix it, and shows
 * nothing else: no figures, because a figure drawn while the query failed is a
 * number nobody should trust, and no zeroes, because "0 failed" and "we could
 * not count" are different statements and only one of them is true here.
 *
 * The message is the boundary's own wording, never `error.message`: a server
 * error can carry a connection string or a provider response, and this
 * component renders in the browser.
 */
export default function EmailCenterError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Email Center</h1>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Email activity could not be loaded</CardTitle>
          <CardDescription>
            The email records could not be read just now. Nothing has been sent or changed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Alert tone="danger">
            This is a problem reading the records, not a problem with any invoice. Invoices and
            their PDFs are unaffected.
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={reset}>
              Try again
            </Button>
            <Link
              href="/dashboard"
              className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Back to dashboard
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
