import { notFound, redirect } from 'next/navigation';
import { requirePermission, canEditDraft } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import {
  getCompanySettings,
  toCompanyDetails,
  getCalculationConfig,
  getVatOptions,
  peekNextInvoiceNumber,
} from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { InvoiceEditor, type EditorItem } from '@/components/invoices/InvoiceEditor';
import { Alert } from '@/components/ui';
import { formatAmount, formatQuantity } from '@/lib/money';
import { toDateInputValue } from '@/lib/utils';
import { objectId } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Edit draft invoice' };

export default async function EditInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePermission('invoice:update-draft');
  const { id } = await params;
  if (!objectId.safeParse(id).success) notFound();

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) notFound();

  // A finalised invoice is immutable: send the user to the read-only view
  // rather than showing an editor whose Save would be refused by the API.
  if (invoice.status !== 'draft') redirect(`/dashboard/invoices/${id}`);

  if (!canEditDraft(user, String(invoice.createdBy))) {
    return (
      <div className="mx-auto max-w-xl">
        <Alert tone="danger" title="You cannot edit this draft">
          It was created by another employee. Ask them to make the change, or ask an administrator.
        </Alert>
      </div>
    );
  }

  const [settings, calc, nextNumber, vat] = await Promise.all([
    getCompanySettings(),
    getCalculationConfig(),
    peekNextInvoiceNumber(),
    getVatOptions(),
  ]);

  const items: EditorItem[] = (invoice.items ?? []).map((item, index) => ({
    key: `saved-${index}`,
    partNumber: item.partNumber ?? '',
    description: item.description ?? '',
    quantity: formatQuantity(item.quantity ?? '0'),
    price: formatAmount(item.pricePence ?? 0),
    grossOverride: formatAmount(item.grossPence ?? 0),
    /**
     * The rate this line was SAVED with, not today's default.
     *
     * A draft part-filled last week keeps the rates it was given; re-opening it
     * must not quietly re-rate the lines because an administrator has since
     * changed the default. A line saved before VAT existed has 0 stored, which
     * would read as "zero-rated", so it falls back to the default instead --
     * that draft was never rated at all. Drafts saved WITH a rate, including a
     * deliberate 0%, keep it.
     */
    vatRatePercent:
      item.vatRateBasisPoints && item.vatRateBasisPoints > 0
        ? String(item.vatRateBasisPoints / 100)
        : vat.defaultVatRatePercent,
  }));

  return (
    <InvoiceEditor
      initial={{
        invoiceId: String(invoice._id),
        invoiceNumber: invoice.invoiceNumber ?? null,
        nextInvoiceNumber: nextNumber,
        status: 'draft',
        vatRatesPercent: vat.vatRatesPercent,
        defaultVatRatePercent: vat.defaultVatRatePercent,
        invoiceDate: toDateInputValue(invoice.invoiceDate),
        vehicle: {
          registrationNumber: invoice.vehicleDetails?.registrationNumber ?? '',
          vehicleModel: invoice.vehicleDetails?.vehicleModel ?? '',
          colour: invoice.vehicleDetails?.colour ?? '',
        },
        customer: {
          name: invoice.customerDetails?.name ?? '',
          address: invoice.customerDetails?.address ?? '',
        },
        items,
        amountPaid: formatAmount(invoice.amountPaidPence ?? 0),
        company: toCompanyDetails(settings),
        rule: CALCULATION_RULES[calc.ruleId],
        ruleConfirmed: calc.ruleConfirmed,
      }}
    />
  );
}
