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
import {
  storeInvoicePdf,
  rollbackStoredPdf,
  purgeInvoicePdf,
  type StoredPdf,
} from './pdf-storage';
import { generateInvoicePdf } from '@/lib/pdf';
import { recordAudit } from '@/lib/audit';
import { pdfFilename } from '@/lib/utils';
import {
  calculateInvoice,
  CALCULATION_RULES,
  DEFAULT_VAT_RATES_BASIS_POINTS,
  assertValidVatRate,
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
  vatNumber?: string | null;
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
    // Optional in the input because an invoice snapshotted before the VAT
    // number existed does not carry one. Empty, not the current default: that
    // invoice genuinely had no VAT number on it, and back-filling today's
    // number would rewrite a document that has already been sent.
    vatNumber: settings.vatNumber ?? '',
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

/**
 * The VAT rates the invoice editor offers, as the percentage strings a
 * <select> holds.
 *
 * Formatted here rather than in the component so that the server decides what
 * is on offer: a rate that is not in Settings cannot appear in the dropdown,
 * and the editor has no way to invent one. The default is included in the list
 * even if Settings somehow lost it, because a default that is not selectable
 * would silently apply a rate nobody can see.
 */
export async function getVatOptions(): Promise<{
  vatRatesPercent: string[];
  defaultVatRatePercent: string;
}> {
  const settings = await getCompanySettings();
  const asPercent = (bp: number) => String(bp / 100);
  const configured = Array.isArray(settings.vatRatesBasisPoints) && settings.vatRatesBasisPoints.length
    ? [...settings.vatRatesBasisPoints]
    : [...DEFAULT_VAT_RATES_BASIS_POINTS];
  const withDefault = [...new Set([...configured, settings.vatRateBasisPoints])].sort((x, y) => x - y);
  return {
    vatRatesPercent: withDefault.map(asPercent),
    defaultVatRatePercent: asPercent(settings.vatRateBasisPoints),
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
    // undefined, not 0, when the form sent nothing: the engine then applies the
    // invoice default. A literal 0 means the employee chose zero-rated.
    vatRateBasisPoints: i.vatRateBasisPoints,
  }));
}

/** Apply the configured calculation rule to form input. */
export async function computeInvoiceFigures(input: InvoiceDraftInput) {
  const settings = await getCalculationConfig();
  /**
   * The invoice's own VAT rate takes precedence over the configured default.
   *
   * This is a FALLBACK rate, not a second charge: the engine applies VAT once
   * per line, at the line's own rate where it has one and at this rate where it
   * does not. There is no invoice-level VAT added on top of the lines -- the
   * invoice VAT total is the sum of the line VAT amounts and nothing else, so
   * no amount can be taxed twice.
   *
   * It is validated the same way a line rate is, because it reaches the same
   * arithmetic and a bad rate here would be just as wrong.
   */
  const config =
    input.vatRateBasisPoints === undefined
      ? settings
      : { ...settings, vatRateBasisPoints: input.vatRateBasisPoints };
  if (input.vatRateBasisPoints !== undefined) {
    assertValidVatRate(input.vatRateBasisPoints, 'Invoice VAT rate');
  }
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
      vatRateBasisPoints: i.vatRateBasisPoints ?? 0,
      vatPence: i.vatPence ?? 0,
    })),
    totalAmountPence: invoice.totalAmountPence,
    totalValuePence: invoice.totalValuePence ?? invoice.totalAmountPence,
    // Fall back to the derived figure for an invoice stored before the field
    // existed, rather than reporting zero VAT on an invoice that charged it.
    totalVatPence: invoice.totalVatPence ?? invoice.totalTaxPence ?? 0,
    amountPaidPence: invoice.amountPaidPence,
    balanceDuePence: invoice.balanceDuePence,
    status: invoice.status as 'draft' | 'finalised' | 'void',
    calculationRuleId: invoice.calculationRuleId,
    showsVat: invoiceShowsVat(invoice.calculationRuleId),
  };
}

/**
 * Whether an invoice calculated under a given rule shows VAT on its lines.
 *
 * Read from the rule the invoice RECORDS, never from the rule currently
 * configured -- that is what keeps #1022, issued under gross-equals-value,
 * rendering without a VAT column after the business switched to charging VAT.
 */
