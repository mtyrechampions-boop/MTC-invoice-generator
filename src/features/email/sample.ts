import { formatGBP } from '@/lib/money';
import type { InvoiceEmailModel } from '@/lib/email/invoice-template';

/**
 * The fictional invoice the template preview and the test e-mail are both
 * rendered from.
 *
 * ONE SET OF SAMPLE FIGURES, AND THEY ARE OBVIOUSLY FICTIONAL
 * ===========================================================
 *
 * "Sample Customer (Example Ltd.)" and "SA99 MPL" cannot be mistaken for a real
 * customer or a real vehicle, which matters because this content is rendered in
 * the admin UI and e-mailed to whoever asks for a test. Nothing here is read
 * from the database, so no customer's name, address or registration can leak
 * into a preview or a test message.
 *
 * THE FIGURES OBEY THE SAME RULES AS A REAL INVOICE
 *
 * Value 480.00 + VAT 96.00 = Total 576.00. Amount paid 200.00 is
 * VAT-INCLUSIVE, so the balance is 576.00 - 200.00 = 376.00. VAT is never added
 * to the amount paid. They are written here as pence integers for the same
 * reason the invoice stores pence: so no rounding happens on the way to the
 * page.
 */
export const SAMPLE_TOTAL_PENCE = 57_600;
export const SAMPLE_PAID_PENCE = 20_000;
export const SAMPLE_BALANCE_PENCE = SAMPLE_TOTAL_PENCE - SAMPLE_PAID_PENCE;

export const SAMPLE_INVOICE_NUMBER = 1001;
/** The sample's number in the issued format, for the 15 January sample date. */
export const SAMPLE_INVOICE_NUMBER_LABEL = '15-01-26-1001';
export const SAMPLE_RECIPIENT = 'sample.customer@example.com';

/** Built fresh each call so no caller can mutate a shared object. */
export function sampleEmailModel(options: {
  company: InvoiceEmailModel['company'];
  publicOrigin: string | null;
  /** What the header image points at: `cid:…` when sent, a data: URI in the preview. */
  logoSrc?: string | null;
  testNotice?: string | null;
}): InvoiceEmailModel {
  return {
    invoiceNumberLabel: SAMPLE_INVOICE_NUMBER_LABEL,
    invoiceDateISO: '2026-01-15T00:00:00.000Z',
    customerName: 'Sample Customer (Example Ltd.)',
    registrationNumber: 'SA99 MPL',
    vehicleModel: 'Sample Van 2.0 TDI',
    totalAmountPence: SAMPLE_TOTAL_PENCE,
    amountPaidPence: SAMPLE_PAID_PENCE,
    balanceDuePence: SAMPLE_BALANCE_PENCE,
    company: options.company,
    publicOrigin: options.publicOrigin,
    logoSrc: options.logoSrc ?? null,
    attachmentFilename: `MTC-Invoice-${SAMPLE_INVOICE_NUMBER}-SAMPLE.pdf`,
    testNotice: options.testNotice ?? null,
  };
}

/** The figures as the sample renders them, for the preview's caption. */
export function sampleFigureSummary(): string {
  return [
    `Total ${formatGBP(SAMPLE_TOTAL_PENCE)}`,
    `paid ${formatGBP(SAMPLE_PAID_PENCE)}`,
    `balance ${formatGBP(SAMPLE_BALANCE_PENCE)}`,
  ].join(' · ');
}
