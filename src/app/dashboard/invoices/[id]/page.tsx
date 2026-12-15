import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil, Download, Eye } from 'lucide-react';
import {
  requirePermission, userHas, canEditDraft, canReadInvoice,
} from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { User } from '@/models/User';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { CALCULATION_RULES, type CalculationRuleId } from '@/features/calculations/engine';
import { InvoicePreview } from '@/components/invoices/InvoicePreview';
import { InvoiceActions } from '@/components/invoices/InvoiceActions';
import { InvoiceEmailCard } from '@/components/invoices/InvoiceEmailCard';
import { invoiceDeliveries } from '@/features/email/queries';
import { isEmailConfigured } from '@/lib/email/transport';
import {
  Card, CardHeader, CardTitle, CardDescription, CardContent, Badge, Alert,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { formatGBP } from '@/lib/money';
import { formatDateTime, formatInvoiceDate, formatBytes } from '@/lib/utils';
import { objectId } from '@/lib/validation';
import { invoiceNumberLabel } from '@/features/invoice/invoice-number';
import { appPath } from '@/lib/base-path';

export const dynamic = 'force-dynamic';

const ACTION_LABELS: Record<string, string> = {
  'invoice.draft-create': 'Draft created',
  'invoice.draft-update': 'Draft updated',
  'invoice.finalise': 'Invoice finalised',
  'invoice.void': 'Invoice voided',
  'invoice.duplicate': 'Duplicated',
  'invoice.pdf-download': 'PDF downloaded',
  'invoice.pdf-regenerate': 'PDF regenerated',
  'invoice.pdf-cleanup-failed': 'PDF cleanup failed',
  'invoice.delete': 'Invoice deleted',
  'invoice.restore': 'Invoice restored',
};

/**
 * How the compression pass went, in words rather than a status code.
 *
 * 'no-reduction' and 'failed' are shown as plainly as a saving is. A storage
 * panel that only ever reports success teaches the reader to ignore it.
 */
function compressionSummary(storage: {
  compressionStatus?: string | null;
  compressionSavedBytes?: number | null;
  compressionPercentage?: number | null;
}): string {
  const saved = storage.compressionSavedBytes ?? 0;
  switch (storage.compressionStatus) {
    case 'compressed':
      return `${formatBytes(saved)} saved (${storage.compressionPercentage ?? 0}%)`;
    case 'no-reduction':
      return 'No reduction available';
    case 'failed':
      return 'Not compressed';
    default:
      return 'Not attempted';
  }
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm font-medium">{value}</dd>
    </div>
  );
}

