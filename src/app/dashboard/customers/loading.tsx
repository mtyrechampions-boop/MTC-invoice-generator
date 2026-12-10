import { Card, TableSkeleton, Skeleton } from '@/components/ui';

export default function Loading() {
  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-2 h-4 w-96" />
      </div>
      <Card className="overflow-hidden">
        <div className="border-b border-border px-5 py-4">
          <Skeleton className="h-9 w-full max-w-md" />
        </div>
        <TableSkeleton rows={8} columns={8} />
      </Card>
    </div>
  );
}
