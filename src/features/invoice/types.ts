import type { CalculationRuleId } from '@/features/calculations/engine';

/** The company details printed on an invoice. */
export interface CompanyDetails {
  companyName: string;
  companyRegistration: string;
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
}

/**
 * Everything the template needs to draw a page. Deliberately plain data so the
 * identical object can come from unsaved form state (live preview) or from a
 * finalised database record (PDF), guaranteeing the two cannot drift apart.
 */
export interface InvoiceRenderModel {
  /** Null for a draft that has not been allocated a number yet. */
  invoiceNumber: number | null;
  invoiceDateISO: string;
  company: CompanyDetails;
  vehicle: VehicleDetails;
  customer: CustomerDetails;
  items: RenderItem[];
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  status: 'draft' | 'finalised' | 'void';
  calculationRuleId: CalculationRuleId | string;
}

export interface InvoiceListRow {
  id: string;
  invoiceNumber: number | null;
  invoiceDateISO: string;
  customerName: string;
  registrationNumber: string;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  status: 'draft' | 'finalised' | 'void';
  createdAtISO: string;
  hasPdf: boolean;
  createdByName: string;
}
