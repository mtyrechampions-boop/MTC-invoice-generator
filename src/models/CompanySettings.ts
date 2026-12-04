import { Schema, model, models, type InferSchemaType, type Model } from 'mongoose';
import {
  DEFAULT_CALCULATION_CONFIG,
  DEFAULT_VAT_RATES_BASIS_POINTS,
} from '@/features/calculations/engine';

/**
 * Single-document collection holding the company details that pre-fill every new
 * invoice, plus the invoice calculation configuration.
 *
 * Changing these values affects NEW invoices only. Finalised invoices carry their
 * own frozen `companyDetailsSnapshot`.
 *
 * The defaults below are transcribed verbatim from the supplied Word template --
 * see docs/TEMPLATE-AUDIT.md section 5.
 */

export const TEMPLATE_DEFAULTS = {
  // Display name, shown in the application and stored on each invoice.
  // Deliberately without "Ltd." -- see the note on footerAddressLine, which
  // keeps the full registered name because that line is a legal disclosure.
  companyName: 'Mobile Tyre Champions',
  companyRegistration: '17121937',
  /**
   * VAT registration number, from the template of 3 December 2026
   * (`VAT NO.: 534278677`).
   *
   * Its presence is why the invoice now charges VAT: a business that prints a
   * VAT number on its invoices is VAT registered, and a UK VAT-registered
   * business must show that number on every invoice it issues. Editable, and
   * blanking it hides the line -- so an installation that is not VAT registered
   * can still use the application.
   */
  vatNumber: '534278677',
  accountName: 'MOBILE TYRE CHAMPIONS',
  sortCode: '60-01-08',
  accountNumber: '42606519',
  phoneNumber: '0207 101 3856',
  website: 'www.mobiletyrechampions.com',
  email: 'info@mobiletyrechampions.com',
  footerSafetyNotice:
    'Where applicable, please check wheel nut or bolt torque after 30 miles or 30 minutes.',
  footerPromoLine:
    'Follow us on Facebook & Instagram for Exclusive Promotions and Offers 24/7 Tyre Help Across London',
  // Two notes on this line:
  //
  // 1. "Hempshire" is reproduced exactly as supplied in the template. It is very
  //    likely meant to be "Hampshire" -- flagged for client confirmation in
  //    docs/OPEN-QUESTIONS.md. It is editable here, deliberately not corrected.
  //
  // 2. It keeps the FULL registered name, "Mobile Tyre Champions Ltd.", even
  //    though the display name above drops the "Ltd.". A limited company must
  //    disclose its full registered name on its business documents (Companies
  //    Act 2006 s.82 and the Trading Disclosures Regulations 2015), and this
  //    footer is that disclosure on the invoice. Removing "Ltd." here would be
  //    a change to the registered business details, not to branding.
  footerAddressLine:
    'Mobile Tyre Champions Ltd. Flat 2, Allderman House, 78A Grosvenor Road, Aldershot, Hempshire GU11 3HY',
  logoPath: '/assets/mtc-logo.png',
  watermarkPath: '/assets/mtc-watermark.png',
} as const;

const companySettingsSchema = new Schema(
  {
    /** Guarantees exactly one settings document. */
    singleton: { type: String, required: true, default: 'company', immutable: true },

    companyName: { type: String, required: true, default: TEMPLATE_DEFAULTS.companyName, maxlength: 200 },
    companyRegistration: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.companyRegistration,
      maxlength: 40,
    },
    /**
     * VAT registration number. Not required: an installation that is not VAT
     * registered sets it empty, and the invoice then omits the line rather than
     * printing a label with nothing after it.
     */
    vatNumber: { type: String, default: TEMPLATE_DEFAULTS.vatNumber, trim: true, maxlength: 40 },
    accountName: { type: String, required: true, default: TEMPLATE_DEFAULTS.accountName, maxlength: 120 },
    sortCode: { type: String, required: true, default: TEMPLATE_DEFAULTS.sortCode, maxlength: 20 },
    accountNumber: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.accountNumber,
      maxlength: 20,
    },
    phoneNumber: { type: String, required: true, default: TEMPLATE_DEFAULTS.phoneNumber, maxlength: 40 },
    website: { type: String, required: true, default: TEMPLATE_DEFAULTS.website, maxlength: 200 },
    email: { type: String, required: true, default: TEMPLATE_DEFAULTS.email, maxlength: 254 },

    footerSafetyNotice: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.footerSafetyNotice,
      maxlength: 300,
    },
    footerPromoLine: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.footerPromoLine,
      maxlength: 300,
    },
    footerAddressLine: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.footerAddressLine,
      maxlength: 300,
    },

    logoPath: { type: String, required: true, default: TEMPLATE_DEFAULTS.logoPath, maxlength: 300 },
    watermarkPath: {
      type: String,
      required: true,
      default: TEMPLATE_DEFAULTS.watermarkPath,
      maxlength: 300,
    },

    // --- Invoice calculation configuration (see features/calculations/engine.ts) ---
    calculationRuleId: { type: String, required: true, default: DEFAULT_CALCULATION_CONFIG.ruleId },
    vatRateBasisPoints: {
      type: Number,
      required: true,
      default: DEFAULT_CALCULATION_CONFIG.vatRateBasisPoints,
      min: 0,
      max: 10000,
    },
    /**
     * The VAT rates offered in the per-line dropdown, in basis points.
     *
     * A list rather than a free-text box on every row: the rates a business
     * charges are a short, deliberate set, and picking from them is both faster
     * and harder to get wrong than typing "20" and meaning 20%. An
     * administrator manages the list in Settings. A custom rate is added to the
     * list, so it is available on every later invoice too, and the rate stored
     * on a line is the number itself -- removing a rate from this list never
     * changes an invoice that used it.
     */
    vatRatesBasisPoints: {
      type: [Number],
      default: () => [...DEFAULT_VAT_RATES_BASIS_POINTS],
      validate: {
        validator: (rates: unknown) =>
          Array.isArray(rates) &&
          rates.length > 0 &&
          rates.length <= 20 &&
          rates.every((r: unknown) => Number.isInteger(r) && (r as number) >= 0 && (r as number) <= 10_000) &&
          new Set(rates).size === rates.length,
        message:
          'VAT rates must be 1 to 20 distinct whole basis-point values between 0 and 10000.',
      },
    },
    /** Finalisation is blocked until an administrator confirms the rule. */
    calculationRuleConfirmed: {
      type: Boolean,
      required: true,
      default: DEFAULT_CALCULATION_CONFIG.ruleConfirmed,
    },
    calculationRuleConfirmedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    calculationRuleConfirmedAt: { type: Date, default: null },

    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'companysettings' },
);

companySettingsSchema.index({ singleton: 1 }, { unique: true, name: 'uniq_singleton' });

export type CompanySettingsDoc = InferSchemaType<typeof companySettingsSchema> & {
  _id: Schema.Types.ObjectId;
};

export const CompanySettings: Model<CompanySettingsDoc> =
  (models.CompanySettings as Model<CompanySettingsDoc>) ??
  model<CompanySettingsDoc>('CompanySettings', companySettingsSchema);
