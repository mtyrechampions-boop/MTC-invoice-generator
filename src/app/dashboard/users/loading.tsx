import { Card, CardHeader, CardTitle, Skeleton, TableSkeleton } from '@/components/ui';

/** Shown while the user list is being queried. */
export default function LoadingUsers() {
  return (
    <div className="mx-auto max-w-[1100px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-2">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-4 w-72" />
        </div>
        <Skeleton className="h-9 w-32" />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>
            <Skeleton className="h-5 w-20" />
          </CardTitle>
        </CardHeader>
        <TableSkeleton rows={5} columns={5} label="Loading users" />
      </Card>
    </div>
  );
}
