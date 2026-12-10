import { Suspense } from 'react';
import { requirePermission } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { listInvoices } from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { Card, CardHeader, CardTitle, CardDescription, Alert, Spinner } from '@/components/ui';
import { InvoiceTable } from '@/components/invoices/InvoiceTable';
import { InvoiceFilters, Pagination } from '@/components/invoices/InvoiceFilters';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Invoice history' };

/** Years that actually have invoices, so the year filter offers nothing empty. */
async function invoiceYears(): Promise<number[]> {
  await connectToDatabase();
  const dates = await Invoice.aggregate<{ _id: number }>([
    { $group: { _id: { $year: '$invoiceDate' } } },
    { $sort: { _id: -1 } },
    { $limit: 25 },
  ]);
  const years = dates.map((d) => d._id).filter((y) => Number.isInteger(y));
  const current = new Date().getUTCFullYear();
  return years.includes(current) ? years : [current, ...years];
}

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await withPageAuth(() => requirePermission('invoice:read-own'));
  const raw = await searchParams;

  // Flatten repeated params and validate: an invalid value falls back to the
  // schema default rather than reaching a database query.
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const v = Array.isArray(value) ? value[0] : value;
    if (typeof v === 'string' && v !== '') flat[key] = v;
  }

  const parsed = invoiceQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : invoiceQuerySchema.parse({});

  const [page, years] = await Promise.all([listInvoices(query, user.id, user), invoiceYears()]);

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Invoice history</h1>
        <p className="text-sm text-muted-foreground">
          Every invoice ever issued is kept here permanently, including voided ones.
        </p>
      </div>

      {!parsed.success ? (
        <Alert tone="warning" className="mb-4">
          Some of the filters in the link were not valid, so they have been ignored.
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Filters</CardTitle>
          <CardDescription>
            Search matches the invoice number, the customer name and the registration.
          </CardDescription>
        </CardHeader>
        <Suspense fallback={<div className="px-5 py-4"><Spinner /></div>}>
          <InvoiceFilters years={years} />
        </Suspense>
        <InvoiceTable
          rows={page.rows}
          showCreatedAt
          showEmail
          sortable
          emptyTitle="No invoices match these filters"
          emptyDescription="Try clearing the search or widening the date range."
        />
        {page.rows.length > 0 ? (
          <Suspense fallback={null}>
            <Pagination
              page={page.page}
              pageCount={page.pageCount}
              total={page.total}
              pageSize={page.pageSize}
            />
          </Suspense>
        ) : null}
      </Card>
    </div>
  );
}
