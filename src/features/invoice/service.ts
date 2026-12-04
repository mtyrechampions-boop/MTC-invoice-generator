import 'server-only';
import mongoose from 'mongoose';
import { connectToDatabase, supportsTransactions } from '@/lib/db';
import { Invoice, type InvoiceDoc } from '@/models/Invoice';
import {
  InvoiceCounter,
  INVOICE_NUMBER_COUNTER,
  INVOICE_NUMBER_SEED,
} from '@/models/InvoiceCounter';
import { CompanySettings, TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { storePdf, deletePdf } from '@/lib/gridfs';
import { generateInvoicePdf } from '@/lib/pdf';
import { recordAudit } from '@/lib/audit';
import { pdfFilename } from '@/lib/utils';
import {
  calculateInvoice,
  CALCULATION_RULES,
  type CalculationConfig,
  type CalculationRuleId,
  type RawInvoiceItem,
} from '@/features/calculations/engine';
import type { SessionUser } from '@/lib/auth';
import type { CompanyDetails, InvoiceRenderModel } from './types';
import type { InvoiceDraftInput } from '@/lib/validation';

export class InvoiceServiceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------

export async function getCompanySettings() {
  await connectToDatabase();
  const existing = await CompanySettings.findOne({ singleton: 'company' });
  if (existing) return existing;
  // First run: seed from the values transcribed off the Word template.
  return CompanySettings.create({ singleton: 'company' });
}

export function toCompanyDetails(settings: {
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
}): CompanyDetails {
  return {
    companyName: settings.companyName,
    companyRegistration: settings.companyRegistration,
    accountName: settings.accountName,
    sortCode: settings.sortCode,
    accountNumber: settings.accountNumber,
    phoneNumber: settings.phoneNumber,
    website: settings.website,
    email: settings.email,
    footerSafetyNotice: settings.footerSafetyNotice,
    footerPromoLine: settings.footerPromoLine,
    footerAddressLine: settings.footerAddressLine,
    logoPath: settings.logoPath || TEMPLATE_DEFAULTS.logoPath,
    watermarkPath: settings.watermarkPath || TEMPLATE_DEFAULTS.watermarkPath,
  };
}

export async function getCalculationConfig(): Promise<CalculationConfig> {
  const settings = await getCompanySettings();
  return {
    ruleId: settings.calculationRuleId as CalculationRuleId,
    vatRateBasisPoints: settings.vatRateBasisPoints,
    ruleConfirmed: settings.calculationRuleConfirmed,
  };
}

// --------------------------------------------------------------------------
// Invoice numbering
// --------------------------------------------------------------------------

/**
 * Make sure the counter document exists, seeded at 1020.
 *
 * `$setOnInsert` makes this idempotent, and the unique index on counterName
 * means concurrent callers cannot create two of them -- the loser just gets a
 * duplicate-key error, which is the success case here.
 */
async function ensureCounterSeeded(session?: mongoose.ClientSession): Promise<void> {
  try {
    await InvoiceCounter.updateOne(
      { counterName: INVOICE_NUMBER_COUNTER },
      {
        $setOnInsert: {
          counterName: INVOICE_NUMBER_COUNTER,
          currentValue: INVOICE_NUMBER_SEED,
        },
      },
      { upsert: true, session },
    );
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code !== 11000) throw err; // 11000 = another process seeded it first.
  }
}

/**
 * Allocate the next invoice number.
 *
 * Seeding and incrementing are kept separate on purpose. A single upsert-with-
 * `$inc` cannot both create the document at 1020 and increment it, and trying
 * to patch the value afterwards is a race: under concurrent finalisation several
 * callers read a half-seeded counter and correct it to the same number. So the
 * document is seeded first (idempotently), and allocation is then a plain atomic
 * `$inc` that can only ever hand out each value once.
 */
export async function allocateInvoiceNumber(
  session?: mongoose.ClientSession,
): Promise<number> {
  await connectToDatabase();
  await ensureCounterSeeded(session);

  const doc = await InvoiceCounter.findOneAndUpdate(
    { counterName: INVOICE_NUMBER_COUNTER },
    { $inc: { currentValue: 1 }, $set: { updatedAt: new Date() } },
    { new: true, session },
  );

  if (!doc) throw new InvoiceServiceError('Could not allocate an invoice number.', 500);
  return doc.currentValue;
}

