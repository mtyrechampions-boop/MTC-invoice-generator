import type { EmailDeliveryStatus } from '@/lib/email/status';
import type { CalculationRuleId } from '@/features/calculations/engine';

/** The company details printed on an invoice. */
export interface CompanyDetails {
  companyName: string;
  companyRegistration: string;
  /** VAT registration number. Empty when the business is not VAT registered. */
  vatNumber: string;
  accountName: string;
  sortCode: string;
  accountNumber: string;
  phoneNumber: string;
  website: string;
  email: string;
  footerSafetyNotice: string;
  footerPromoLine: string;
  footerAddressLine: string;
  logoPath: string;
  watermarkPath: string;
}

export interface VehicleDetails {
  registrationNumber: string;
  vehicleModel: string;
  colour: string;
}

export interface CustomerDetails {
  name: string;
  address: string;
}

/** A calculated line, as rendered. All money in whole pence. */
export interface RenderItem {
  partNumber: string;
  description: string;
  quantity: string;
  pricePence: number;
  valuePence: number;
  grossPence: number;
  /** The rate applied to this line, in basis points, and the VAT it produced. */
  vatRateBasisPoints: number;
  vatPence: number;
}

/**
 * Everything the template needs to draw a page. Deliberately plain data so the
 * identical object can come from unsaved form state (live preview) or from a
 * finalised database record (PDF), guaranteeing the two cannot drift apart.
 */
export interface InvoiceRenderModel {
  /** Null for a draft that has not been allocated a number yet. */
  invoiceNumber: number | null;
  /**
   * What the document prints as the invoice number: `15-12-26-1035` for an
   * invoice issued under the current format, `#1024` for one issued before it,
   * null for a draft. The template prints this and does not build it, so a
   * reprint of an old invoice cannot acquire the new styling.
   */
  invoiceNumberLabel: string | null;
  invoiceDateISO: string;
  company: CompanyDetails;
  vehicle: VehicleDetails;
  customer: CustomerDetails;
  items: RenderItem[];
  totalAmountPence: number;
  totalValuePence: number;
  totalVatPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  status: 'draft' | 'finalised' | 'void';
  calculationRuleId: CalculationRuleId | string;
  /**
   * Whether this invoice's rule puts VAT on its lines. The template reads this
   * rather than inspecting the rule id, so an invoice issued under the old
   * no-VAT rule renders exactly as it did -- without a VAT Rate column -- while
   * a new one renders with it.
   */
  showsVat: boolean;
}

export interface InvoiceListRow {
  id: string;
  /** Distinguish live generated invoices from archived historical uploads. */
  source?: 'generated' | 'historical';
  invoiceNumber: number | null;
  /** `15-12-26-1035`, `#1024`, or null for a draft. See invoiceNumberLabel(). */
  invoiceNumberLabel: string | null;
  invoiceDateISO: string;
  hasValidInvoiceDate?: boolean;
  customerName: string;
  registrationNumber: string;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  status: 'draft' | 'finalised' | 'void';
  /** Explicit payment status; historical rows with missing payment figures are `unknown`. */
  paymentStatus?: 'paid' | 'partially-paid' | 'unpaid' | 'unknown';
  conflictReason?: string | null;
  originalFilename?: string | null;
  createdAtISO: string;
  hasPdf: boolean;
  /**
   * The e-mail address this invoice carries, and the status of its most
   * recent delivery attempt if there has been one.
   *
   * Two fields rather than one, because the table has to tell apart three
   * states a single value would blur: an invoice that was never meant to be
   * e-mailed (no address at all), one that has an address and has not been
   * sent, and one that has been attempted. The first is the ordinary case
   * for most of this business's work and must not be drawn as a problem.
   */
  customerEmail: string;
  emailStatus: EmailDeliveryStatus | null;
  createdByName: string;
  createdById: string;
  /** Last change, which is what matters on a draft someone is still working on. */
  updatedAtISO: string;
  /**
   * Whether this viewer may delete this row. Decided on the server, where the
   * session and the role are, and sent as a plain boolean: the client needs to
   * know whether to draw a button, not how the rule works.
   */
  canDelete: boolean;
  /**
   * Whether this viewer may open this row in the editor, decided by the same
   * rule the editor route itself applies: it must still be a draft, and an
   * employee may only edit one they created.
   *
   * This is a drawing instruction, not an authorisation. The server refuses the
   * edit either way; sending the answer with the row simply stops the table
   * offering a pencil that leads to a refusal page.
   */
  canEdit: boolean;
  /**
   * Whether this viewer may void and reissue a finalised invoice from the list
   * (requires invoice:void and invoice:duplicate). Never shown on drafts or voided rows.
   */
  canCorrect: boolean;
}
