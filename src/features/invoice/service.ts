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
import { Customer } from '@/models/Customer';
import { Vehicle } from '@/models/Vehicle';
import { storePdf, deletePdf } from '@/lib/gridfs';
import {
  storeInvoicePdf,
  rollbackStoredPdf,
  purgeInvoicePdf,
  type StoredPdf,
} from './pdf-storage';
import { appendPdfRevision, toObjectIdOrNull } from './pdf-revisions';
import { formatInvoiceNumber, invoiceNumberLabel } from './invoice-number';
import { generateInvoicePdf } from '@/lib/pdf';
import { recordAudit } from '@/lib/audit';
import { pdfFilename } from '@/lib/utils';
import {
  calculateInvoice,
  CALCULATION_RULES,
  DEFAULT_VAT_RATES_BASIS_POINTS,
  type CalculationConfig,
  type CalculationRuleId,
  type RawInvoiceItem,
} from '@/features/calculations/engine';
import type { SessionUser } from '@/lib/auth';
import {
  assertProductionWritesAllowed,
  isProductionReadOnlyMode,
} from '@/lib/write-guard';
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
  // In read-only mode, return an unsaved in-memory defaults instance instead
  // of writing a new document into the database.
  if (isProductionReadOnlyMode()) {
    return new CompanySettings({ singleton: 'company' });
  }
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
  assertProductionWritesAllowed('invoice:allocate-number');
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
  /**
   * The VAT rate comes from two places and no others: the rate on the line,
   * and the configured default for a line that carries none.
   *
   * There is deliberately no invoice-level rate in between. A third place to
   * set the same number is a third place for it to disagree with the other two,
   * and the line is where the rate belongs -- it is what the invoice prints.
   */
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
    invoiceNumberLabel: invoiceNumberLabel(invoice),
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

/**
 * The rate to put in the editor's VAT box when a saved line is re-opened.
 *
 * WHY THIS IS NOT SIMPLY `stored / 100`
 * ====================================
 *
 * `vatRateBasisPoints` is schema-defaulted to 0, so a stored 0 has two
 * entirely different meanings and the number alone cannot tell them apart.
 * Both exist in the live data:
 *
 *   #1024  rule gross-is-value-plus-line-vat, line 2000  -> rated at 20%
 *   #1023  rule gross-equals-value,           line 0     -> never rated at all
 *   #1021  rule gross-equals-value,           field ABSENT
 *
 * What separates them is the invoice's own recorded rule, not the line. A line
 * written while the invoice's rule did not use VAT carries no rate decision:
 * its 0 is the schema's default, and re-opening it must offer the current
 * default rather than silently declare the line zero-rated. A line written
 * under a VAT rule carries a real decision, and a deliberate 0% is as real as
 * 20% -- that is the case this function exists to protect, because reading it
 * as "unset" put the default back in the box and let a save add VAT nobody
 * asked for.
 *
 * Only a genuinely missing value falls back. Note that this requires the
 * invoice to be read with .lean(): a hydrated Mongoose document has already
 * applied the schema default, which turns an absent field into 0 before this
 * function can see it.
 */
export function editorVatRatePercent(
  storedBasisPoints: number | null | undefined,
  recordedRuleId: string | null | undefined,
  defaultVatRatePercent: string,
): string {
  if (!invoiceShowsVat(recordedRuleId ?? '')) return defaultVatRatePercent;
  if (storedBasisPoints === null || storedBasisPoints === undefined) {
    return defaultVatRatePercent;
  }
  return String(storedBasisPoints / 100);
}

// --------------------------------------------------------------------------
// Drafts
// --------------------------------------------------------------------------

/**
 * Resolve the optional customer and vehicle an invoice was prepared from.
 *
 * Three things are settled here, once, for every path that writes an invoice.
 *
 * A reference that names nothing is refused rather than stored: a dangling id
 * would show as an empty link on the profile and would quietly drop the invoice
 * out of that customer's history.
 *
 * A vehicle must belong to the customer it is sent with. This is the check that
 * stops one customer's name being paired with another customer's van -- whether
 * by a stale selection left behind in the form when the customer was changed,
 * or by a request with a hand-edited body. It is enforced here, on the server,
 * because the form resetting itself is a convenience and not a control.
 *
 * A vehicle sent with no customer is refused for the same reason: it would
 * attach the invoice to a vehicle, and so to an owner, that the invoice does
 * not claim.
 *
 * Returning nulls is a legitimate answer throughout. An invoice typed in
 * freehand references nothing, and always may.
 */
