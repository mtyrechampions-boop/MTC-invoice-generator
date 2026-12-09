import { Card, CardHeader, Skeleton, TableSkeleton } from '@/components/ui';

/**
 * Shown while the dashboard's figures are being aggregated.
 *
 * The dashboard is `force-dynamic` and runs eight aggregations against MongoDB
 * on every request, so on a cold connection there is a visible gap. Before this
 * existed the user saw the previous page until the new one was ready, which
 * makes clicking "Dashboard" look like it did nothing.
 *
 * It is the shape of the real page, not a spinner in the middle of an empty
 * one: the same header band, the same four tiles, the same two-thirds /
 * one-third analytics row, the same table. The layout is therefore already
 * correct when the data lands, so nothing jumps -- and the shape itself tells
 * the reader what is coming.
 *
 * `aria-busy` with a single screen-reader label, rather than a dozen
 * announced boxes: the region says "loading" once.
 */
export default function LoadingDashboard() {
  return (
    <div className="mx-auto w-full max-w-[1600px]" role="status" aria-busy="true">
      <span className="sr-only">Loading the dashboard</span>

      {/* Header band. */}
      <div className="mb-4 rounded-lg border border-border bg-surface px-4 py-4 shadow-card sm:px-5 sm:py-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="grid gap-2.5">
            <Skeleton className="h-6 w-56" />
            <Skeleton className="h-4 w-72" />
            <Skeleton className="h-6 w-44 rounded-md" />
          </div>
          <div className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center">
            <Skeleton className="h-9 w-full rounded-lg sm:w-[320px]" />
            <Skeleton className="h-9 w-full rounded-md sm:w-36" />
          </div>
        </div>
      </div>

      <div className="mb-3 flex items-center justify-between">
        <Skeleton className="h-3 w-56" />
        <Skeleton className="h-8 w-28 rounded-md" />
      </div>

      {/* The four tiles. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-9 w-9 rounded-lg" />
            </div>
            <Skeleton className="mt-3 h-7 w-32" />
            <Skeleton className="mt-2.5 h-3 w-40" />
          </div>
        ))}
      </div>

      {/* Analytics. */}
      <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="border-b border-border">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="mt-1 h-3 w-64" />
          </CardHeader>
          <div className="px-5 py-5">
            <Skeleton className="h-[240px] w-full rounded-md" />
          </div>
        </Card>
        <Card>
          <CardHeader className="border-b border-border">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-1 h-3 w-40" />
          </CardHeader>
          <div className="grid gap-4 px-5 py-5">
            <Skeleton className="mx-auto h-[184px] w-[184px] rounded-full" />
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-4 w-full" />
            ))}
          </div>
        </Card>
      </div>

      {/* Recent invoices. */}
      <Card className="mt-3">
        <CardHeader className="border-b border-border">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="mt-1 h-3 w-60" />
        </CardHeader>
        <TableSkeleton rows={6} columns={7} label="Loading recent invoices" />
      </Card>
    </div>
  );
}
