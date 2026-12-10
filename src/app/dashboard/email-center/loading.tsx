import { Card, CardHeader, CardTitle, CardDescription, TableSkeleton, Skeleton } from '@/components/ui';

/**
 * The Email Center while the server is working.
 *
 * WHY THIS FILE EXISTS, BEYOND LOOKING BUSY
 * =========================================
 *
 * The route is `force-dynamic`: every visit counts the delivery collection and
 * reads a page of it, and the template preview renders an entire e-mail. The
 * App Router will not commit a navigation until it has something to show, so
 * without a loading boundary a click on a filter, a page number or a section
 * tab does nothing visible until the query returns -- and on a slow moment that
 * reads, correctly, as a broken button. With this file the navigation commits
 * immediately and the work happens behind a skeleton.
 *
 * It mirrors the real layout -- figure cards, a tab bar, a table -- so the page
 * does not jump when the content replaces it.
 */
export default function Loading() {
  return (
    <div className="mx-auto max-w-[1200px]" aria-busy="true">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Email Center</h1>
        <p className="text-sm text-muted-foreground">Loading email activity…</p>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="rounded-lg border border-border bg-card px-4 py-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-7 w-10" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        ))}
      </div>

      <Card>
        <div className="flex gap-1 border-b border-border px-3 pt-3 sm:px-5">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-28" />
          ))}
        </div>
        <CardHeader>
          <CardTitle>Filters</CardTitle>
          <CardDescription>Loading…</CardDescription>
        </CardHeader>
        <TableSkeleton rows={6} columns={7} label="Loading email history" />
      </Card>
    </div>
  );
}
