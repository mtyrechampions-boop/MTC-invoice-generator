import { Card, CardHeader, CardTitle, CardDescription, Skeleton, TableSkeleton } from '@/components/ui';

/**
 * Shown while the invoice list is being queried.
 *
 * The history page is `force-dynamic` and does real work on every request --
 * filtering, sorting and paging happen in the database -- so on a slow
 * connection there is a visible gap. Without this the user sees the previous
 * page until the new one is ready, which makes a sort or a filter look like it
 * did nothing. The skeleton is the same shape as the table, so pressing a
 * column heading now gives immediate feedback in the right place.
 */
export default function LoadingHistory() {
  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 grid gap-2">
        <Skeleton className="h-6 w-44" />
        <Skeleton className="h-4 w-72" />
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardHeader className="pb-2">
              <Skeleton className="h-3 w-24" />
            </CardHeader>
            <div className="px-5 pb-5">
              <Skeleton className="h-7 w-28" />
            </div>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <Skeleton className="h-5 w-32" />
          </CardTitle>
          <CardDescription>
            <Skeleton className="h-3 w-40" />
          </CardDescription>
        </CardHeader>
        <TableSkeleton rows={8} columns={7} label="Loading invoices" />
      </Card>
    </div>
  );
}
