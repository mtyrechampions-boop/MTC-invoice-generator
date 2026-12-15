/**
 * INVOICE NUMBER FORMAT
 * =====================
 *
 * An issued invoice is identified to the customer as
 *
 *     DD-MM-YY-SEQUENCE        e.g. 15-12-26-1035
 *
 * The sequence is the existing global counter, unchanged: the same
 * InvoiceCounter document, the same atomic `findOneAndUpdate($inc)`, the same
 * allocation at finalisation, the same unique index, the same rule that a
 * number is never returned to the pool. This module adds a *presentation* of
 * that number; it does not allocate one, and there is deliberately no second
 * counter anywhere in it.
 *
 * WHY THE FORMATTED NUMBER IS STORED RATHER THAN DERIVED
 * -----------------------------------------------------
 * The date part could be computed from the invoice every time it is shown, and
 * that would be wrong twice over. It would silently restyle every invoice
 * issued before this existed -- documents already in customers' records, which
 * this application may not rewrite -- and it would make the identifier a
 * function of today's code rather than a fact about the invoice. So the string
 * is written once, in the same save that allocates the number, and read back
 * verbatim ever after. An invoice issued under the old scheme has no formatted
 * number, and that absence is what keeps it printing as #1024.
 *
 * WHY THE TIME ZONE IS NAMED
 * --------------------------
 * A Vercel function runs in UTC. Between midnight and 01:00 BST, UTC is still
 * on the previous day, so a number generated from the server's own clock would
 * carry yesterday's date on an invoice issued this morning -- and the business
 * would have two numbering dates for one working day. The date part is
 * therefore always rendered in the business's own zone.
 */

/**
 * The zone the business keeps its books in.
 *
 * One constant, read by everything that turns an instant into a business date,
 * so the numbering, the dashboard's "today" and anything added later cannot
 * disagree about when a day starts.
 */
export const BUSINESS_TIME_ZONE = 'Europe/London';

/** Shape of what every formatted invoice number has to match. */
export const INVOICE_NUMBER_PATTERN = /^\d{2}-\d{2}-\d{2}-\d+$/;

const DATE_PART = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
});

export class InvoiceNumberError extends Error {}

/**
 * The DD-MM-YY part of an invoice number, for an instant, in business time.
 *
 * Built from `formatToParts` rather than by splitting the formatted string: the
 * separator a locale chooses is not this function's business, and reading the
 * named parts cannot pick up day and month in the wrong order.
 */
export function invoiceNumberDatePart(at: Date): string {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new InvoiceNumberError('A valid date is required to build an invoice number.');
  }
  const parts = DATE_PART.formatToParts(at);
  const read = (type: 'day' | 'month' | 'year') => {
    const found = parts.find((p) => p.type === type)?.value;
    if (!found || !/^\d{2}$/.test(found)) {
      throw new InvoiceNumberError(`Could not read the ${type} for an invoice number.`);
    }
    return found;
  };
  return `${read('day')}-${read('month')}-${read('year')}`;
}

/**
 * Build the invoice number for a sequence allocated at `at`.
 *
 * Server-side only, and called in exactly one place: the finalisation that has
 * just received `sequence` from the counter. Nothing a client sends reaches
 * either argument.
 */
export function formatInvoiceNumber(sequence: number, at: Date): string {
  if (!Number.isInteger(sequence) || sequence <= 0) {
    throw new InvoiceNumberError('An invoice sequence must be a positive whole number.');
  }
  return `${invoiceNumberDatePart(at)}-${sequence}`;
}

/** The sequence inside a formatted number, or null if it is not one. */
export function sequenceFromInvoiceNumber(formatted: string): number | null {
  if (!INVOICE_NUMBER_PATTERN.test(formatted)) return null;
  const sequence = Number(formatted.slice(formatted.lastIndexOf('-') + 1));
  return Number.isInteger(sequence) && sequence > 0 ? sequence : null;
}

export interface NumberedInvoice {
  invoiceNumber?: number | null;
  invoiceNumberFormatted?: string | null;
}

/**
 * What to print wherever an invoice identifies itself.
 *
 * Three answers, and each one matters:
 *
 *   "15-12-26-1035"  an invoice issued under the current scheme, printed
 *                    exactly as specified -- no hash, because the format is
 *                    the number and a prefix in front of a date reads as noise.
 *   "#1024"          an invoice issued before the scheme existed, printed
 *                    character for character as it always has been. Its number
 *                    is in a customer's accounts and is not ours to restyle.
 *   null             a draft. It has no number yet, and the caller decides
 *                    what to say instead -- "Draft", a dash, nothing.
 */
export function invoiceNumberLabel(invoice: NumberedInvoice): string | null {
  const formatted = invoice.invoiceNumberFormatted?.trim();
  if (formatted) return formatted;
  if (typeof invoice.invoiceNumber === 'number' && invoice.invoiceNumber > 0) {
    return `#${invoice.invoiceNumber}`;
  }
  return null;
}

/**
 * The number a draft *would* be given if it were finalised right now.
 *
 * A preview, and labelled as one by every caller. The real date part is fixed
 * server-side at the moment of allocation, so a draft left open past midnight
 * is issued under the new day -- which is correct, and is why nothing stores
 * this value.
 */
export function provisionalInvoiceNumber(nextSequence: number, now = new Date()): string {
  return formatInvoiceNumber(nextSequence, now);
}
