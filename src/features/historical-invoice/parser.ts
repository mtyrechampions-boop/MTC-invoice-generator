import type { HistoricalExtractionStatus } from '@/models/HistoricalInvoice';

/**
 * Pure parser for MTC historical invoice text (and closely related invoice layouts).
 *
 * Strictly extracts only what is visibly present in the PDF text. Missing
 * values remain `null` or `''` and are listed in `missingFields` so administrators
 * can review and supply them manually.
 */

export interface ParsedHistoricalInvoiceData {
  invoiceNumber: string | null;
  invoiceNumberNumeric: number | null;
  invoiceDate: Date | null;
  customerName: string;
  customerEmail: string;
  customerAddress: string;
  vehicleRegistration: string;
  vehicleModel: string;
  description: string;
  totalAmount: number | null;
  amountPaid: number | null;
  balanceDue: number | null;
  totalAmountPence: number | null;
  amountPaidPence: number | null;
  balanceDuePence: number | null;
  currency: string;
  extractionStatus: HistoricalExtractionStatus;
  missingFields: string[];
  suspiciousReasons: string[];
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const COMPANY_EMAILS = new Set(['info@mobiletyrechampions.com']);

function parseUtcDate(year: number, monthIdx: number, day: number): Date | null {
  if (year < 1990 || year > 2100 || monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, monthIdx, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== monthIdx ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

export function parseInvoiceDateText(raw: string): Date | null {
  const s = raw.trim();
  if (!s) return null;

  // DD/MM/YYYY or DD-MM-YYYY
  let m = /\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/.exec(s);
  if (m) {
    return parseUtcDate(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  }

  // DD/MM/YY
  m = /\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2})\b/.exec(s);
  if (m) {
    const yy = Number(m[3]);
    const fullYear = yy >= 70 ? 1900 + yy : 2000 + yy;
    return parseUtcDate(fullYear, Number(m[2]) - 1, Number(m[1]));
  }

  // YYYY-MM-DD
  m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s);
  if (m) {
    return parseUtcDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  // 26 Oct 2026 / 26 October 2026
  m = /\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})\b/.exec(s);
  if (m) {
    const month = MONTH_INDEX[m[2]!.toLowerCase()];
    if (month !== undefined) {
      return parseUtcDate(Number(m[3]), month, Number(m[1]));
    }
  }

  return null;
}

function parseMoneyToken(raw: string): { pence: number; currency: string } | null {
  const m = /([£$€])?\s*(-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|-?\d+(?:\.\d{1,2})?)/.exec(raw);
  if (!m) return null;
  const numeric = Number(m[2]!.replace(/,/g, ''));
  if (!Number.isFinite(numeric)) return null;
  const symbol = m[1];
  const currency =
    symbol === '$' ? 'USD' : symbol === '€' ? 'EUR' : symbol === '£' ? 'GBP' : '';
  return {
    pence: Math.round(numeric * 100),
    currency,
  };
}

function stripRightBoxLabels(line: string): string {
  return line
    .replace(/\b(?:DELIVER\s+TO|INVOICE\b.*|REGISTRATION\s*(?:NUMBER|NO\.?)\s*:.*|VEHICLE\s*MODEL\s*:.*|NAME\s*:.*|ADDRESS\s*:.*)$/i, '')
    .trim();
}

function cleanInvoiceNumber(raw: string): { formatted: string | null; numeric: number | null } {
  const trimmed = raw.trim().replace(/[.,;]+$/, '');
  if (!trimmed) return { formatted: null, numeric: null };
  const dateSeqMatch = /(\d{2}-\d{2}-\d{2}-\d+)\b/.exec(trimmed);
  if (dateSeqMatch) {
    const val = dateSeqMatch[1]!;
    const tail = Number(val.slice(val.lastIndexOf('-') + 1));
    return { formatted: val, numeric: Number.isInteger(tail) ? tail : null };
  }
  const hashNum = /#(\d+)\b/.exec(trimmed);
  if (hashNum) {
    return { formatted: `#${hashNum[1]!}`, numeric: Number(hashNum[1]!) };
  }
  const bareNum = /^(\d{2,10})$/.exec(trimmed);
  if (bareNum) {
    return { formatted: `#${bareNum[1]!}`, numeric: Number(bareNum[1]!) };
  }
  return { formatted: trimmed.slice(0, 64), numeric: null };
}

