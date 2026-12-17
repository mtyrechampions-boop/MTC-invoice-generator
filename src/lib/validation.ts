import { z } from 'zod';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { EMAIL_DELIVERY_STATUSES, EMAIL_DELIVERY_KINDS } from '@/lib/email/status';

/**
 * Request validation.
 *
 * Every API route parses its body through one of these schemas before the data
 * reaches a database query. Because the schemas only ever produce primitives and
 * plain objects with known keys, an attacker cannot smuggle a `$ne`/`$where`
 * object into a filter -- which, together with Mongoose's `sanitizeFilter`, is
 * what closes off NoSQL operator injection.
 */

/** Rejects strings that are only whitespace, and trims what it keeps. */
const nonEmpty = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(max, `${label} must be ${max} characters or fewer.`);

const optionalText = (max: number) => z.string().trim().max(max).default('');

/** A money amount typed by a user: "12.50", "1,234.56", "£9", "". */
export const moneyString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => v === '' || /^-?[£]?\s*\d{1,12}(,\d{3})*(\.\d{0,2})?$/.test(v.replace(/\s/g, '')), {
    message: 'Enter a valid amount, for example 125.00',
  })
  .refine((v) => !v.startsWith('-'), { message: 'Amount cannot be negative.' })
  .transform((v) => (v === '' ? '0' : v.replace(/[£,\s]/g, '')));

/** A quantity: up to 3 decimal places, never negative. */
export const quantityString = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => v === '' || /^\d{1,9}(\.\d{0,3})?$/.test(v), {
    message: 'Enter a valid quantity, for example 2 or 1.5',
  })
  .transform((v) => (v === '' ? '0' : v));

export const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date as YYYY-MM-DD.')
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'That is not a real date.');

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id.');

// --------------------------------------------------------------------------
// Authentication
// --------------------------------------------------------------------------

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid e-mail address.').max(254),
  password: z.string().min(1, 'Enter your password.').max(200),
});

/**
 * First-time administrator registration. There is no token, secret or invite
 * code: the endpoint is open only until the first account exists, and the
 * InitialSetup latch closes it atomically.
 */
export const registerSchema = z
  .object({
    name: nonEmpty(120, 'Full name'),
    email: z.string().trim().toLowerCase().email('Enter a valid e-mail address.').max(254),
    password: z.string().min(12, 'Password must be at least 12 characters.').max(200),
    confirmPassword: z.string().min(1, 'Confirm your password.').max(200),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'The two passwords do not match.',
    path: ['confirmPassword'],
  });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(12, 'Password must be at least 12 characters.').max(200),
});

// --------------------------------------------------------------------------
// Users
// --------------------------------------------------------------------------

/**
 * Creating an account.
 *
 * There is deliberately NO role field. Every account created here is an
 * employee; a superadmin can only come from the one-time registration or from a
 * deliberate, separately audited promotion (updateUserSchema). That means a
 * stolen administrator session cannot quietly mint a second administrator in one
 * request, and the creation form has no privileged option to misuse.
 */
export const createUserSchema = z
  .object({
    name: nonEmpty(120, 'Full name'),
    email: z.string().trim().toLowerCase().email('Enter a valid e-mail address.').max(254),
    password: z.string().min(12, 'Password must be at least 12 characters.').max(200),
    confirmPassword: z.string().max(200).optional(),
    isActive: z.boolean().default(true),
    /** Require the employee to replace the administrator-set password. */
    mustChangePassword: z.boolean().default(true),
  })
  .refine((v) => v.confirmPassword === undefined || v.password === v.confirmPassword, {
    message: 'The two passwords do not match.',
    path: ['confirmPassword'],
  });

