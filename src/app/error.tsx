'use client';

import { Button } from '@/components/ui';

/**
 * Last-resort boundary. It deliberately shows no error detail: a stack trace or
 * driver message could expose configuration. The real error is on the server log.
 */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The page could not be displayed. If this keeps happening, contact your administrator.
        </p>
        <Button className="mt-4" onClick={reset}>Try again</Button>
      </div>
    </main>
  );
}
