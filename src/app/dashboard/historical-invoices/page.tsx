import { requirePermission, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { historicalInvoiceQuerySchema } from '@/features/historical-invoice/validation';
import {
  getHistoricalOverviewStats,
  listImportedHistoricalInvoices,
  listPendingHistoricalInvoices,
} from '@/features/historical-invoice/queries';
import { getMaxHistoricalPdfBytes } from '@/features/historical-invoice/pdf-validate';
import { Alert } from '@/components/ui';
import { HistoricalInvoicesClient } from '@/components/historical/HistoricalInvoicesClient';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Historical Invoices' };

export default async function HistoricalInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await withPageAuth(() => requirePermission('historical-invoice:read'));
  const raw = await searchParams;

  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const v = Array.isArray(value) ? value[0] : value;
    if (typeof v === 'string' && v !== '') flat[key] = v;
  }

  const parsed = historicalInvoiceQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : historicalInvoiceQuerySchema.parse({});

  const [overview, pending, archive] = await Promise.all([
    getHistoricalOverviewStats(),
    listPendingHistoricalInvoices(),
    listImportedHistoricalInvoices(query),
  ]);

  return (
    <div className="space-y-4">
      {!parsed.success ? (
        <Alert tone="warning" className="mx-auto max-w-[1400px]">
          Some of the filters in the link were not valid, so they have been ignored.
        </Alert>
      ) : null}

      <HistoricalInvoicesClient
        initialOverview={overview}
        initialPending={pending}
        initialArchive={archive}
        maxUploadBytes={getMaxHistoricalPdfBytes()}
        canUpload={userHas(user, 'historical-invoice:upload')}
        canEditArchive={userHas(user, 'historical-invoice:update')}
        canDeleteArchive={userHas(user, 'historical-invoice:delete')}
      />
    </div>
  );
}