export const updateUserSchema = z
  .object({
    name: nonEmpty(120, 'Name').optional(),
    role: z.enum(['superadmin', 'employee']).optional(),
    isActive: z.boolean().optional(),
    password: z.string().min(12).max(200).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

export const userQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['all', 'active', 'inactive']).default('all'),
  role: z.enum(['all', 'superadmin', 'employee']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

// --------------------------------------------------------------------------
// Invoices
// --------------------------------------------------------------------------

/**
 * A VAT rate as the form sends it: a percentage, e.g. "20", "20.00", "0", "5".
 *
 * Converted to basis points here, once, at the edge. The rest of the
 * application deals only in integer basis points, because a rate held as a
 * floating-point percentage is a rate that eventually produces 19.999999% and a
 * bill that is a penny out.
 *
 * Empty or absent means "use the invoice default" and stays undefined -- which
 * is NOT the same as "0", a real rate meaning zero-rated.
 */
export const vatRateBasisPoints = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(/%/g, '').trim())
  .refine((v) => v === '' || /^\d{1,3}(\.\d{1,2})?$/.test(v), {
    message: 'Enter a VAT rate as a percentage, for example 20 or 5.',
  })
  .transform((v) => (v === '' ? undefined : Math.round(Number(v) * 100)))
  .refine((v) => v === undefined || (v >= 0 && v <= 10_000), {
    message: 'VAT rate must be between 0% and 100%.',
  });

export const invoiceItemSchema = z.object({
  partNumber: optionalText(80),
  description: optionalText(400),
  quantity: quantityString,
  price: moneyString,
  grossOverride: moneyString.optional(),
  vatRateBasisPoints: vatRateBasisPoints.optional(),
});

/**
 * The one definition of what an e-mail address looks like here.
 *
 * It is exported so the invoice editor can ask the same question in the browser
 * that the server will ask. Two copies of this rule would be two rules: the
 * editor would eventually accept something the API refuses, or refuse something
 * it accepts, and either way the person filling in the form is the one who finds
 * out. There is a test that the predicate below and `optionalEmail` agree.
 */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The longest address the schema will take, matching `optionalEmail`'s `.max()`. */
export const EMAIL_MAX_LENGTH = 254;

/**
 * Whether a value is acceptable where an e-mail is optional: a well-formed
 * address, or nothing at all.
 *
 * Surrounding whitespace is ignored, exactly as `optionalEmail` ignores it, so
 * a value of spaces counts as nothing rather than as a malformed address.
 */
export function isOptionalEmailValid(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true;
  if (trimmed.length > EMAIL_MAX_LENGTH) return false;
  return EMAIL_SHAPE.test(trimmed);
}

/** An e-mail, or nothing. z.string().email() rejects '', so it is handled first. */
export const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(EMAIL_MAX_LENGTH)
  .refine((v) => v === '' || EMAIL_SHAPE.test(v), {
    message: 'Enter a valid e-mail address.',
  })
  .default('');

export const invoiceDraftSchema = z.object({
  invoiceDate: dateOnly,
  vehicle: z.object({
    registrationNumber: optionalText(20),
    vehicleModel: optionalText(120),
    colour: optionalText(60),
  }),
  customer: z.object({
    name: optionalText(200),
    address: optionalText(600),
    /**
     * Where to send the invoice, or nothing.
     *
     * OPTIONAL AT EVERY LAYER, AND THAT IS THE FEATURE. An omitted key, an
     * empty string and whitespace all parse to ''', which is a valid
     * invoice; only a non-empty value that is not an address is rejected.
     * Nothing downstream may turn a blank here into a warning, a
     * confirmation step or a reason to refuse finalisation -- the great
     * majority of this business's invoices are handed over at the roadside
     * and have no e-mail at all.
     *
     * Its presence is also the only trigger for automatic delivery. There is
     * deliberately no "email me a copy" switch beside it: a switch is a
     * second source of truth that can disagree with the address, and the
     * first time it does, somebody does not get their invoice.
     */
    email: optionalEmail,
  }),
  items: z.array(invoiceItemSchema).max(200, 'An invoice may have at most 200 lines.').default([]),
  /**
   * The payment received, VAT-inclusive, exactly as entered.
   *
   * There is no VAT field beside it and no rate applied to it: it is a
   * deduction from the total, not a line of the invoice.
   */
  amountPaid: moneyString,

  /**
   * The saved customer and vehicle this invoice was prepared from, if any.
   *
   * Nullable and absent-able, in that order of importance: an invoice typed in
   * freehand sends neither, and an invoice whose customer has been cleared
   * sends null. Both must be accepted, because "no customer" has to be
   * expressible or a chosen customer could never be removed again.
   *
   * These travel beside the customer and vehicle detail fields, never instead
   * of them. The details are still sent, still stored and still printed; this
   * only records where they were copied from.
   */
  customerId: objectId.nullable().optional(),
  vehicleId: objectId.nullable().optional(),
});

export type InvoiceDraftInput = z.infer<typeof invoiceDraftSchema>;

/**
 * Finalisation adds what an issued invoice cannot do without.
 *
 * Vehicle and customer details are NOT among them. Registration number,
 * vehicle model, colour, customer name and customer address are optional at
 * every stage, and this schema inherits all five from invoiceDraftSchema
 * unchanged: the business bills work where there is no registration to quote
 * and no delivery address to print, and a schema that refused those invoices
 * stopped real jobs from being billed. Each is still stored, still editable
 * and still printed whenever it is given -- see VehicleBox and DeliverToBox,
 * which omit only the caption they would otherwise print with nothing after
 * it.
 *
 * What stays required is what the arithmetic and the audit trail need: a date,
 * at least one identifiable line, and the employee's confirmation of the
 * figures.
 */
export const invoiceFinaliseSchema = invoiceDraftSchema.extend({
  items: z
    .array(invoiceItemSchema)
    .min(1, 'An invoice must have at least one item.')
    .max(200, 'An invoice may have at most 200 lines.')
    .refine(
      (items) => items.every((i) => i.description.trim() !== '' || i.partNumber.trim() !== ''),
      'Every line needs a part number or a description.',
    ),
  /** The employee must confirm the figures in the dialog before we issue. */
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Please confirm the invoice details before finalising.' }),
  }),
  allowOverpayment: z.boolean().default(false),
});

