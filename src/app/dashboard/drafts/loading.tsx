import { Card, CardHeader, CardTitle, CardDescription, Skeleton, TableSkeleton } from '@/components/ui';

/** Shown while the draft list is being queried. See the history loading state. */
export default function LoadingDrafts() {
  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-80" />
        </div>
        <Skeleton className="h-9 w-44" />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <Skeleton className="h-5 w-28" />
          </CardTitle>
          <CardDescription>
            <Skeleton className="h-3 w-20" />
          </CardDescription>
        </CardHeader>
        <TableSkeleton rows={5} columns={5} label="Loading drafts" />
      </Card>
    </div>
  );
}
