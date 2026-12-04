'use client';

import { AlertTriangle, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { Button, Card, CardContent } from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';

/**
 * A failure inside the dashboard, shown without losing the dashboard.
 *
 * The root boundary replaces the whole screen, which for a query that timed out
 * is heavy-handed: the navigation still works, and throwing it away leaves the
 * user with nowhere to go but the browser's back button. This boundary sits
 * inside the shell, so the sidebar survives and the failure is scoped to the
 * page that actually failed.
 *
 * It shows no error detail. A Mongo driver message can name the host, the
 * replica set and the database, and this component renders in the browser.
 * `digest` is the one thing included: it is a hash Next puts in the server log
 * too, so an administrator can match the report to the log entry without the
 * message itself ever reaching the page.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-[640px] py-8">
      <Card>
        <CardContent className="grid gap-4 pt-6 text-center">
          <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-base font-semibold tracking-tight">This page could not be loaded</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              The data could not be fetched. Nothing has been changed, so it is safe to try again.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button onClick={reset}>
              <RotateCcw className="h-4 w-4" />
              Try again
            </Button>
            <Link href="/dashboard" className={buttonVariants({ variant: 'outline' })}>
              Back to the dashboard
            </Link>
          </div>
          {error.digest ? (
            <p className="text-xs text-muted-foreground">
              Reference <span className="font-mono">{error.digest}</span> — quote this if you report it.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