export const voidInvoiceSchema = z.object({
  reason: nonEmpty(500, 'Reason'),
});

// --------------------------------------------------------------------------
// History query
// --------------------------------------------------------------------------

export const invoiceQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['all', 'draft', 'finalised', 'void']).default('all'),
  payment: z.enum(['all', 'paid', 'partially-paid', 'outstanding']).default('all'),
  source: z.enum(['all', 'generated', 'historical']).default('all').catch('all'),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  year: z.coerce.number().int().min(2000).max(2200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
  /**
   * Sorting. An enum rather than a field name, because a sort key taken from a
   * URL and handed to the database is a way to order by -- and so infer things
   * about -- fields the caller was never meant to touch. Anything unrecognised
   * falls back to the default instead of erroring: a stale or hand-edited sort
   * link should still show the list.
   */
  sort: z
    .enum(['date', 'number', 'customer', 'total', 'balance', 'status', 'created', 'updated'])
    .default('date')
    .catch('date'),
  dir: z.enum(['asc', 'desc']).default('desc').catch('desc'),
  // NOT z.coerce.boolean(): that turns the string "false" into true, because
  // Boolean("false") is true. Query strings arrive as text, so parse explicitly.
  mine: z
    .union([z.boolean(), z.string()])
    .default(false)
    .transform((v) => v === true || v === 'true' || v === '1' || v === 'on'),
});

// --------------------------------------------------------------------------
// Customers and vehicles
// --------------------------------------------------------------------------

/**
 * A phone number as a person writes it.
 *
 * Deliberately permissive about shape -- spacing, brackets, a leading + and
 * extensions are all how real numbers get written down, and a form that
 * rejects a number the customer actually uses is worse than one that stores it
 * verbatim. What it does insist on is that there are enough digits to be a
 * number at all, so a stray character cannot become a record nobody can ring.
 */
const phoneText = z
  .string()
  .trim()
  .max(40, 'Phone number must be 40 characters or fewer.')
  .refine((v) => v === '' || /^[\d\s()+.\-]+$/.test(v), {
    message: 'A phone number may contain only digits, spaces and + ( ) - .',
  })
  .refine((v) => v === '' || v.replace(/\D+/g, '').length >= 6, {
    message: 'That does not look like enough digits to be a phone number.',
  })
  .default('');


/**
 * A customer record.
 *
 * The name is required here and nowhere else. An invoice may still be issued
 * with no customer at all -- see invoiceFinaliseSchema -- because the business
 * bills work that has no delivery address. But a saved record exists in order
 * to be found again, and one with no name cannot be.
 */
export const customerSchema = z.object({
  name: nonEmpty(200, 'Customer name'),
  phone: phoneText,
  email: optionalEmail,
  address: optionalText(600),
  notes: optionalText(2000),
});

export type CustomerInput = z.infer<typeof customerSchema>;