async function resolveLinks(input: InvoiceDraftInput): Promise<{
  customerId: string | null;
  vehicleId: string | null;
}> {
  const customerId = input.customerId ?? null;
  const vehicleId = input.vehicleId ?? null;

  if (!customerId && !vehicleId) return { customerId: null, vehicleId: null };

  if (vehicleId && !customerId) {
    throw new InvoiceServiceError(
      'A vehicle cannot be attached to an invoice without the customer it belongs to.',
      400,
    );
  }

  if (customerId) {
    const customer = await Customer.findById(customerId).select('_id').lean();
    if (!customer) throw new InvoiceServiceError('That customer no longer exists.', 400);
  }

  if (vehicleId) {
    const vehicle = await Vehicle.findById(vehicleId).select('customerId').lean();
    if (!vehicle) throw new InvoiceServiceError('That vehicle no longer exists.', 400);
    if (String(vehicle.customerId) !== String(customerId)) {
      throw new InvoiceServiceError(
        'That vehicle belongs to a different customer.',
        400,
      );
    }
  }

  return { customerId, vehicleId };
}

export async function createDraft(user: SessionUser, input: InvoiceDraftInput) {
  assertProductionWritesAllowed('invoice:create-draft');
  await connectToDatabase();
  const { config, result } = await computeInvoiceFigures(input);
  const links = await resolveLinks(input);

  const invoice = await Invoice.create({
    invoiceNumber: null,
    invoiceNumberFormatted: null,
    invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
    status: 'draft',
    vehicleDetails: input.vehicle,
    customerDetails: input.customer,
    customerId: links.customerId,
    vehicleId: links.vehicleId,
    items: result.items,
    totalAmountPence: result.totalAmountPence,
    totalValuePence: result.totalValuePence,
    totalTaxPence: result.totalTaxPence,
    totalVatPence: result.totalVatPence,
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
  assertProductionWritesAllowed('invoice:update-draft');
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
  const links = await resolveLinks(input);

  invoice.set({
    invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
    vehicleDetails: input.vehicle,
    customerDetails: input.customer,
    customerId: links.customerId,
    vehicleId: links.vehicleId,
    items: result.items,
    totalAmountPence: result.totalAmountPence,
    totalValuePence: result.totalValuePence,
    totalTaxPence: result.totalTaxPence,
    totalVatPence: result.totalVatPence,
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
  assertProductionWritesAllowed('invoice:delete-draft');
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
      excludeInvoiceId: invoiceId,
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
  assertProductionWritesAllowed('invoice:soft-delete');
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
  assertProductionWritesAllowed('invoice:restore');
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
  assertProductionWritesAllowed('invoice:finalise');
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
  const finalLinks = await resolveLinks(input);

  const useTransaction = await supportsTransactions();
  const session = useTransaction ? await mongoose.startSession() : null;

  let allocatedNumber: number | null = null;
  let pdfFileId: mongoose.Types.ObjectId | null = null;
  let stored: StoredPdf | null = null;
  const previousStatus = invoice.status;

  try {
    if (session) session.startTransaction();

    allocatedNumber = await allocateInvoiceNumber(session ?? undefined);

    /**
     * One instant, used twice: it is both when the invoice was issued and the
     * date inside its number. Reading the clock twice would let an invoice
     * finalised at 23:59:59.998 carry a number dated the next day, and a
     * number that disagrees with its own finalisedAt is not something anyone
     * could explain to the customer holding it.
     */
    const issuedAt = new Date();
    const formattedNumber = formatInvoiceNumber(allocatedNumber, issuedAt);

    invoice.set({
      invoiceNumber: allocatedNumber,
      invoiceNumberFormatted: formattedNumber,
      invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
      status: 'finalised',
      companyDetailsSnapshot: snapshot,
      vehicleDetails: input.vehicle,
      customerDetails: input.customer,
      customerId: finalLinks.customerId,
      vehicleId: finalLinks.vehicleId,
      items: result.items,
      totalAmountPence: result.totalAmountPence,
      totalValuePence: result.totalValuePence,
      totalTaxPence: result.totalTaxPence,
      totalVatPence: result.totalVatPence,
      amountPaidPence: result.amountPaidPence,
      balanceDuePence: result.balanceDuePence,
      calculationRuleId: config.ruleId,
      calculationVatRateBasisPoints: config.vatRateBasisPoints,
      calculationVersion: result.engineVersion,
      finalisedBy: user.id,
      finalisedAt: issuedAt,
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

    const generatedAt = new Date();
    invoice.set({
      pdfFileId,
      pdfGeneratedAt: generatedAt,
      pdfStorage: stored.cloudinary,
      pdfStorageError: stored.cloudinaryError,
      pdfRevisions: appendPdfRevision(invoice.pdfRevisions ?? [], {
        revision: 1,
        gridFsFileId: pdfFileId,
        cloudinaryPublicId: stored.cloudinary?.publicId ?? null,
        generatedAt,
        generatedBy: toObjectIdOrNull(user.id),
        invoiceId: invoice._id,
      }),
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
      if (pdfFileId) {
        await deletePdf(pdfFileId, { excludeInvoiceId: String(invoice._id) }).catch(
          async (cleanupErr) => {
            await recordAudit({
              action: 'invoice.pdf-cleanup-failed',
              user,
              invoiceId: String(invoice._id),
              metadata: {
                problem: `stored file ${String(pdfFileId)}: ${
                  cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
                }`,
              },
            }).catch(() => undefined);
          },
        );
      }
      await Invoice.updateOne(
        { _id: invoice._id },
        {
          $set: {
            status: previousStatus,
            invoiceNumber: null,
            invoiceNumberFormatted: null,
            pdfFileId: null,
            pdfGeneratedAt: null,
            pdfStorage: null,
            pdfStorageError: null,
            pdfRevisions: [],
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

  /**
   * AUTOMATIC DELIVERY, AND WHY IT IS THE LAST THING THAT HAPPENS
   * =============================================================
   *
   * Everything above has already committed: the number is allocated, the
   * document is saved, the PDF is in both stores and the audit entry is
   * written. The invoice is issued. Only then is an e-mail considered, so
   * that there is no path by which a delivery problem can roll back, block
   * or even delay an invoice that is already correct.
   *
   * The trigger is the presence of an address on the invoice and nothing
   * else. No flag, no checkbox, no confirmation step -- an invoice with no
   * e-mail returns from autoSendInvoiceEmail having touched no collection
   * and called no service, which is the ordinary case for most of the work
   * this business invoices.
   *
   * The import is dynamic on purpose. The e-mail service reads the company
   * settings and the stored PDF through this module, so a static import
   * would make the two files a cycle. Deferring it to the one line that
   * needs it keeps the module graph acyclic and keeps the e-mail code out of
   * every bundle that merely finalises nothing.
   */
  const { autoSendInvoiceEmail } = await import('@/features/email/service');
  await autoSendInvoiceEmail(invoice, user);

  return invoice;
}

// --------------------------------------------------------------------------
// Void and duplicate
// --------------------------------------------------------------------------

export async function voidInvoice(user: SessionUser, invoiceId: string, reason: string) {
  assertProductionWritesAllowed('invoice:void');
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
  assertProductionWritesAllowed('invoice:duplicate');
  await connectToDatabase();
  const source = await Invoice.findById(invoiceId).lean();
  if (!source) throw new InvoiceServiceError('Invoice not found.', 404);

  const copy = await Invoice.create({
    invoiceNumber: null,
    invoiceNumberFormatted: null,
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
    calculationRuleId: source.calculationRuleId,
    calculationVatRateBasisPoints: source.calculationVatRateBasisPoints,
    calculationVersion: source.calculationVersion,
    // The copy is prepared for the same customer and vehicle, which is the
    // point of duplicating: the work is being repeated for the same van.
    customerId: source.customerId ?? null,
    vehicleId: source.vehicleId ?? null,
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
