import { requirePermission } from '@/lib/permissions';
import {
  getCompanySettings,
  toCompanyDetails,
  getCalculationConfig,
  peekNextInvoiceNumber,
} from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { InvoiceEditor } from '@/components/invoices/InvoiceEditor';
import { toDateInputValue, todayUtc } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Create invoice' };

export default async function NewInvoicePage() {
  await requirePermission('invoice:create');

  const [settings, calc, nextNumber] = await Promise.all([
    getCompanySettings(),
    getCalculationConfig(),
    peekNextInvoiceNumber(),
  ]);

  return (
    <InvoiceEditor
      initial={{
        invoiceId: null,
        invoiceNumber: null,
        nextInvoiceNumber: nextNumber,
        status: 'draft',
        invoiceDate: toDateInputValue(todayUtc()),
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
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
