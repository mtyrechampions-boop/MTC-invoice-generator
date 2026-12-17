import { Suspense } from 'react';
import { requirePermission } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { listUnifiedInvoices } from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { Card, CardHeader, CardTitle, CardDescription, Alert, Spinner } from '@/components/ui';
import { InvoiceTable } from '@/components/invoices/InvoiceTable';
import { InvoiceFilters, Pagination } from '@/components/invoices/InvoiceFilters';
import { HistorySyncBridge } from '@/components/invoices/HistorySyncBridge';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Invoice history' };

/** Years that actually have invoices (generated or imported historical). */
async function invoiceYears(): Promise<number[]> {
  await connectToDatabase();
  const [genDates, histDates] = await Promise.all([
    Invoice.aggregate<{ _id: number }>([
      { $match: { deletedAt: null } },
      { $group: { _id: { $year: '$invoiceDate' } } },
      { $sort: { _id: -1 } },
      { $limit: 25 },
    ]),
    HistoricalInvoice.aggregate<{ _id: number }>([
      { $match: { reviewStatus: 'imported', invoiceDate: { $type: 'date' } } },
      { $group: { _id: { $year: '$invoiceDate' } } },
      { $sort: { _id: -1 } },
      { $limit: 25 },
    ]),
  ]);
  const yearsSet = new Set<number>([
    new Date().getUTCFullYear(),
    ...genDates.map((d) => d._id).filter((y) => Number.isInteger(y)),
    ...histDates.map((d) => d._id).filter((y) => Number.isInteger(y)),
  ]);
  return Array.from(yearsSet).sort((a, b) => b - a);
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

  const [page, years] = await Promise.all([
    listUnifiedInvoices(query, user.id, user),
    invoiceYears(),
  ]);

  return (
    <div className="mx-auto max-w-[1400px]">
      <HistorySyncBridge />
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Invoice history</h1>
        <p className="text-sm text-muted-foreground">
          Generated invoices and imported historical invoice PDFs, organised by invoice date.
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
            Search matches invoice number, customer name and registration across generated and historical invoices.
          </CardDescription>
        </CardHeader>
        <Suspense fallback={<div className="px-5 py-4"><Spinner /></div>}>
          <InvoiceFilters years={years} />
        </Suspense>
        <InvoiceTable
          rows={page.rows}
          showCreatedAt
          showEmail
          showSource
          groupByMonth={query.sort === 'date'}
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
