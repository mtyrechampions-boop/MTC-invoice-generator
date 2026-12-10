import { requirePermission, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { listCustomers } from '@/features/customer/queries';
import { customerQuerySchema } from '@/lib/validation';
import { Card, Alert } from '@/components/ui';
import { CustomerTable } from '@/components/customers/CustomerTable';
import { CustomerSearch } from '@/components/customers/CustomerSearch';
import { Pagination } from '@/components/invoices/InvoiceFilters';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Customers' };

/**
 * The customer directory.
 *
 * Searched, sorted and paged in the database. The query string is validated
 * against the same schema the API uses, so a hand-edited URL falls back to the
 * defaults rather than reaching a query -- the pattern the history page already
 * follows.
 */
export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await withPageAuth(() => requirePermission('customer:read'));
  const raw = await searchParams;

  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const v = Array.isArray(value) ? value[0] : value;
    if (typeof v === 'string' && v !== '') flat[key] = v;
  }

  const parsed = customerQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : customerQuerySchema.parse({});
  const page = await listCustomers(query);

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Customers</h1>
        <p className="text-sm text-muted-foreground">
          Saved customers and their vehicles, with what each has been invoiced and what is still
          owed.
        </p>
      </div>

      {!parsed.success ? (
        <Alert tone="warning" className="mb-4">
          Part of that search could not be read, so the default view is shown.
        </Alert>
      ) : null}

      <Card className="overflow-hidden">
        <CustomerSearch canCreate={userHas(user, 'customer:create')} />
        <CustomerTable rows={page.rows} />
        <Pagination
          page={page.page}
          pageCount={page.pageCount}
          total={page.total}
          pageSize={page.pageSize}
        />
      </Card>

      <p className="mt-3 text-xs text-muted-foreground">
        Invoiced, received and outstanding cover issued invoices that have not been deleted, the
        same basis as the dashboard. Drafts and voided invoices are not counted.
      </p>
    </div>
  );
}