export function invoiceShowsVat(ruleId: string): boolean {
  return CALCULATION_RULES[ruleId as CalculationRuleId]?.usesVatRate === true;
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
    totalVatPence: result.totalVatPence,
    amountPaidPence: result.amountPaidPence,
    balanceDuePence: result.balanceDuePence,
    vatInAmountPaidPence: result.vatInAmountPaidPence,
    vatInBalanceDuePence: result.vatInBalanceDuePence,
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
    totalVatPence: result.totalVatPence,
    amountPaidPence: result.amountPaidPence,
    balanceDuePence: result.balanceDuePence,
    vatInAmountPaidPence: result.vatInAmountPaidPence,
    vatInBalanceDuePence: result.vatInBalanceDuePence,
    calculationRuleId: config.ruleId,
    calculationVatRateBasisPoints: config.vatRateBasisPoints,
    calculationVersion: result.engineVersion,
    updatedBy: user.id,
  });
  await invoice.save();

  await recordAudit({ action: 'invoice.draft-update', user, invoiceId });
  return invoice;
}

/**
 * Delete a draft, and any PDF it somehow carries.
 *
 * A draft should never have a stored PDF -- only finalisation stores one -- but
 * a duplicated or half-rolled-back record could, and a stored invoice PDF holds
 * a customer's name, address and registration. So storage is cleared first and
 * the record is removed only once it is gone: deleting the record first would
 * destroy the only pointer to the file, leaving customer data in a bucket with
 * nothing in the system that knows it is there.
 *
 * If storage will not let go of the file, the deletion is refused rather than
 * completed half way. That is the safe direction to fail in, and the person can
 * retry once storage is reachable.
 */
export async function deleteDraft(user: SessionUser, invoiceId: string) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (invoice.status !== 'draft') {
    throw new InvoiceServiceError('Only drafts can be deleted.', 409);
  }

  if (invoice.pdfStorage?.publicId || invoice.pdfFileId) {
    const problems = await purgeInvoicePdf({
      publicId: invoice.pdfStorage?.publicId ?? null,
      gridFsFileId: invoice.pdfFileId,
    });
    if (problems.length > 0) {
      for (const problem of problems) {
        await recordAudit({
          action: 'invoice.pdf-cleanup-failed',
          user,
          invoiceId,
          metadata: { problem },
        }).catch(() => undefined);
      }
      throw new InvoiceServiceError(
        'The PDF stored for this draft could not be removed, so the draft was left in place. Please try again shortly.',
        503,
      );
    }
  }

  await invoice.deleteOne();
  await recordAudit({ action: 'invoice.draft-delete', user, invoiceId });
}

/**
 * Delete an issued invoice.
 *
 * SOFT, DELIBERATELY. An issued invoice has a number that was given to a
 * customer. It may be in their accounts, on a bank statement, in a VAT return
 * and in HMRC's expectations of this business. Destroying the only record of it
 * because a list looks untidy is not a trade a button should be able to make, so
 * the record and its audit trail stay and the invoice leaves the books.
 *
 * WHAT ACTUALLY GOES. The Cloudinary copy of the PDF is deleted, because that is
 * the copy sitting in a third-party account and the one the brief asks to
 * remove. The database copy is kept, which is what makes this recoverable: a
 * restored invoice still has its document, byte for byte. Order matters —
 * storage first, record second — because the record is the only pointer to the
 * file, and marking it deleted first would leave a customer's invoice in a
 * bucket with nothing in the system that knows it is there.
 *
 * IF STORAGE REFUSES. Nothing is marked. The caller gets an error, the invoice
 * is untouched, and the operation can be retried. Half-deleting an invoice is
 * worse than not deleting it.
 *
 * The invoice number is never released. See InvoiceCounter: allocation is a
 * monotonic $inc, so a deleted number is simply spent, and the next invoice
 * carries on from the highest ever issued. Numbering gaps are acceptable;
 * two invoices sharing a number is not.
 */