export async function peekNextInvoiceNumber(): Promise<number> {
  await connectToDatabase();
  const doc = await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean();
  if (!doc || doc.currentValue < INVOICE_NUMBER_SEED) return INVOICE_NUMBER_SEED + 1;
  return doc.currentValue + 1;
}

// --------------------------------------------------------------------------
// Draft calculation
// --------------------------------------------------------------------------

function toRawItems(input: InvoiceDraftInput): RawInvoiceItem[] {
  return input.items.map((i) => ({
    partNumber: i.partNumber,
    description: i.description,
    quantity: i.quantity,
    price: i.price,
    grossOverride: i.grossOverride,
  }));
}

/** Apply the configured calculation rule to form input. */
export async function computeInvoiceFigures(input: InvoiceDraftInput) {
  const config = await getCalculationConfig();
  return { config, result: calculateInvoice(toRawItems(input), input.amountPaid, config) };
}

// --------------------------------------------------------------------------
// Render model
// --------------------------------------------------------------------------

export async function invoiceToRenderModel(invoice: InvoiceDoc): Promise<InvoiceRenderModel> {
  const company = invoice.companyDetailsSnapshot
    ? toCompanyDetails(invoice.companyDetailsSnapshot as unknown as CompanyDetails)
    : toCompanyDetails(await getCompanySettings());

  return {
    invoiceNumber: invoice.invoiceNumber ?? null,
    invoiceDateISO: new Date(invoice.invoiceDate).toISOString(),
    company,
    vehicle: {
      registrationNumber: invoice.vehicleDetails?.registrationNumber ?? '',
      vehicleModel: invoice.vehicleDetails?.vehicleModel ?? '',
      colour: invoice.vehicleDetails?.colour ?? '',
    },
    customer: {
      name: invoice.customerDetails?.name ?? '',
      address: invoice.customerDetails?.address ?? '',
    },
    items: (invoice.items ?? []).map((i) => ({
      partNumber: i.partNumber ?? '',
      description: i.description ?? '',
      quantity: i.quantity ?? '0',
      pricePence: i.pricePence ?? 0,
      valuePence: i.valuePence ?? 0,
      grossPence: i.grossPence ?? 0,
    })),
    totalAmountPence: invoice.totalAmountPence,
    amountPaidPence: invoice.amountPaidPence,
    balanceDuePence: invoice.balanceDuePence,
    status: invoice.status as 'draft' | 'finalised' | 'void',
    calculationRuleId: invoice.calculationRuleId,
  };
}

// --------------------------------------------------------------------------
// Drafts
// --------------------------------------------------------------------------

export async function createDraft(user: SessionUser, input: InvoiceDraftInput) {
  await connectToDatabase();
  const { config, result } = await computeInvoiceFigures(input);

  const invoice = await Invoice.create({
    invoiceNumber: null,
    invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
    status: 'draft',
    vehicleDetails: input.vehicle,
    customerDetails: input.customer,
    items: result.items,
    totalAmountPence: result.totalAmountPence,
    totalValuePence: result.totalValuePence,
    totalTaxPence: result.totalTaxPence,
    amountPaidPence: result.amountPaidPence,
    balanceDuePence: result.balanceDuePence,
    calculationRuleId: config.ruleId,
    calculationVatRateBasisPoints: config.vatRateBasisPoints,
    calculationVersion: result.engineVersion,
    createdBy: user.id,
    updatedBy: user.id,
  });

  await recordAudit({ action: 'invoice.draft-create', user, invoiceId: String(invoice._id) });
  return invoice;
}

