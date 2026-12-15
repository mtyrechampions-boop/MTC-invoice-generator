import { requirePermission } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import {
  getCompanySettings,
  toCompanyDetails,
  getCalculationConfig,
  peekNextInvoiceNumber,
  getVatOptions,
} from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { InvoiceEditor } from '@/components/invoices/InvoiceEditor';
import { toDateInputValue, todayUtc } from '@/lib/utils';
import { provisionalInvoiceNumber } from '@/features/invoice/invoice-number';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Create invoice' };

export default async function NewInvoicePage() {
  await withPageAuth(() => requirePermission('invoice:create'));

  const [settings, calc, nextNumber, vat] = await Promise.all([
    getCompanySettings(),
    getCalculationConfig(),
    peekNextInvoiceNumber(),
    getVatOptions(),
  ]);

  return (
    <InvoiceEditor
      initial={{
        invoiceId: null,
        invoiceNumber: null,
        invoiceNumberLabel: null,
        nextInvoiceNumber: nextNumber,
        nextInvoiceNumberLabel: provisionalInvoiceNumber(nextNumber),
        status: 'draft',
        vatRatesPercent: vat.vatRatesPercent,
        defaultVatRatePercent: vat.defaultVatRatePercent,
        invoiceDate: toDateInputValue(todayUtc()),
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '', email: '' },
        // The editor seeds the first blank row itself, so the keys it uses are
        // generated in the browser and never mismatch between server and client.
        items: [],
        amountPaid: '',
        company: toCompanyDetails(settings),
        rule: CALCULATION_RULES[calc.ruleId],
        ruleConfirmed: calc.ruleConfirmed,
      }}
    />
  );
}
