import { notFound, redirect } from 'next/navigation';
import { requirePermission, canEditDraft } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { Customer } from '@/models/Customer';
import {
  getCompanySettings,
  toCompanyDetails,
  getCalculationConfig,
  getVatOptions,
  peekNextInvoiceNumber,
  editorVatRatePercent,
} from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { InvoiceEditor, type EditorItem } from '@/components/invoices/InvoiceEditor';
import { Alert } from '@/components/ui';
import { formatAmount, formatQuantity } from '@/lib/money';
import { toDateInputValue } from '@/lib/utils';
import { objectId } from '@/lib/validation';
import {
  invoiceNumberLabel,
  provisionalInvoiceNumber,
} from '@/features/invoice/invoice-number';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Edit draft invoice' };

export default async function EditInvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ returnTo?: string }>;
}) {
  const user = await withPageAuth(() => requirePermission('invoice:update-draft'));
  const { id } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const returnTo =
    resolvedSearchParams?.returnTo === 'history'
      ? '/dashboard/history'
      : `/dashboard/invoices/${id}`;
  if (!objectId.safeParse(id).success) notFound();

  await connectToDatabase();
  /**
   * .lean(), deliberately: a hydrated document applies the schema's default of
   * 0 to a line that never stored a VAT rate, which would hide the difference
   * between "no rate was ever recorded" and "zero-rated on purpose". Nothing
   * on this page needs a live document.
   */
  const invoice = await Invoice.findById(id).lean();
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
     * A draft part-filled last week keeps the rates it was given, including a
     * deliberate 0%; only a line that never recorded a rate takes the current
     * default. editorVatRatePercent holds that rule and explains how the two
     * are told apart.
     */
    vatRatePercent: editorVatRatePercent(
      item.vatRateBasisPoints,
      invoice.calculationRuleId,
      vat.defaultVatRatePercent,
    ),
  }));

  /**
   * The saved customer this draft was prepared from, if any.
   *
   * Only the name is read, and only to label the picker. The invoice's own
   * customer details above are what it was prepared with and what it will
   * print; they are not refreshed from the record here, because a draft saved
   * last week describes the work as it was agreed then.
   *
   * A link to a customer that has since been removed resolves to no link at
   * all, leaving the typed details untouched and the picker ready to be used
   * again -- which is the right outcome, and not an error worth stopping for.
   */
  const linkedCustomer = invoice.customerId
    ? await Customer.findById(invoice.customerId).select('name').lean()
    : null;
  const link = linkedCustomer
    ? {
        customerId: String(invoice.customerId),
        vehicleId: invoice.vehicleId ? String(invoice.vehicleId) : null,
        customerName: linkedCustomer.name ?? '',
      }
    : { customerId: null, vehicleId: null, customerName: '' };

  return (
    <InvoiceEditor
      initial={{
        invoiceId: String(invoice._id),
        invoiceNumber: invoice.invoiceNumber ?? null,
        invoiceNumberLabel: invoiceNumberLabel(invoice),
        nextInvoiceNumber: nextNumber,
        nextInvoiceNumberLabel: provisionalInvoiceNumber(nextNumber),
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
          // Restored like every other field: reopening a draft must give back
          // exactly what was typed, including an address that was left blank.
          email: invoice.customerDetails?.email ?? '',
        },
        link,
        items,
        amountPaid: formatAmount(invoice.amountPaidPence ?? 0),
        company: toCompanyDetails(settings),
        rule: CALCULATION_RULES[calc.ruleId],
        ruleConfirmed: calc.ruleConfirmed,
        returnTo,
      }}
    />
  );
}
