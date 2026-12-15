import 'server-only';
import { formatGBP } from '@/lib/money';

/**
 * The invoice e-mail, in HTML and in plain text.
 *
 * WHY THIS IS HAND-WRITTEN TABLE HTML IN 2026
 * ===========================================
 *
 * Because an e-mail client is not a browser. Outlook renders through Word,
 * Gmail strips <style> blocks and anything it does not recognise, and flexbox,
 * grid and CSS custom properties are unavailable or unreliable across the set
 * of clients a tyre customer might actually be using. So: tables for layout,
 * every style inline, web-safe fonts, a single column at a fixed maximum width,
 * and no JavaScript. It looks like 2005 markup on purpose, and it is the only
 * kind that arrives looking the same everywhere.
 *
 * Specifically, and deliberately:
 *   - every coloured band carries both `bgcolor` and `background-color`,
 *     because Word-rendered Outlook honours the attribute and not always the
 *     style;
 *   - nothing depends on border-radius, which Outlook drops: rounded corners
 *     are a refinement that degrades to square, never a thing that carries
 *     meaning;
 *   - no background image anywhere, so there is no layout that collapses when
 *     a client blocks images;
 *   - the single column is 600px, the width every client still renders without
 *     its own scaling, and it is set with `max-width` plus `width:100%` so a
 *     phone gets the same document narrower rather than a different one.
 *
 * THE FIGURES ARE COPIED, NEVER COMPUTED
 *
 * Every money value here is a pence integer read straight off the stored
 * invoice and run through the same formatter the application uses on screen.
 * Nothing is recalculated -- no quantity times price, no VAT applied to
 * anything, and in particular nothing added to the amount paid, which is
 * already VAT-inclusive. If the e-mail and the PDF ever disagreed, the customer
 * would have two different versions of the same bill, so this file is not
 * allowed to have an opinion about arithmetic.
 *
 * EVERYTHING INTERPOLATED IS ESCAPED
 *
 * Customer names, addresses and registrations are user input, and this output
 * is HTML that will be rendered elsewhere. `esc` is applied to every one of
 * them. Internal database ids appear nowhere in the message.
 *
 * EVERY OPTIONAL FIELD IS ABSENT OR COMPLETE
 *
 * A blank vehicle, phone number or VAT number drops its whole row rather than
 * printing a label with nothing after it. There is no path through this file
 * that emits "Vehicle:" followed by a space, or the word "undefined".
 */

export interface InvoiceEmailModel {
  /**
   * The invoice number exactly as the document shows it: '15-12-26-1035' for
   * an invoice issued under the current format, '#1024' for one issued before
   * it. A string, not a number, because the e-mail must agree with the PDF
   * attached to it and the PDF prints what the invoice was issued as.
   */
  invoiceNumberLabel: string;
  invoiceDateISO: string;
  customerName: string;
  registrationNumber: string;
  vehicleModel: string;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  company: {
    companyName: string;
    phoneNumber: string;
    email: string;
    website: string;
    vatNumber: string;
    companyRegistration: string;
    logoPath: string;
  };
  /** Absolute origin for the logo, or null when there is no public one. */
  publicOrigin: string | null;
  /**
   * What the header image points at, or null to fall back to `publicOrigin`.
   *
   * ONE FIELD, BECAUSE THE SAME IMAGE IS REACHED DIFFERENTLY IN EACH PLACE
   * ======================================================================
   *
   * A sent message sets this to `cid:mtc-logo` and carries the file as an
   * inline attachment, which needs no public host, cannot break when a
   * deployment moves, and tells the sender nothing about when the customer
   * opened their invoice. The browser preview sets it to a data: URI of the
   * same file, because no browser resolves a cid: URL.
   *
   * Only the src differs. The markup, the dimensions, the alt text and the
   * layout around it are one piece of code, so the preview cannot drift away
   * from what is actually sent. See src/lib/email/logo.ts.
   */
  logoSrc?: string | null;
  attachmentFilename: string;
  /**
   * A banner at the very top saying this message is a test, or null for a real
   * invoice.
   *
   * ONE TEMPLATE, NOT TWO
   * =====================
   *
   * A test that renders a different template tests the wrong thing. So the test
   * path uses this exact file with this one field set, and what the
   * administrator sees in their inbox is the customer's e-mail plus a banner
   * saying so. The banner is first in the document and first in the plain-text
   * alternative, because a reader who only sees a preview pane must still see
   * it.
   */
  testNotice?: string | null;
}

