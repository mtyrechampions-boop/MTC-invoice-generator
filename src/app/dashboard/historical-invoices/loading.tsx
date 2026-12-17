import { Skeleton, TableSkeleton, Card } from '@/components/ui';

export default function HistoricalInvoicesLoading() {
  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-2">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
        <Skeleton className="h-9 w-48 rounded-md" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-28 w-full rounded-lg" />
        ))}
      </div>

      <Skeleton className="h-44 w-full rounded-lg" />

      <Card>
        <TableSkeleton rows={6} columns={8} label="Loading historical invoices" />
      </Card>
    </div>
  );
}