export const customerQuerySchema = z.object({
  /** Matched against name, phone and vehicle registration alike. */
  search: z.string().trim().max(120).optional(),
  includeArchived: z
    .union([z.boolean(), z.string()])
    .default(false)
    .transform((v) => v === true || v === 'true' || v === '1' || v === 'on'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
  sort: z.enum(['name', 'created', 'invoiced', 'outstanding', 'latest']).default('name').catch('name'),
  dir: z.enum(['asc', 'desc']).default('asc').catch('asc'),
});

/**
 * A vehicle.
 *
 * Every field but the owner is optional, matching the invoice: a customer may
 * be recorded with a van whose plate nobody has written down yet. The owner is
 * not optional, because a vehicle with no customer belongs to no one and could
 * never be found through the only route the UI offers -- the customer profile.
 */
export const vehicleSchema = z.object({
  customerId: objectId,
  registrationNumber: optionalText(20),
  vehicleModel: optionalText(120),
  colour: optionalText(60),
});

export type VehicleInput = z.infer<typeof vehicleSchema>;

/** Editing a vehicle cannot move it to another customer. See the service. */
export const vehicleUpdateSchema = vehicleSchema.omit({ customerId: true });

export const vehicleQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  customerId: objectId.optional(),
  includeArchived: z
    .union([z.boolean(), z.string()])
    .default(false)
    .transform((v) => v === true || v === 'true' || v === '1' || v === 'on'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

// --------------------------------------------------------------------------
// Company settings
// --------------------------------------------------------------------------

export const companySettingsSchema = z.object({
  companyName: nonEmpty(200, 'Company name'),
  companyRegistration: nonEmpty(40, 'Company registration'),
  accountName: nonEmpty(120, 'Account name'),
  sortCode: nonEmpty(20, 'Sort code'),
  accountNumber: nonEmpty(20, 'Account number'),
  phoneNumber: nonEmpty(40, 'Phone number'),
  website: nonEmpty(200, 'Website'),
  email: z.string().trim().toLowerCase().email('Enter a valid e-mail address.').max(254),
  footerSafetyNotice: nonEmpty(300, 'Safety notice'),
  footerPromoLine: nonEmpty(300, 'Promotional line'),
  footerAddressLine: nonEmpty(300, 'Address line'),
});

/**
 * VAT configuration.
 *
 * The rate list is validated as a set: at least one rate, no duplicates, each
 * within range, and the default must be one of them. That last rule is the one
 * that matters -- a default that is not in the list would populate every new
 * line with a rate the employee cannot see or re-select.
 */
export const vatSettingsSchema = z
  .object({
    defaultVatRatePercent: z.coerce.number().min(0).max(100),
    vatRatesPercent: z
      .array(z.coerce.number().min(0).max(100))
      .min(1, 'Keep at least one VAT rate.')
      .max(20, 'That is more VAT rates than this application supports.'),
    vatNumber: z.string().trim().max(40).default(''),
  })
  .transform((v) => {
    const defaultVatRateBasisPoints = Math.round(v.defaultVatRatePercent * 100);
    return {
      vatNumber: v.vatNumber,
      defaultVatRateBasisPoints,
      /**
       * The default is folded into the suggested rates rather than checked
       * against them.
       *
       * The default is typed in, not chosen from the list, so requiring it to
       * already be in the list would reject a perfectly good percentage and
       * make the administrator add it twice. Including it keeps the two
       * coherent -- the rate every new line starts at is always one of the
       * rates the editor offers -- without restricting what can be typed.
       */
      vatRatesBasisPoints: [
        ...new Set([
          ...v.vatRatesPercent.map((r) => Math.round(r * 100)),
          defaultVatRateBasisPoints,
        ]),
      ].sort((a, b) => a - b),
    };
  })
  .refine((v) => v.vatRatesBasisPoints.length <= 20, {
    message: 'That is more VAT rates than this application supports.',
    path: ['vatRatesPercent'],
  });

export const calculationSettingsSchema = z.object({
  calculationRuleId: z.enum(
    Object.keys(CALCULATION_RULES) as [string, ...string[]],
  ),
  vatRatePercent: z.coerce.number().min(0).max(100),
  calculationRuleConfirmed: z.boolean(),
});

/** Turn a ZodError into a flat field -> message map for the UI. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.') || '_';
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/**
 * The body of a manual send or resend.
 *
 * `recipient` is an override, not a correction: supplying it sends this copy
 * somewhere else and is recorded on the delivery, while the finalised invoice's
 * own e-mail snapshot stays exactly as it was issued. Omitted, the invoice's
 * own address is used.
 */
export const invoiceEmailSendSchema = z.object({
  recipient: optionalEmail.optional(),
});

/**
 * The Email Center's list query.
 *
 * Every filter is resolved on the server. The page never receives rows it is
 * not showing, which matters here more than on the invoice history: a delivery
 * row carries a customer's e-mail address, and shipping the whole collection to
 * the browser so it can hide most of it would hand every recipient address to
 * anyone who opened the network tab.
 *
 * `status` and `kind` are `.catch`-ed rather than rejected, for the same reason
 * the invoice sort is: a stale bookmark or a hand-edited URL should still show
 * the list, not a 422.
 */
export const emailQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z
    .enum(['all', ...EMAIL_DELIVERY_STATUSES])
    .default('all')
    .catch('all'),
  kind: z
    .enum(['all', ...EMAIL_DELIVERY_KINDS])
    .default('all')
    .catch('all'),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

/**
 * The body of a Send Test Email request.
 *
 * The recipient is REQUIRED and validated here, server-side, before anything
 * is sent: an administrator must type or confirm an address, and no default is
 * supplied. A test that could fire with an address the browser chose would be
 * a way to send mail from the business's verified domain to anywhere.
 */
export const testEmailSchema = z.object({
  recipient: z
    .string()
    .trim()
    .toLowerCase()
    .min(1, 'Enter an email address.')
    .max(254, 'That email address is too long.')
    .email('Enter a valid email address.'),
});
