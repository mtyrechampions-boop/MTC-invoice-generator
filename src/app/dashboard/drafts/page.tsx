import Link from 'next/link';
import { FilePlus2 } from 'lucide-react';
import { requirePermission } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { listInvoices } from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import {
  Card, CardHeader, CardTitle, CardDescription,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { InvoiceTable } from '@/components/invoices/InvoiceTable';
import { DraftSearch } from '@/components/invoices/DraftSearch';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Draft invoices' };

export default async function DraftsPage({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string;
    mine?: string;
    search?: string;
    sort?: string;
    dir?: string;
  }>;
}) {
  const user = await withPageAuth(() => requirePermission('invoice:read-own'));
  const { page: pageParam, mine, search, sort, dir } = await searchParams;

  const onlyMine = mine !== '0';
  // Parsed by the same schema the history page uses, so an unrecognised sort or
  // an over-long search falls back to a safe default rather than reaching the
  // database.
  const query = invoiceQuerySchema.parse({
    status: 'draft',
    search: search ?? undefined,
    page: pageParam ?? '1',
    pageSize: '50',
    mine: onlyMine ? 'true' : 'false',
    sort: sort ?? undefined,
    dir: dir ?? undefined,
  });

  const page = await listInvoices(query, user.id, user);

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Draft invoices</h1>
          <p className="text-sm text-muted-foreground">
            Drafts have no invoice number and no PDF until they are finalised.
          </p>
        </div>
        <Link href="/dashboard/invoices/new" className={buttonVariants()}>
          <FilePlus2 className="h-4 w-4" />
          Create New Invoice
        </Link>
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>{onlyMine ? 'My drafts' : 'All drafts'}</CardTitle>
            <CardDescription>
              <span className="tnum">{page.total}</span> draft{page.total === 1 ? '' : 's'}
            </CardDescription>
          </div>
          <Link
            href={onlyMine ? '/dashboard/drafts?mine=0' : '/dashboard/drafts'}
            className="inline-flex min-h-6 items-center text-xs font-medium text-primary hover:underline"
          >
            {onlyMine ? "Show everyone's drafts" : 'Show only my drafts'}
          </Link>
        </CardHeader>
        <DraftSearch />
        <InvoiceTable
          rows={page.rows}
          showCreatedAt
          showUpdatedAt
          sortable
          emptyTitle="No drafts"
          emptyDescription={
            query.search
              ? 'No draft matches that search. Try a different invoice number, customer name or registration.'
              : onlyMine
                ? 'Invoices you save as a draft will appear here until you finalise them.'
                : 'Nobody has an unfinished invoice at the moment.'
          }
          emptyAction={
            <Link href="/dashboard/invoices/new" className={buttonVariants()}>
              Create New Invoice
            </Link>
          }
        />
      </Card>
    </div>
  );
}