export default async function InvoiceDetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finalised?: string }>;
}) {
  /**
   * The same two checks the API makes, in the same order and through the same
   * functions: the permission to read an invoice at all, then whether this
   * viewer may read this one. The page is not allowed to be more permissive
   * than the endpoint behind it.
   *
   * A refusal is notFound() rather than a message, so the page discloses
   * nothing about an invoice the viewer may not see -- not its customer, not
   * its total, not even that the id exists.
   */
  const user = await withPageAuth(() => requirePermission('invoice:read-own'));
  const { id } = await params;
  const { finalised } = await searchParams;
  if (!objectId.safeParse(id).success) notFound();

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) notFound();
  if (!canReadInvoice(user, String(invoice.createdBy))) notFound();

  const model = await invoiceToRenderModel(invoice);

  const canSeeAudit = userHas(user, 'invoice:view-audit');
  const canEmail = userHas(user, 'invoice:email');
  const [createdBy, audit, deliveries] = await Promise.all([
    User.findById(invoice.createdBy).select('name email').lean(),
    canSeeAudit
      ? AuditLog.find({ invoiceId: invoice._id }).sort({ timestamp: -1 }).limit(50).lean()
      : Promise.resolve([]),
    /**
     * Read here rather than fetched by the card, so the section is right on
     * the first paint and a viewer who cannot send still sees what happened.
     * The card refreshes itself only after it has sent something.
     */
    invoiceDeliveries(String(invoice._id)),
  ]);

  const rule = CALCULATION_RULES[invoice.calculationRuleId as CalculationRuleId];
  const status = invoice.status as 'draft' | 'finalised' | 'void';
  const numberLabel = invoiceNumberLabel(invoice);

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight tnum">
              {numberLabel ? `Invoice ${numberLabel}` : 'Draft invoice'}
            </h1>
            {status === 'void' ? (
              <Badge tone="danger">Void</Badge>
            ) : status === 'draft' ? (
              <Badge tone="neutral">Draft</Badge>
            ) : (
              <Badge tone="success">Finalised</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {formatInvoiceDate(model.invoiceDateISO)} ·{' '}
            {model.customer.name || 'No customer name'} ·{' '}
            {model.vehicle.registrationNumber || 'No registration'}
          </p>
        </div>
        {status === 'draft' && canEditDraft(user, String(invoice.createdBy)) ? (
          <Link href={`/dashboard/invoices/${id}/edit`} className={buttonVariants({ variant: 'outline' })}>
            <Pencil className="h-4 w-4" />
            Edit draft
          </Link>
        ) : null}
      </div>

      {finalised === '1' ? (
        <Alert
          tone="success"
          className="mb-4"
          title={`Invoice ${numberLabel ?? ''} successfully finalised`}
        >
          <p>
            The invoice has been generated, compressed and stored. It can no longer be edited —
            a correction means voiding it and reissuing.
          </p>
          {/*
            The download is here, not only in the actions bar, because this is
            the moment someone wants it: the job is done and the customer is
            waiting. It serves the PDF that was just stored -- nothing is
            rendered again and nothing is uploaded again.
          */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <a href={appPath(`/api/invoices/${id}/download`)} className={buttonVariants({ size: 'sm' })}>
              <Download className="h-4 w-4" />
              Download invoice PDF
            </a>
            <a
              href={appPath(`/api/invoices/${id}/pdf?inline=1`)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Eye className="h-4 w-4" />
              Open in a new tab
            </a>
          </div>
        </Alert>
      ) : null}

      {invoice.deletedAt ? (
        <Alert tone="warning" className="mb-4" title="This invoice has been deleted">
          It was removed from the invoice history on {formatDateTime(invoice.deletedAt)} and is
          not counted in any dashboard figure. The record, its figures and its audit trail are
          kept, and a superadmin can restore it.
          {invoice.deletionReason ? ` Reason given: ${invoice.deletionReason}` : ''}
        </Alert>
      ) : null}

      {status === 'void' ? (
        <Alert tone="danger" className="mb-4" title="This invoice has been voided">
          {invoice.voidReason || 'No reason was recorded.'}
          {invoice.voidedAt ? ` (${formatDateTime(invoice.voidedAt)})` : ''}
        </Alert>
      ) : null}

      <div className="mb-4">
        <InvoiceActions
          invoiceId={id}
          invoiceNumberLabel={numberLabel}
          status={status}
          hasPdf={Boolean(invoice.pdfFileId || invoice.pdfStorage?.publicId)}
          isDeleted={Boolean(invoice.deletedAt)}
          canVoid={userHas(user, 'invoice:void')}
          canDelete={canEditDraft(user, String(invoice.createdBy))}
          canDeleteInvoice={userHas(user, 'invoice:delete')}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0 p-3 sm:p-4">
          <div className="mb-3">
            <CardTitle>Invoice document</CardTitle>
            <CardDescription>
              {status === 'draft'
                ? 'How this invoice will look once issued.'
                : 'The issued document, rendered from the stored figures.'}
            </CardDescription>
          </div>
          <div className="min-w-0 rounded-md bg-muted/40 p-2 sm:p-3">
            <InvoicePreview model={model} />
          </div>
        </Card>

        <div className="grid min-w-0 grid-cols-1 gap-4 content-start">
          <Card>
            <CardHeader>
              <CardTitle>Figures</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y divide-border">
                <Row label="Lines" value={<span className="tnum">{model.items.length}</span>} />
                <Row
                  label="Total amount"
                  value={<span className="tnum">{formatGBP(model.totalAmountPence)}</span>}
                />
                <Row
                  label="Amount paid"
                  value={<span className="tnum">{formatGBP(model.amountPaidPence)}</span>}
                />
                <Row
                  label="Balance due"
                  value={<span className="tnum">{formatGBP(model.balanceDuePence)}</span>}
                />
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Record</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y divide-border">
                <Row label="Created by" value={createdBy?.name ?? 'Unknown'} />
                <Row label="Created" value={formatDateTime(invoice.createdAt)} />
                {invoice.finalisedAt ? (
                  <Row label="Finalised" value={formatDateTime(invoice.finalisedAt)} />
                ) : null}
                {invoice.pdfGeneratedAt ? (
                  <Row label="PDF generated" value={formatDateTime(invoice.pdfGeneratedAt)} />
                ) : null}
                <Row
                  label="Calculation rule"
                  value={<span className="text-xs">{rule?.label ?? invoice.calculationRuleId}</span>}
                />
                <Row
                  label="Engine version"
                  value={<span className="tnum">{invoice.calculationVersion}</span>}
                />
              </dl>
              {status === 'finalised' ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  The company details printed above are the snapshot taken when this invoice was
                  issued, so later changes in Settings cannot alter it.
                </p>
              ) : null}
            </CardContent>
          </Card>

          {status !== 'draft' ? (
            <InvoiceEmailCard
              invoiceId={String(invoice._id)}
              canEmail={canEmail}
              initial={{
                invoiceEmail: invoice.customerDetails?.email ?? '',
                canSend: !invoice.deletedAt,
                emailConfigured: isEmailConfigured(),
                deliveries,
              }}
            />
          ) : null}

          {invoice.pdfStorage || invoice.pdfStorageError ? (
            <Card>
              <CardHeader>
                <CardTitle>Stored PDF</CardTitle>
                <CardDescription>
                  Downloads are served from here. The document is never re-rendered.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {invoice.pdfStorage ? (
                  <dl className="divide-y divide-border">
                    <Row
                      label="File size"
                      value={
                        <span className="tnum">
                          {formatBytes(invoice.pdfStorage.compressedSize ?? 0)}
                        </span>
                      }
                    />
                    <Row
                      label="Compression"
                      value={
                        <span className="text-xs">{compressionSummary(invoice.pdfStorage)}</span>
                      }
                    />
                    {invoice.pdfStorage.compressionStatus === 'compressed' ? (
                      <Row
                        label="Before compression"
                        value={
                          <span className="tnum">
                            {formatBytes(invoice.pdfStorage.originalSize ?? 0)}
                          </span>
                        }
                      />
                    ) : null}
                    <Row
                      label="Stored"
                      value={
                        invoice.pdfStorage.uploadedAt
                          ? formatDateTime(invoice.pdfStorage.uploadedAt)
                          : '—'
                      }
                    />
                    <Row
                      label="Stored in"
                      value={
                        <span className="text-xs">
                          {invoice.pdfStorage.provider === 'cloudinary'
                            ? 'Cloudinary and the database'
                            : 'The database'}
                        </span>
                      }
                    />
                  </dl>
                ) : null}

                {invoice.pdfStorageError ? (
                  <Alert tone="warning" className="mt-3" title="Not uploaded to Cloudinary">
                    {invoice.pdfStorageError} The invoice downloads normally from the copy in the
                    database.
                  </Alert>
                ) : null}

                {/*
                  Deliberately no URL and no storage identifier: a link that works
                  without a session is a link that can be forwarded or pasted into
                  a ticket, and this is a customer's financial document.
                */}
              </CardContent>
            </Card>
          ) : null}

          {canSeeAudit ? (
            <Card>
              <CardHeader>
                <CardTitle>Audit trail</CardTitle>
                <CardDescription>Most recent 50 events</CardDescription>
              </CardHeader>
              <CardContent>
                {audit.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No events recorded.</p>
                ) : (
                  <ol className="space-y-2">
                    {audit.map((entry) => (
                      <li key={String(entry._id)} className="text-xs">
                        <span className="font-medium">
                          {ACTION_LABELS[entry.action] ?? entry.action}
                        </span>
                        <span className="block text-muted-foreground">
                          {formatDateTime(entry.timestamp)}
                          {entry.userEmail ? ` · ${entry.userEmail}` : ''}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