/**
 * The palette.
 *
 * Navy and white carry the design; the yellow is an accent and is used in
 * exactly three places -- the rule under the header, the marker beside the
 * amount due, and the attachment badge -- because a fourth would make it a
 * second brand colour rather than an accent. Nothing here is a gradient: an
 * e-mail client that cannot render one leaves a transparent gap.
 */
const NAVY = '#12305c';
const NAVY_INK = '#0d2444';
const ON_NAVY = '#ffffff';
const ON_NAVY_MUTED = '#a9c0e0';
const ACCENT = '#f5b800';
const INK = '#101827';
const MUTED = '#5a6478';
const LINE = '#e2e8f0';
const PAPER = '#eef1f6';
const PANEL = '#f7f9fc';
const DUE = '#b42318';
const PAID = '#15803d';

const SANS = 'Arial,Helvetica,sans-serif';

/** HTML-escape. Applied to every interpolated value without exception. */
export function esc(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function invoiceEmailSubject(invoiceNumberLabel: string): string {
  return `Your Mobile Tyre Champions Invoice ${invoiceNumberLabel}`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
}

/**
 * The logo, as an absolute URL, or null.
 *
 * The fallback for a message that carries no inline copy. An e-mail client
 * cannot resolve a relative path and will not reach a localhost origin, so the
 * image is emitted only when there is a real public https origin to hang it
 * on. Otherwise the header falls back to the company name set in type, which
 * is a worse logo but a better e-mail than a broken image icon.
 */
export function logoUrl(model: InvoiceEmailModel): string | null {
  const origin = model.publicOrigin;
  if (!origin || !origin.startsWith('https://')) return null;
  const path = model.company.logoPath.startsWith('/')
    ? model.company.logoPath
    : `/${model.company.logoPath}`;
  return `${origin.replace(/\/+$/, '')}${path}`;
}

/**
 * Where the header image points: whatever the caller supplied first, a public
 * URL second, nothing third.
 */
function logoSource(model: InvoiceEmailModel): string | null {
  if (model.logoSrc) return model.logoSrc;
  return logoUrl(model);
}

/** One row of the invoice details table. */
function detailRow(label: string, value: string) {
  return `
                    <tr>
                      <td style="padding:9px 0;font-family:${SANS};font-size:14px;line-height:20px;color:${MUTED};">${esc(label)}</td>
                      <td align="right" style="padding:9px 0;font-family:${SANS};font-size:14px;line-height:20px;color:${INK};">${esc(value)}</td>
                    </tr>`;
}

/** A hairline across both columns of the details table. */
function detailRule() {
  return `
                    <tr><td colspan="2" style="padding:0;"><div style="height:1px;background-color:${LINE};line-height:1px;font-size:0;">&nbsp;</div></td></tr>`;
}

export function renderInvoiceEmailHtml(model: InvoiceEmailModel): string {
  const logo = logoSource(model);
  const company = model.company;
  const companyName = company.companyName || 'Mobile Tyre Champions';
  const date = formatDate(model.invoiceDateISO);
  const outstanding = model.balanceDuePence;
  const settled = outstanding <= 0;

  const vehicleLine = [model.registrationNumber, model.vehicleModel].filter(Boolean).join(' · ');

  // The footer sits on navy, so its links are written for navy: a phone
  // number in the body's link blue would be unreadable there.
  const contactBits: string[] = [];
  if (company.phoneNumber) {
    contactBits.push(
      `<a href="tel:${esc(company.phoneNumber.replace(/\s+/g, ''))}" style="color:${ON_NAVY_MUTED};text-decoration:none;">${esc(company.phoneNumber)}</a>`,
    );
  }
  if (company.email) {
    contactBits.push(
      `<a href="mailto:${esc(company.email)}" style="color:${ACCENT};text-decoration:none;">${esc(company.email)}</a>`,
    );
  }
  if (company.website) contactBits.push(esc(company.website));

  const legalBits: string[] = [];
  if (company.companyRegistration) legalBits.push(`Company No. ${esc(company.companyRegistration)}`);
  if (company.vatNumber) legalBits.push(`VAT No. ${esc(company.vatNumber)}`);

  /**
   * The test banner.
   *
   * Amber fill with dark ink and a border -- not a coloured background behind
   * white text, which several clients strip and leave unreadable. Inline
   * styles only, like everything else here, and above the navy header so it is
   * the first thing in the document.
   */
  const notice = model.testNotice
    ? `
        <tr>
          <td bgcolor="#fff7e6" style="padding:14px 28px;background-color:#fff7e6;border-bottom:2px solid ${ACCENT};">
            <div style="font-family:${SANS};font-size:13px;line-height:19px;font-weight:bold;color:#7a4a00;letter-spacing:0.4px;">TEST EMAIL &mdash; NOT A REAL INVOICE</div>
            <div style="font-family:${SANS};font-size:13px;line-height:19px;color:#7a4a00;">${esc(model.testNotice)}</div>
          </td>
        </tr>`
    : '';

  /**
   * The logo cell, or nothing.
   *
   * `alt` carries the company name so a client with images turned off shows
   * the brand rather than a broken-image placeholder, and the width and height
   * are set as attributes as well as styles so Outlook reserves the right box
   * before it has the image.
   */
  const logoCell = logo
    ? `<td width="56" style="width:56px;padding-right:16px;vertical-align:middle;"><img src="${esc(logo)}" width="56" height="56" alt="${esc(companyName)}" style="display:block;border:0;outline:none;text-decoration:none;width:56px;height:56px;" /></td>`
    : '';

  /**
   * The amount due.
   *
   * The one figure a customer opens the e-mail to find, so it gets its own
   * band, the largest type in the message and the yellow marker. A settled
   * invoice says so in green instead of showing a red zero, because "£0.00
   * due" in alarm red is a worse sentence than "Paid in full".
   */
  const amountBand = `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PANEL}" style="background-color:${PANEL};border:1px solid ${LINE};border-top:3px solid ${ACCENT};">
                <tr>
                  <td style="padding:18px 20px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td style="font-family:${SANS};font-size:12px;line-height:17px;font-weight:bold;letter-spacing:0.8px;text-transform:uppercase;color:${MUTED};">${settled ? 'Amount outstanding' : 'Amount due'}</td>
                      </tr>
                      <tr>
                        <td style="padding-top:4px;font-family:${SANS};font-size:30px;line-height:36px;font-weight:bold;color:${settled ? PAID : DUE};">${esc(settled ? 'Paid in full' : formatGBP(outstanding))}</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>`;

  /**
   * The attachment strip.
   *
   * The brief's requirement that the message explain the PDF is attached, met
   * as a thing you can see rather than a sentence you might skim. The filename
   * is shown; no storage URL is, and none exists in this document.
   */
  const attachmentStrip = `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};">
                <tr>
                  <td width="52" bgcolor="${NAVY}" align="center" style="width:52px;background-color:${NAVY};padding:14px 0;font-family:${SANS};font-size:11px;line-height:14px;font-weight:bold;letter-spacing:0.6px;color:${ACCENT};">PDF</td>
                  <td style="padding:12px 16px;">
                    <div style="font-family:${SANS};font-size:14px;line-height:20px;font-weight:bold;color:${INK};">${esc(model.attachmentFilename)}</div>
                    <div style="font-family:${SANS};font-size:13px;line-height:19px;color:${MUTED};">Attached to this email &mdash; your full invoice, itemised.</div>
                  </td>
                </tr>
              </table>`;

  return `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no" />
<meta name="color-scheme" content="light" />
<meta name="supported-color-schemes" content="light" />
<title>${esc(invoiceEmailSubject(model.invoiceNumberLabel))}</title>
</head>
<body style="margin:0;padding:0;background-color:${PAPER};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
<!-- Preheader: the line a client shows beside the subject, hidden in the body. -->
<div style="display:none;font-size:1px;color:${PAPER};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">Invoice ${esc(model.invoiceNumberLabel)} from ${esc(companyName)} &mdash; ${esc(formatGBP(model.totalAmountPence))}. The PDF is attached.</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAPER}" style="background-color:${PAPER};">
  <tr>
    <td align="center" style="padding:28px 12px;">

      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border:1px solid ${LINE};">
${notice}
        <!-- ============================================ branded header -->
        <tr>
          <td bgcolor="${NAVY}" style="background-color:${NAVY};padding:24px 28px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                ${logoCell}
                <td style="vertical-align:middle;">
                  <div style="font-family:${SANS};font-size:19px;line-height:25px;font-weight:bold;color:${ON_NAVY};">${esc(companyName)}</div>
                  <div style="font-family:${SANS};font-size:13px;line-height:18px;color:${ON_NAVY_MUTED};letter-spacing:0.3px;">Invoice ${esc(model.invoiceNumberLabel)}${date ? ` &middot; ${esc(date)}` : ''}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- The yellow rule: the whole of the accent in the header. -->
        <tr>
          <td bgcolor="${ACCENT}" style="background-color:${ACCENT};height:3px;line-height:3px;font-size:0;">&nbsp;</td>
        </tr>

        <!-- ====================================================== body -->
        <tr>
          <td style="padding:28px 28px 8px 28px;">
            <p style="margin:0 0 16px 0;font-family:${SANS};font-size:17px;line-height:24px;font-weight:bold;color:${INK};">${model.customerName ? `Dear ${esc(model.customerName)},` : 'Hello,'}</p>
            <p style="margin:0 0 14px 0;font-family:${SANS};font-size:15px;line-height:23px;color:${INK};">Thank you for choosing ${esc(companyName)}. Your invoice for this visit is ready, and the full PDF is attached to this email for your records.</p>
          </td>
        </tr>

        <!-- amount due -->
        <tr>
          <td style="padding:8px 28px;">
${amountBand}
          </td>
        </tr>

        <!-- invoice details -->
        <tr>
          <td style="padding:16px 28px 8px 28px;">
            <div style="font-family:${SANS};font-size:12px;line-height:17px;font-weight:bold;letter-spacing:0.8px;text-transform:uppercase;color:${MUTED};padding-bottom:6px;">Invoice details</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${LINE};">
              <tr>
                <td style="padding:2px 0;">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${detailRow('Invoice number', model.invoiceNumberLabel)}
${date ? detailRule() + detailRow('Invoice date', date) : ''}
${vehicleLine ? detailRule() + detailRow('Vehicle', vehicleLine) : ''}
${detailRule()}
${detailRow('Invoice total', formatGBP(model.totalAmountPence))}
${detailRule()}
${detailRow('Amount paid', formatGBP(model.amountPaidPence))}
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- attachment -->
        <tr>
          <td style="padding:16px 28px 8px 28px;">
${attachmentStrip}
          </td>
        </tr>

        <!-- closing -->
        <tr>
          <td style="padding:16px 28px 28px 28px;">
            <p style="margin:0 0 14px 0;font-family:${SANS};font-size:15px;line-height:23px;color:${INK};">If anything on this invoice does not look right, or you have a question about the work carried out, please reply to this email or call us and we will put it straight.</p>
            <p style="margin:0;font-family:${SANS};font-size:15px;line-height:23px;color:${INK};">Thank you again for your custom.</p>
            <p style="margin:14px 0 0 0;font-family:${SANS};font-size:15px;line-height:23px;font-weight:bold;color:${NAVY};">The ${esc(companyName)} team</p>
          </td>
        </tr>

        <!-- ==================================================== footer -->
        <tr>
          <td bgcolor="${NAVY_INK}" style="background-color:${NAVY_INK};padding:22px 28px;">
            <div style="font-family:${SANS};font-size:14px;line-height:21px;font-weight:bold;color:${ON_NAVY};">${esc(companyName)}</div>
${contactBits.length ? `            <div style="font-family:${SANS};font-size:13px;line-height:21px;color:${ON_NAVY_MUTED};">${contactBits.join(' &middot; ')}</div>` : ''}
${legalBits.length ? `            <div style="font-family:${SANS};font-size:12px;line-height:19px;color:${ON_NAVY_MUTED};padding-top:6px;">${legalBits.join(' &middot; ')}</div>` : ''}
            <div style="font-family:${SANS};font-size:12px;line-height:19px;color:${ON_NAVY_MUTED};padding-top:10px;">This email was sent to you because an invoice was issued to your account.</div>
          </td>
        </tr>

      </table>

    </td>
  </tr>
</table>
</body>
</html>`;
}

/**
 * The plain-text alternative.
 *
 * Not a courtesy: a message with no text part is scored as more likely to be
 * spam, and some clients show nothing at all for an HTML-only message. The same
 * figures, in the same order, with no markup to escape.
 */
export function renderInvoiceEmailText(model: InvoiceEmailModel): string {
  const company = model.company;
  const companyName = company.companyName || 'Mobile Tyre Champions';
  const date = formatDate(model.invoiceDateISO);
  const settled = model.balanceDuePence <= 0;
  const lines: string[] = [];

  // First, so it is visible in a preview pane that shows only a few lines.
  if (model.testNotice) {
    lines.push('TEST EMAIL - NOT A REAL INVOICE');
    lines.push(model.testNotice);
    lines.push('');
  }

  lines.push(companyName.toUpperCase());
  lines.push(`Invoice ${model.invoiceNumberLabel}${date ? ` - ${date}` : ''}`);
  lines.push('');
  lines.push(model.customerName ? `Dear ${model.customerName},` : 'Hello,');
  lines.push('');
  lines.push(
    `Thank you for choosing ${companyName}. Your invoice for this visit is ready, and the full PDF is attached to this email for your records.`,
  );
  lines.push('');
  lines.push(
    settled ? 'AMOUNT OUTSTANDING: Paid in full' : `AMOUNT DUE: ${formatGBP(model.balanceDuePence)}`,
  );
  lines.push('');
  lines.push('INVOICE DETAILS');
  lines.push(`Invoice number: ${model.invoiceNumberLabel}`);
  if (date) lines.push(`Invoice date:   ${date}`);
  const vehicleLine = [model.registrationNumber, model.vehicleModel].filter(Boolean).join(' - ');
  if (vehicleLine) lines.push(`Vehicle:        ${vehicleLine}`);
  lines.push(`Invoice total:  ${formatGBP(model.totalAmountPence)}`);
  lines.push(`Amount paid:    ${formatGBP(model.amountPaidPence)}`);
  lines.push(`Balance due:    ${formatGBP(model.balanceDuePence)}`);
  lines.push('');
  lines.push(`Attached: ${model.attachmentFilename} - your full invoice, itemised.`);
  lines.push('');
  lines.push(
    'If anything on this invoice does not look right, or you have a question about the work carried out, please reply to this email or call us and we will put it straight.',
  );
  lines.push('');
  lines.push('Thank you again for your custom.');
  lines.push(`The ${companyName} team`);
  lines.push('');
  lines.push('--');
  lines.push(companyName);
  const contact = [company.phoneNumber, company.email, company.website].filter(Boolean);
  if (contact.length) lines.push(contact.join(' | '));
  const legal: string[] = [];
  if (company.companyRegistration) legal.push(`Company No. ${company.companyRegistration}`);
  if (company.vatNumber) legal.push(`VAT No. ${company.vatNumber}`);
  if (legal.length) lines.push(legal.join(' | '));

  return lines.join('\n');
}

export function renderInvoiceEmail(model: InvoiceEmailModel) {
  return {
    subject: invoiceEmailSubject(model.invoiceNumberLabel),
    html: renderInvoiceEmailHtml(model),
    text: renderInvoiceEmailText(model),
  };
}