export async function softDeleteInvoice(
  user: SessionUser,
  invoiceId: string,
  reason?: string,
) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);

  if (invoice.status === 'draft') {
    // Drafts have no number and are not part of the invoice record, so they are
    // removed outright by deleteDraft rather than kept as a deleted invoice.
    throw new InvoiceServiceError(
      'This is a draft. Delete it from the draft list instead.',
      409,
    );
  }
  if (invoice.deletedAt) {
    throw new InvoiceServiceError('This invoice has already been deleted.', 409);
  }

  const publicId = invoice.pdfStorage?.publicId ?? null;
  if (publicId) {
    const problems = await purgeInvoicePdf({ publicId });
    if (problems.length > 0) {
      for (const problem of problems) {
        await recordAudit({
          action: 'invoice.pdf-cleanup-failed',
          user,
          invoiceId,
          metadata: { problem, during: 'invoice.delete' },
        }).catch(() => undefined);
      }
      throw new InvoiceServiceError(
        'The stored PDF could not be removed, so the invoice was left in place. Please try again shortly.',
        503,
      );
    }
  }

  invoice.set({
    deletedAt: new Date(),
    deletedBy: user.id,
    deletionReason: reason?.trim() ? reason.trim().slice(0, 500) : null,
    // The Cloudinary asset is gone, so the record must not keep claiming it has
    // one. The database copy stays, and reading falls back to it.
    pdfStorage: null,
    pdfStorageError: publicId
      ? 'The Cloudinary copy was removed when this invoice was deleted. The database copy is retained.'
      : invoice.pdfStorageError,
    updatedBy: user.id,
  });
  await invoice.save();

  await recordAudit({
    action: 'invoice.delete',
    user,
    invoiceId,
    metadata: {
      invoiceNumber: invoice.invoiceNumber,
      previousStatus: invoice.status,
      cloudinaryAssetRemoved: Boolean(publicId),
      reason: reason?.trim() || null,
    },
  });

  return invoice;
}

/**
 * Put a deleted invoice back.
 *
 * The point of soft deletion. The document is still in the database, so a
 * restored invoice is complete; what it does not get back is its Cloudinary
 * copy, which was deleted. Regenerating the PDF would re-upload one, and that is
 * a separate, deliberate act.
 */
export async function restoreInvoice(user: SessionUser, invoiceId: string) {
  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) throw new InvoiceServiceError('Invoice not found.', 404);
  if (!invoice.deletedAt) {
    throw new InvoiceServiceError('This invoice has not been deleted.', 409);
  }

  invoice.set({
    deletedAt: null,
    deletedBy: null,
    deletionReason: null,
    updatedBy: user.id,
  });
  await invoice.save();

  await recordAudit({
    action: 'invoice.restore',
    user,
    invoiceId,
    metadata: { invoiceNumber: invoice.invoiceNumber },
  });

  return invoice;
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
  let stored: StoredPdf | null = null;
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
      totalVatPence: result.totalVatPence,
      amountPaidPence: result.amountPaidPence,
      balanceDuePence: result.balanceDuePence,
      vatInAmountPaidPence: result.vatInAmountPaidPence,
      vatInBalanceDuePence: result.vatInBalanceDuePence,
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

    // Compress, validate, store in the database, then upload to Cloudinary.
    // Nothing is recorded on the invoice until the upload has been confirmed,
    // so the invoice can never carry a URL that does not resolve.
    stored = await storeInvoicePdf(pdf, {
      invoiceId: String(invoice._id),
      invoiceNumber: allocatedNumber,
      generatedBy: user.id,
      calculationRuleId: config.ruleId,
      calculationVersion: result.engineVersion,
      revision: 1,
    });
    pdfFileId = stored.gridFsFileId;

    invoice.set({
      pdfFileId,
      pdfGeneratedAt: new Date(),
      pdfStorage: stored.cloudinary,
      pdfStorageError: stored.cloudinaryError,
    });
    await invoice.save({ session: session ?? undefined });

    if (session) await session.commitTransaction();
  } catch (err) {
    /**
     * A database transaction can roll back the invoice document; it cannot roll
     * back an upload that already happened. So the stored PDF is removed from
     * both stores explicitly, on either path, or the account accumulates files
     * for invoices that were never issued.
     */
    if (stored) {
      const problems = await rollbackStoredPdf(stored);
      for (const problem of problems) {
        await recordAudit({
          action: 'invoice.pdf-cleanup-failed',
          user,
          invoiceId: String(invoice._id),
          metadata: { problem },
        }).catch(() => undefined);
      }
      pdfFileId = null;
    }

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
            pdfStorage: null,
            pdfStorageError: null,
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
    totalVatPence: source.totalVatPence ?? source.totalTaxPence,
    // A duplicate starts unpaid: carrying the original's payment across would
    // silently assert money was received against the new invoice.
    amountPaidPence: 0,
    balanceDuePence: source.totalAmountPence,
    vatInAmountPaidPence: 0,
    vatInBalanceDuePence: source.totalVatPence ?? source.totalTaxPence,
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