export async function updateDraft(
  user: SessionUser,
  invoiceId: string,
  input: InvoiceDraftInput,
) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (invoice.status !== 'draft') {
    throw new InvoiceServiceError(
      'This invoice has been finalised and can no longer be edited. Void and reissue it instead.',
      409,
    );
  }

  const { config, result } = await computeInvoiceFigures(input);

  invoice.set({
    invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
    vehicleDetails: input.vehicle,
    customerDetails: input.customer,
    items: result.items,
    totalAmountPence: result.totalAmountPence,
    totalValuePence: result.totalValuePence,
    totalTaxPence: result.totalTaxPence,
    amountPaidPence: result.amountPaidPence,
    balanceDuePence: result.balanceDuePence,
    calculationRuleId: config.ruleId,
    calculationVatRateBasisPoints: config.vatRateBasisPoints,
    calculationVersion: result.engineVersion,
    updatedBy: user.id,
  });
  await invoice.save();

  await recordAudit({ action: 'invoice.draft-update', user, invoiceId });
  return invoice;
}

export async function deleteDraft(user: SessionUser, invoiceId: string) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (invoice.status !== 'draft') {
    throw new InvoiceServiceError('Only drafts can be deleted.', 409);
  }
  await invoice.deleteOne();
  await recordAudit({ action: 'invoice.draft-delete', user, invoiceId });
}

// --------------------------------------------------------------------------
// Finalisation
// --------------------------------------------------------------------------

export interface FinaliseOptions {
  allowOverpayment: boolean;
}

/**
 * Issue an invoice.
 *
 * Ordering matters, and is chosen so neither half of the pair can exist alone:
 *
 *   1. allocate the number (atomic, never reused)
 *   2. write the invoice as finalised, with its company snapshot
 *   3. render the PDF
 *   4. store the PDF in GridFS
 *   5. attach the GridFS id to the invoice
 *
 * If 3 or 4 fails, step 2 is rolled back (the invoice returns to draft) so there
 * is never a finalised invoice without its PDF. If 5 fails, the orphaned GridFS
 * file is deleted. The allocated number is deliberately NOT returned to the
 * counter -- gaps in the sequence are acceptable, duplicate numbers are not.
 *
 * On a replica set the whole thing runs in a transaction; on a standalone server
 * (a local dev MongoDB) the compensating path above gives the same guarantee.
 */