function extractAddressFromColumnSegments(segments: Array<{ x: number; y: number; text: string }>): string {
  const idx = segments.findIndex((s) => /^(?:Address|ADDRESS)\s*:/i.test(s.text));
  if (idx === -1) return '';
  const addrSeg = segments[idx]!;
  const sameCol = segments
    .filter((s) => Math.abs(s.x - addrSeg.x) < 35 && s.y <= addrSeg.y && s.y >= addrSeg.y - 65)
    .sort((a, b) => b.y - a.y);
  const parts: string[] = [];
  for (const s of sameCol) {
    if (parts.length === 0) {
      const first = s.text.replace(/^(?:Address|ADDRESS)\s*:\s*/i, '').trim();
      if (first) parts.push(first);
    } else {
      if (/^(?:No\.|Part\s*Number|Description|Quantity|Price|VAT|Gross|TOTAL)/i.test(s.text)) break;
      if (/:/.test(s.text)) break;
      parts.push(s.text.trim());
    }
  }
  return parts.filter(Boolean).join(', ');
}

export function parseHistoricalInvoiceText(
  rawText: string,
  baseStatus: HistoricalExtractionStatus = 'extracted',
  firstPageSegments?: Array<{ x: number; y: number; text: string }>,
): ParsedHistoricalInvoiceData {
  if (!rawText || baseStatus === 'failed' || baseStatus === 'manual-review-required') {
    return {
      invoiceNumber: null,
      invoiceNumberNumeric: null,
      invoiceDate: null,
      customerName: '',
      customerEmail: '',
      customerAddress: '',
      vehicleRegistration: '',
      vehicleModel: '',
      description: '',
      totalAmount: null,
      amountPaid: null,
      balanceDue: null,
      totalAmountPence: null,
      amountPaidPence: null,
      balanceDuePence: null,
      currency: 'GBP',
      extractionStatus: baseStatus === 'failed' ? 'failed' : 'manual-review-required',
      missingFields: [
        'invoiceNumber',
        'invoiceDate',
        'customerName',
        'vehicleRegistration',
        'totalAmount',
      ],
      suspiciousReasons: [
        baseStatus === 'failed'
          ? 'Text extraction failed.'
          : 'No extractable text layer found; manual review is required.',
      ],
    };
  }

  // Prefer reading each visual segment separately when column segments exist so left/right boxes stay separate.
  const lines = firstPageSegments && firstPageSegments.length > 0
    ? rawText
        .split(/\r?\n/)
        .flatMap((line) => line.split('\t'))
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    : rawText
        .split(/\r?\n/)
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);

  let invoiceNumber: string | null = null;
  let invoiceNumberNumeric: number | null = null;
  let invoiceDate: Date | null = null;
  let customerName = '';
  let customerEmail = '';
  let customerAddress = '';
  let vehicleRegistration = '';
  let vehicleModel = '';
  let totalAmountPence: number | null = null;
  let amountPaidPence: number | null = null;
  let balanceDuePence: number | null = null;
  let currency = 'GBP';

  const suspiciousReasons: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    // 1. Invoice Number (can share a line with Registration Number in 2-column letterhead!)
    if (!invoiceNumber) {
      const invMatch =
        /(?:Invoice\s*Number|INVOICE\s*NUMBER|INVOICE\s*NO\.?)\s*:\s*(.+?)(?=\s+(?:Registration\s*Number|REGISTRATION\s*NO\.?|Vehicle\s*Model|DELIVER|Name|Date)\b|$)/i.exec(
          line,
        );
      if (invMatch?.[1]) {
        const cleaned = cleanInvoiceNumber(invMatch[1]);
        invoiceNumber = cleaned.formatted;
        invoiceNumberNumeric = cleaned.numeric;
      }
    }

    // 2. Invoice Date
    if (!invoiceDate) {
      const dateMatch = /(?:^|\b)(?:Invoice\s*)?DATE\s*:\s*(.+?)(?=\s+(?:Vehicle|Registration|DELIVER|Account|Name)\b|$)/i.exec(
        line,
      );
      if (dateMatch?.[1]) {
        const parsed = parseInvoiceDateText(dateMatch[1]);
        if (parsed) {
          invoiceDate = parsed;
        } else if (/\d/.test(dateMatch[1])) {
          suspiciousReasons.push(`Could not parse invoice date "${dateMatch[1].trim()}".`);
        }
      }
    }

    // 3. Vehicle Registration
    if (!vehicleRegistration) {
      const regMatch =
        /(?:Registration\s*Number|REGISTRATION\s*NO\.?|Reg(?:\.|istration)?\s*No\.?)\s*:\s*([A-Z0-9][A-Z0-9\s-]{1,14}?)(?=\s+(?:Invoice|Date|Vehicle|Colour|Color|Account|DELIVER|Name)\b|$)/i.exec(
          line,
        );
      if (regMatch?.[1]) {
        const candidate = regMatch[1].trim().toUpperCase();
        if (!/^VAT|ACCOUNT|SORT|PHONE/i.test(candidate)) {
          vehicleRegistration = candidate;
        }
      }
    }

    // 4. Vehicle Model (may wrap to the line directly beneath before Colour: or DELIVER TO)
    if (!vehicleModel) {
      const modelMatch = /(?:Vehicle\s*Model|VEHICLE\s*MODEL)\s*:\s*(.+)$/i.exec(line);
      if (modelMatch?.[1]) {
        let modelText = modelMatch[1]
          .replace(/\b(?:Date|Account\s*Name|Sort\s*Code|Account\s*Number|VAT\s*Number)\s*:.*$/i, '')
          .trim();
        const nextLine = lines[i + 1];
        if (
          nextLine &&
          !/^(?:Colour|Color|DELIVER\s+TO|Account|Sort|VAT|Phone|Web|E-?Mail|Name|Invoice|TOTAL|BALANCE|AMOUNT|Part|No\.|Description|Quantity|Price)\b/i.test(
            nextLine,
          ) &&
          !/[£$€:]/.test(nextLine) &&
          nextLine.length <= 45
        ) {
          modelText = `${modelText} ${nextLine}`.trim();
        }
        vehicleModel = modelText;
      }
    }

    // 5. Customer Name (after DELIVER TO / Name: or Customer:)
    if (!customerName) {
      const nameMatch = /(?:^|\s)(?:Name|NAME|Customer(?:\s*Name)?)\s*:\s*(.+)$/i.exec(line);
      if (nameMatch?.[1]) {
        // Avoid matching "Account Name:"
        const preceding = line.slice(0, nameMatch.index);
        if (!/Account\s*$/i.test(preceding)) {
          customerName = stripRightBoxLabels(nameMatch[1]);
        }
      }
    }

    // 6. Customer Address (Address: plus continuation lines before table header)
    if (!customerAddress) {
      const addrMatch = /(?:^|\s)(?:Address|ADDRESS)\s*:\s*(.+)$/i.exec(line);
      if (addrMatch?.[1]) {
        const parts: string[] = [stripRightBoxLabels(addrMatch[1])];
        for (let j = i + 1; j < Math.min(lines.length, i + 5); j += 1) {
          const cont = lines[j]!;
          if (
            /(?:No\.\s*Part|Part\s*Number|Description|TOTAL\s*AMOUNT|BALANCE\s*PAID|Phone\s*Number|Website|Email\s*Address|E-?MAIL)\b/i.test(
              cont,
            )
          ) {
            // If continuation line shares left column contact info + right column address tail, strip left column prefixes?
            // MTC puts address in the right column (x > 350) below x~53 Website/Email, so lines after Email Address can still carry address, or before it.
            break;
          }
          if (/:/.test(cont) || /^www\./i.test(cont)) break;
          parts.push(cont);
        }
        customerAddress = parts.filter(Boolean).join(', ');
      }
    }

    // 7. Customer Email (explicitly excluding MTC's own letterhead email)
    if (!customerEmail) {
      const emails = line.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
      for (const em of emails) {
        const lower = em.toLowerCase();
        if (!COMPANY_EMAILS.has(lower) && !/Email\s*Address\s*:/i.test(line) && !/E-?MAIL\s*:/i.test(line)) {
          customerEmail = lower;
          break;
        }
      }
    }
  }

  // Totals and table rows span horizontally across columns, so inspect whole visual rows here.
  const rawRowLines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  for (const row of rawRowLines) {
    if (totalAmountPence === null) {
      const totalMatch = /(?:TOTAL\s*AMOUNT|INVOICE\s*TOTAL|TOTAL\s*DUE)\s+(.+)$/i.exec(row);
      if (totalMatch?.[1]) {
        const parsed = parseMoneyToken(totalMatch[1]);
        if (parsed) {
          totalAmountPence = parsed.pence;
          if (parsed.currency) currency = parsed.currency;
        }
      }
    }

    if (amountPaidPence === null) {
      const paidMatch = /(?:BALANCE\s*PAID|AMOUNT\s*PAID|PAID\s*TO\s*DATE)\s+(.+)$/i.exec(row);
      if (paidMatch?.[1]) {
        const parsed = parseMoneyToken(paidMatch[1]);
        if (parsed) {
          amountPaidPence = parsed.pence;
          if (parsed.currency) currency = parsed.currency;
        }
      }
    }

    if (balanceDuePence === null) {
      const dueMatch = /(?:BALANCE\s*DUE|AMOUNT\s*DUE)\s+(.+)$/i.exec(row);
      if (dueMatch?.[1]) {
        const parsed = parseMoneyToken(dueMatch[1]);
        if (parsed) {
          balanceDuePence = parsed.pence;
          if (parsed.currency) currency = parsed.currency;
        }
      }
    }
  }

  // Fallback for standalone currency keyword when symbol was absent.
  if (/\bEUR\b/i.test(rawText) && !/£/.test(rawText)) currency = 'EUR';
  else if (/\bUSD\b/i.test(rawText) && !/£/.test(rawText)) currency = 'USD';

  // Use spatial column segments if available for clean multi-line right-column address & descriptions.
  if (firstPageSegments && firstPageSegments.length > 0) {
    const colAddress = extractAddressFromColumnSegments(firstPageSegments);
    if (colAddress) customerAddress = colAddress;
  }

  // Extract item descriptions between table header and TOTAL AMOUNT from row lines.
  const descLines: string[] = [];
  const headerIdx = rawRowLines.findIndex(
    (l) => /Description/i.test(l) && /(Quantity|Price|Gross|Part\s*Number)/i.test(l),
  );
  const totalsIdx = rawRowLines.findIndex((l) => /TOTAL\s*AMOUNT|INVOICE\s*TOTAL/i.test(l));
  if (headerIdx !== -1) {
    const endIdx = totalsIdx > headerIdx ? totalsIdx : rawRowLines.length;
    for (let k = headerIdx + 1; k < endIdx; k += 1) {
      const row = rawRowLines[k]!;
      if (/^(?:Part|Number|Part\s*Number|No\.)$/i.test(row)) continue;
      // Strip trailing price/VAT/gross columns (e.g. "1 £163.14 20.00% £195.77" or "1 333.33 20.00% 400.00")
      const withoutMoney = row
        .replace(/\s+\d+(?:\.\d+)?\s+[£$€]?\d[\d,]*\.\d{2}(?:\s+\d+(?:\.\d+)?%|\s+[£$€]?\d[\d,]*\.\d{2})+.*$/, '')
        .trim();
      // Strip leading item row number + optional alphanumeric part number token like "1 NT-01 "
      const cleanedDesc = withoutMoney
        .replace(/^\d+\s+(?:[A-Z0-9-]{2,15}\s+)?(?=[A-Za-z])/i, '')
        .trim();
      if (cleanedDesc && !/^[\d£$€.,%\s-]+$/.test(cleanedDesc)) {
        descLines.push(cleanedDesc);
      }
    }
  }
  const description = descLines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 2000);

  // Compute missing fields accurately without guessing defaults.
  const missingFields: string[] = [];
  if (!invoiceNumber) missingFields.push('invoiceNumber');
  if (!invoiceDate) missingFields.push('invoiceDate');
  if (!customerName) missingFields.push('customerName');
  if (!vehicleRegistration) missingFields.push('vehicleRegistration');
  if (totalAmountPence === null) missingFields.push('totalAmount');

  // Consistency checks for suspicious financial/date values.
  if (
    totalAmountPence !== null &&
    amountPaidPence !== null &&
    balanceDuePence !== null &&
    Math.abs(totalAmountPence - amountPaidPence - balanceDuePence) > 2
  ) {
    suspiciousReasons.push(
      `Balance due (${(balanceDuePence / 100).toFixed(2)}) does not match total minus paid (${((totalAmountPence - amountPaidPence) / 100).toFixed(2)}).`,
    );
  }
  if (totalAmountPence !== null && totalAmountPence < 0) {
    suspiciousReasons.push('Extracted total amount is negative.');
  }
  if (amountPaidPence !== null && totalAmountPence !== null && amountPaidPence > totalAmountPence) {
    suspiciousReasons.push('Amount paid exceeds total amount.');
  }

  let extractionStatus: HistoricalExtractionStatus = 'extracted';
  if (missingFields.length >= 4) {
    extractionStatus = 'manual-review-required';
  } else if (missingFields.length > 0 || suspiciousReasons.length > 0) {
    extractionStatus = 'partial';
  }

  return {
    invoiceNumber,
    invoiceNumberNumeric,
    invoiceDate,
    customerName,
    customerEmail,
    customerAddress,
    vehicleRegistration,
    vehicleModel,
    description,
    totalAmount: totalAmountPence !== null ? Number((totalAmountPence / 100).toFixed(2)) : null,
    amountPaid: amountPaidPence !== null ? Number((amountPaidPence / 100).toFixed(2)) : null,
    balanceDue: balanceDuePence !== null ? Number((balanceDuePence / 100).toFixed(2)) : null,
    totalAmountPence,
    amountPaidPence,
    balanceDuePence,
    currency,
    extractionStatus,
    missingFields,
    suspiciousReasons,
  };
}
