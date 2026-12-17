import 'server-only';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { Invoice } from '@/models/Invoice';

/**
 * Shared normalisation & eligibility rules for combining HistoricalInvoice
 * records with generated Invoice analytics and unified history.
 *
 * Reads ONLY lightweight document metadata projections — never loads PDFs or
 * GridFS streams.
 */

export type NormalizedPaymentStatus = 'paid' | 'partially-paid' | 'unpaid' | 'unknown';

export interface NormalizedHistoricalRecord {
  id: string;
  invoiceNumber: string | null;
  invoiceNumberNumeric: number | null;
  invoiceDate: Date | null;
  customerName: string;
  customerEmail: string;
  vehicleRegistration: string;
  totalAmountPence: number | null;
  amountPaidPence: number | null;
  balanceDuePence: number | null;
  paymentStatus: NormalizedPaymentStatus;
  uploadedAt: Date;
  createdById: string;
  originalFilename: string;
  hasCollisionConflict: boolean;
  conflictReason: string | null;
  hasValidInvoiceDate: boolean;
  hasVerifiedFinancials: boolean;
}

export function monthKeyUTC(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthLabelUTC(dateOrKey: Date | string): string {
  if (typeof dateOrKey === 'string') {
    if (dateOrKey === 'undated') return 'Undated / Needs Review';
    const [y, m] = dateOrKey.split('-').map(Number);
    const dt = new Date(Date.UTC(y || 2000, (m || 1) - 1, 1));
    return dt.toLocaleDateString('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return dateOrKey.toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function isValidRealDate(d: unknown): d is Date {
  if (!(d instanceof Date)) return false;
  const ms = d.getTime();
  if (!Number.isFinite(ms)) return false;
  const yr = d.getUTCFullYear();
  return yr >= 1990 && yr <= 2100;
}

function normalizeNumberKey(invoiceNumber: string | null | undefined): string | null {
  if (!invoiceNumber) return null;
  const clean = invoiceNumber.trim().toLowerCase().replace(/^#/, '');
  return clean || null;
}

/**
 * Resolve verified financial figures & payment state for an imported historical
 * invoice without guessing unpaid when payment fields are missing.
 */
export function evaluateHistoricalFinancials(doc: {
  totalAmountPence?: number | null;
  amountPaidPence?: number | null;
  balanceDuePence?: number | null;
  hasCollisionConflict: boolean;
}): {
  totalPence: number | null;
  paidPence: number | null;
  balancePence: number | null;
  paymentStatus: NormalizedPaymentStatus;
  hasVerifiedFinancials: boolean;
} {
  if (doc.hasCollisionConflict) {
    return {
      totalPence: doc.totalAmountPence ?? null,
      paidPence: doc.amountPaidPence ?? null,
      balancePence: doc.balanceDuePence ?? null,
      paymentStatus: 'unknown',
      hasVerifiedFinancials: false,
    };
  }

  const totalPence =
    typeof doc.totalAmountPence === 'number' &&
    Number.isFinite(doc.totalAmountPence) &&
    doc.totalAmountPence >= 0
      ? Math.round(doc.totalAmountPence)
      : null;

  if (totalPence === null) {
    return {
      totalPence: null,
      paidPence: null,
      balancePence: null,
      paymentStatus: 'unknown',
      hasVerifiedFinancials: false,
    };
  }

  const rawPaid =
    typeof doc.amountPaidPence === 'number' &&
    Number.isFinite(doc.amountPaidPence) &&
    doc.amountPaidPence >= 0
      ? Math.round(doc.amountPaidPence)
      : null;

  const rawBalance =
    typeof doc.balanceDuePence === 'number' && Number.isFinite(doc.balanceDuePence)
      ? Math.round(doc.balanceDuePence)
      : null;

  // Compute complementary payment value only when at least one payment/balance figure was verified.
  const paidPence =
    rawPaid !== null
      ? rawPaid
      : rawBalance !== null
        ? Math.max(0, totalPence - Math.max(0, rawBalance))
        : null;

  const balancePence =
    rawBalance !== null
      ? Math.max(0, rawBalance)
      : rawPaid !== null
        ? Math.max(0, totalPence - rawPaid)
        : null;

  if (paidPence === null || balancePence === null) {
    // Total is known, but payment state is unverified: do not assume unpaid or inflate outstanding!
    return {
      totalPence,
      paidPence: null,
      balancePence: null,
      paymentStatus: 'unknown',
      hasVerifiedFinancials: true,
    };
  }

  if (balancePence <= 0 && totalPence > 0) {
    return {
      totalPence,
      paidPence,
      balancePence: 0,
      paymentStatus: 'paid',
      hasVerifiedFinancials: true,
    };
  }
  if (totalPence === 0 && paidPence === 0 && balancePence === 0) {
    return {
      totalPence: 0,
      paidPence: 0,
      balancePence: 0,
      paymentStatus: 'paid',
      hasVerifiedFinancials: true,
    };
  }
  if (paidPence > 0) {
    return {
      totalPence,
      paidPence,
      balancePence,
      paymentStatus: 'partially-paid',
      hasVerifiedFinancials: true,
    };
  }

  return {
    totalPence,
    paidPence: 0,
    balancePence,
    paymentStatus: 'unpaid',
    hasVerifiedFinancials: true,
  };
}

/**
 * Load all imported historical invoices using lightweight metadata projection and
 * perform live duplicate/collision checks against both existing generated
 * invoices and previously seen historical invoice numbers.
 */
export async function loadNormalizedImportedHistoricalRecords(): Promise<
  NormalizedHistoricalRecord[]
> {
  const [historicalDocs, liveNumbers] = await Promise.all([
    HistoricalInvoice.find(
      { reviewStatus: 'imported' },
      {
        invoiceNumber: 1,
        invoiceNumberNumeric: 1,
        invoiceDate: 1,
        customerName: 1,
        customerEmail: 1,
        vehicleRegistration: 1,
        totalAmountPence: 1,
        amountPaidPence: 1,
        balanceDuePence: 1,
        uploadedAt: 1,
        uploadedBy: 1,
        originalFilename: 1,
        duplicateConflict: 1,
      },
    )
      .sort({ uploadedAt: 1, _id: 1 })
      .lean(),
    Invoice.find(
      {
        deletedAt: null,
        $or: [
          { invoiceNumber: { $type: 'number' } },
          { invoiceNumberFormatted: { $type: 'string' } },
        ],
      },
      { invoiceNumber: 1, invoiceNumberFormatted: 1 },
    ).lean(),
  ]);

  if (historicalDocs.length === 0) return [];

  const liveNumericSet = new Set<number>();
  const liveStringSet = new Set<string>();
  for (const inv of liveNumbers) {
    if (typeof inv.invoiceNumber === 'number') liveNumericSet.add(inv.invoiceNumber);
    const fmtKey = normalizeNumberKey(inv.invoiceNumberFormatted);
    if (fmtKey) liveStringSet.add(fmtKey);
  }

  const seenHistoricalNums = new Set<number>();
  const seenHistoricalKeys = new Set<string>();

  return historicalDocs.map((doc) => {
    const invNum = doc.invoiceNumber ?? null;
    const invNumeric = typeof doc.invoiceNumberNumeric === 'number' ? doc.invoiceNumberNumeric : null;
    const strKey = normalizeNumberKey(invNum);

    const collidesLive =
      (invNumeric !== null && liveNumericSet.has(invNumeric)) ||
      (strKey !== null && liveStringSet.has(strKey));

    const dupWithEarlierHistorical =
      (invNumeric !== null && seenHistoricalNums.has(invNumeric)) ||
      (strKey !== null && seenHistoricalKeys.has(strKey));

    if (invNumeric !== null) seenHistoricalNums.add(invNumeric);
    if (strKey !== null) seenHistoricalKeys.add(strKey);

    const hasHashDup = Boolean(doc.duplicateConflict?.hasDuplicateFileHash);
    const flaggedDup = Boolean(doc.duplicateConflict?.hasDuplicateInvoiceNumber);
    const hasCollisionConflict =
      collidesLive || dupWithEarlierHistorical || hasHashDup || flaggedDup;

    let conflictReason: string | null = doc.duplicateConflict?.reason ?? null;
    if (!conflictReason) {
      if (collidesLive) {
        conflictReason = `Collides with existing generated invoice (${invNum ?? `#${invNumeric}`}). Excluded from dashboard totals.`;
      } else if (dupWithEarlierHistorical) {
        conflictReason = `Duplicate historical invoice number (${invNum ?? `#${invNumeric}`}).`;
      }
    }

    const parsedDate = doc.invoiceDate ? new Date(doc.invoiceDate) : null;
    const hasValidInvoiceDate = isValidRealDate(parsedDate);

    const financials = evaluateHistoricalFinancials({
      totalAmountPence: doc.totalAmountPence,
      amountPaidPence: doc.amountPaidPence,
      balanceDuePence: doc.balanceDuePence,
      hasCollisionConflict,
    });

    return {
      id: String(doc._id),
      invoiceNumber: invNum,
      invoiceNumberNumeric: invNumeric,
      invoiceDate: hasValidInvoiceDate ? parsedDate : null,
      customerName: doc.customerName ?? '',
      customerEmail: doc.customerEmail ?? '',
      vehicleRegistration: doc.vehicleRegistration ?? '',
      totalAmountPence: financials.totalPence,
      amountPaidPence: financials.paidPence,
      balanceDuePence: financials.balancePence,
      paymentStatus: financials.paymentStatus,
      uploadedAt: new Date(doc.uploadedAt),
      createdById: String(doc.uploadedBy),
      originalFilename: doc.originalFilename,
      hasCollisionConflict,
      conflictReason,
      hasValidInvoiceDate,
      hasVerifiedFinancials: financials.hasVerifiedFinancials,
    };
  });
}
