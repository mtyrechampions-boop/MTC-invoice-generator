import { route, parseBody, ok } from '@/lib/api';
import { invoiceDraftSchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { computeInvoiceFigures, getCalculationConfig } from '@/features/invoice/service';
import { CALCULATION_RULES, paymentStatus } from '@/features/calculations/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Figures for the live preview.
 *
 * The calculation runs on the server even for an unsaved form, so the preview
 * can only ever show numbers produced by the same engine that will be used when
 * the invoice is issued. Doing the arithmetic in the browser would allow the two
 * to disagree.
 */
export const POST = route(async (request) => {
  await requirePermission('invoice:create');
  const input = await parseBody(request, invoiceDraftSchema);
  const { config, result } = await computeInvoiceFigures(input);

  return ok({
    items: result.items,
    totalAmountPence: result.totalAmountPence,
    totalValuePence: result.totalValuePence,
    totalTaxPence: result.totalTaxPence,
    // The VAT total, so the editor shows the figure the invoice will print
    // rather than one the browser worked out for itself.
    totalVatPence: result.totalVatPence,
    amountPaidPence: result.amountPaidPence,
    balanceDuePence: result.balanceDuePence,
    // The reporting split of the VAT already charged. Sent so the Totals box
    // shows figures the server worked out, like every other figure on it.
    vatInAmountPaidPence: result.vatInAmountPaidPence,
    vatInBalanceDuePence: result.vatInBalanceDuePence,
    paymentStatus: paymentStatus(result),
    rule: CALCULATION_RULES[config.ruleId],
    ruleConfirmed: config.ruleConfirmed,
    vatRateBasisPoints: config.vatRateBasisPoints,
  });
});

export const GET = route(async () => {
  await requirePermission('invoice:create');
  const config = await getCalculationConfig();
  return ok({ rule: CALCULATION_RULES[config.ruleId], ruleConfirmed: config.ruleConfirmed, vatRateBasisPoints: config.vatRateBasisPoints });
});