export async function finaliseInvoice(
  user: SessionUser,
  invoiceId: string,
  input: InvoiceDraftInput,
  options: FinaliseOptions,
) {
  await connectToDatabase();

  const config = await getCalculationConfig();
  if (!config.ruleConfirmed) {
    throw new InvoiceServiceError(
      'Invoices cannot be issued until an administrator confirms the VALUE/Gross calculation rule in Settings. ' +
        'See the note on the Settings page.',
      409,
    );
  }

  const rule = CALCULATION_RULES[config.ruleId];
  if (!rule) throw new InvoiceServiceError('The configured calculation rule is unknown.', 500);

  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (invoice.status === 'finalised') {
    throw new InvoiceServiceError('This invoice has already been finalised.', 409);
  }
  if (invoice.status === 'void') {
    throw new InvoiceServiceError('This invoice has been voided and cannot be finalised.', 409);
  }

  const result = calculateInvoice(toRawItems(input), input.amountPaid, config);

  if (result.amountPaidPence > result.totalAmountPence && !options.allowOverpayment) {
    throw new InvoiceServiceError(
      'Amount paid is more than the invoice total. Confirm the overpayment to continue.',
      400,
    );
  }

  const settings = await getCompanySettings();
  const snapshot = toCompanyDetails(settings);

  const useTransaction = await supportsTransactions();
  const session = useTransaction ? await mongoose.startSession() : null;

  let allocatedNumber: number | null = null;
  let pdfFileId: mongoose.Types.ObjectId | null = null;
  const previousStatus = invoice.status;

  try {
    if (session) session.startTransaction();

    allocatedNumber = await allocateInvoiceNumber(session ?? undefined);

    invoice.set({
      invoiceNumber: allocatedNumber,
      invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
      status: 'finalised',
      companyDetailsSnapshot: snapshot,
      vehicleDetails: input.vehicle,
      customerDetails: input.customer,
      items: result.items,
      totalAmountPence: result.totalAmountPence,
      totalValuePence: result.totalValuePence,
      totalTaxPence: result.totalTaxPence,
      amountPaidPence: result.amountPaidPence,
      balanceDuePence: result.balanceDuePence,
      calculationRuleId: config.ruleId,
      calculationVatRateBasisPoints: config.vatRateBasisPoints,
      calculationVersion: result.engineVersion,
      finalisedBy: user.id,
      finalisedAt: new Date(),
      updatedBy: user.id,
    });
    await invoice.save({ session: session ?? undefined });

    // Render from the saved document so the PDF can only ever reflect what was
    // actually stored.
    const model = await invoiceToRenderModel(invoice);
    const pdf = await generateInvoicePdf(model);

    pdfFileId = await storePdf(pdfFilename(allocatedNumber), pdf, {
      invoiceNumber: allocatedNumber,
      invoiceId: String(invoice._id),
      generatedBy: user.id,
      generatedAt: new Date().toISOString(),
      calculationRuleId: config.ruleId,
      calculationVersion: result.engineVersion,
      revision: 1,
    });

    invoice.set({ pdfFileId, pdfGeneratedAt: new Date() });
    await invoice.save({ session: session ?? undefined });

    if (session) await session.commitTransaction();
  } catch (err) {
    if (session) {
      await session.abortTransaction().catch(() => undefined);
    } else {
      // Compensate by hand on a standalone server.
      if (pdfFileId) await deletePdf(pdfFileId);
      await Invoice.updateOne(
        { _id: invoice._id },
        {
          $set: {
            status: previousStatus,
            invoiceNumber: null,
            pdfFileId: null,
            pdfGeneratedAt: null,
            finalisedAt: null,
            finalisedBy: null,
          },
        },
      ).catch(() => undefined);
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new InvoiceServiceError(`Finalisation failed and was rolled back: ${message}`, 500);
  } finally {
    if (session) await session.endSession();
  }

  await recordAudit({
    action: 'invoice.finalise',
    user,
    invoiceId,
    metadata: {
      invoiceNumber: allocatedNumber,
      totalAmountPence: result.totalAmountPence,
      calculationRuleId: config.ruleId,
      calculationVersion: result.engineVersion,
    },
  });

  return invoice;
}

// --------------------------------------------------------------------------
// Void and duplicate
// --------------------------------------------------------------------------

export async function voidInvoice(user: SessionUser, invoiceId: string, reason: string) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (invoice.status !== 'finalised') {
    throw new InvoiceServiceError('Only a finalised invoice can be voided.', 409);
  }

  // The issued PDF and its number are left untouched: voiding records that the
  // document should no longer be relied on, it does not erase that it existed.
  invoice.set({
    status: 'void',
    voidedBy: user.id,
    voidedAt: new Date(),
    voidReason: reason,
    updatedBy: user.id,
  });
  await invoice.save();

  await recordAudit({
    action: 'invoice.void',
    user,
    invoiceId,
    metadata: { invoiceNumber: invoice.invoiceNumber, reason },
  });
  return invoice;
}

/** Copy an invoice into a fresh draft. The original is never touched. */
export async function duplicateInvoice(user: SessionUser, invoiceId: string) {
  await connectToDatabase();
  const source = await Invoice.findById(invoiceId).lean();
  if (!source) throw new InvoiceServiceError('Invoice not found.', 404);

  const copy = await Invoice.create({
    invoiceNumber: null,
    invoiceDate: new Date(),
    status: 'draft',
    vehicleDetails: source.vehicleDetails,
    customerDetails: source.customerDetails,
    items: source.items,
    totalAmountPence: source.totalAmountPence,
    totalValuePence: source.totalValuePence,
    totalTaxPence: source.totalTaxPence,
    // A duplicate starts unpaid: carrying the original's payment across would
    // silently assert money was received against the new invoice.
    amountPaidPence: 0,
    balanceDuePence: source.totalAmountPence,
    calculationRuleId: source.calculationRuleId,
    calculationVatRateBasisPoints: source.calculationVatRateBasisPoints,
    calculationVersion: source.calculationVersion,
    duplicatedFromInvoiceId: source._id,
    createdBy: user.id,
    updatedBy: user.id,
  });

  await recordAudit({
    action: 'invoice.duplicate',
    user,
    invoiceId: String(copy._id),
    metadata: { duplicatedFrom: invoiceId, sourceInvoiceNumber: source.invoiceNumber },
  });
  return copy;
}
