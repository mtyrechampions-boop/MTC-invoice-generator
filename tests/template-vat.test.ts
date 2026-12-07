import { describe, it, expect } from 'vitest';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { COMPANY_BLOCK, RIGHT_COLUMN, TABLE } from '@/features/invoice/template-geometry';
import type { InvoiceRenderModel } from '@/features/invoice/types';

/**
 * The 3 December template, as it is actually drawn.
 *
 * These are not arithmetic tests -- tests/vat.test.ts covers the figures. They
 * check the document's geometry, because the two defects that reached a
 * rendered invoice were both positional and neither would have failed a test
 * about numbers:
 *
 *   1. VAT NO. and PHONE NO. were drawn at the same height, printing one line
 *      of text on top of another, because the second group of letterhead lines
 *      sat at a fixed position while the first grew by a line.
 *   2. COLOR was printed into a box that the new template had shortened to two
 *      lines, so it was clipped by its own rule.
 *
 * Both are obvious in a picture and invisible in a figure, so they are pinned
 * here by measuring the positions in the markup.
 */

function vatModel(overrides?: Partial<InvoiceRenderModel>): InvoiceRenderModel {
  return {
    invoiceNumber: 1024,
    invoiceDateISO: '2026-12-04T00:00:00.000Z',
    company: { ...TEMPLATE_DEFAULTS },
    vehicle: { registrationNumber: 'HV22 0ZJ', vehicleModel: 'Ford Transit', colour: 'White' },
    customer: { name: 'Lastmile Courier Ltd', address: '12 Example Way\nLondon' },
    items: [
      {
        partNumber: 'DEMO-100',
        description: 'One hundred pounds at twenty percent',
        quantity: '1',
        pricePence: 10_000,
        valuePence: 10_000,
        grossPence: 12_000,
        vatRateBasisPoints: 2000,
        vatPence: 2_000,
      },
    ],
    totalAmountPence: 12_000,
    totalValuePence: 10_000,
    totalVatPence: 2_000,
    amountPaidPence: 0,
    balanceDuePence: 12_000,
    status: 'finalised',
    calculationRuleId: 'gross-is-value-plus-line-vat',
    showsVat: true,
    ...overrides,
  };
}

/** Every absolutely-positioned block in the markup, as { top, left, text }. */
function blocks(html: string): Array<{ top: number; left: number; text: string }> {
  const out: Array<{ top: number; left: number; text: string }> = [];
  const re = /<div style="position:absolute;left:([\d.-]+)pt;top:([\d.-]+)pt;[^"]*"[^>]*>([\s\S]*?)<\/div>/g;
  for (const m of html.matchAll(re)) {
    const text = m[3]!.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').trim();
    out.push({ left: Number(m[1]), top: Number(m[2]), text });
  }
  return out;
}

/** The block whose text starts with a label, or undefined. */
function labelled(html: string, label: string) {
  return blocks(html).find((b) => b.text.startsWith(label));
}

describe('the letterhead', () => {
  it('prints all ten lines in the order the template has them', async () => {
    const html = await renderInvoiceHtml(vatModel());
    const order = [
      'COMPANY REGISTRATION:',
      'INVOICE NUMBER:',
      'DATE:',
      'ACCOUNT NAME:',
      'SORT CODE:',
      'ACCOUNT NO. :',
      'VAT NO.:',
      'PHONE NO. :',
      'WEB:',
      'E-MAIL:',
    ];
    const tops = order.map((label) => {
      const block = labelled(html, label);
      expect(block, label).toBeDefined();
      return block!.top;
    });
    // Strictly increasing: each line is below the one before it.
    for (let i = 1; i < tops.length; i += 1) {
      expect(tops[i]!, `${order[i]} must sit below ${order[i - 1]}`).toBeGreaterThan(tops[i - 1]!);
    }
  });

  it('never draws two letterhead lines at the same height', async () => {
    // The actual defect: VAT NO. at 294.4 and PHONE NO. at 292.0, overprinted.
    const html = await renderInvoiceHtml(vatModel());
    const letterhead = blocks(html).filter(
      (b) => Math.abs(b.left - COMPANY_BLOCK.left) < 0.01,
    );
    expect(letterhead.length).toBe(10);
    const tops = letterhead.map((b) => b.top).sort((a, b) => a - b);
    for (let i = 1; i < tops.length; i += 1) {
      // A line is 10pt; anything closer than 8pt is an overlap, not a layout.
      expect(tops[i]! - tops[i - 1]!, `lines ${i - 1} and ${i} overlap`).toBeGreaterThan(8);
    }
  });

  it('puts the second group back at its original height when there is no VAT number', async () => {
    // A business without a VAT number prints the six-line letterhead, and it
    // must land exactly where the previous template had it.
    const html = await renderInvoiceHtml(
      vatModel({ company: { ...TEMPLATE_DEFAULTS, vatNumber: '' } }),
    );
    expect(labelled(html, 'VAT NO.:')).toBeUndefined();
    const phone = labelled(html, 'PHONE NO. :');
    expect(phone).toBeDefined();
    const expected =
      COMPANY_BLOCK.firstLineInkTop + 5 * COMPANY_BLOCK.primaryPitch + COMPANY_BLOCK.secondaryGap;
    // The ink top is converted to a box top for rendering, so compare the
    // difference against the VAT case rather than the raw constant.
    const withVat = labelled(
      await renderInvoiceHtml(vatModel()),
      'PHONE NO. :',
    );
    expect(withVat!.top - phone!.top).toBeCloseTo(COMPANY_BLOCK.primaryPitch, 2);
    expect(expected).toBeCloseTo(292.0, 2);
  });
});

describe('the vehicle box', () => {
  it('holds two lines on the current template, both inside the rule', async () => {
    const html = await renderInvoiceHtml(vatModel());
    expect(labelled(html, 'REGISTRATION NO.:')).toBeDefined();
    expect(labelled(html, 'VEHICLE MODEL:')).toBeDefined();
    // COLOR is not on the 3 December template, and the box is too short for it.
    expect(labelled(html, 'COLOR:')).toBeUndefined();

    const lastLineInk =
      RIGHT_COLUMN.vehicleFirstLineInkTop + 1 * RIGHT_COLUMN.linePitch + RIGHT_COLUMN.labelFontSize;
    expect(
      lastLineInk,
      'the second line must finish inside the box',
    ).toBeLessThan(RIGHT_COLUMN.vehicleBoxHeight);
  });

  it('keeps three lines, and the taller box, for an invoice issued under the old template', async () => {
    const html = await renderInvoiceHtml(
      vatModel({ calculationRuleId: 'gross-equals-value', showsVat: false }),
    );
    expect(labelled(html, 'COLOR:')).toBeDefined();
    const lastLineInk =
      RIGHT_COLUMN.vehicleFirstLineInkTop + 2 * RIGHT_COLUMN.linePitch + RIGHT_COLUMN.labelFontSize;
    expect(lastLineInk).toBeLessThan(RIGHT_COLUMN.legacyVehicleBoxHeight);
  });
});

describe('the items table', () => {
  it('prints the six VAT template columns without the Value column', async () => {
    const html = await renderInvoiceHtml(vatModel());
    expect(TABLE.columns.map((c) => c.label)).toEqual([
      'Part Number',
      'Description',
      'Quantity',
      'Price',
      'Vat Rate',
      'Gross',
    ]);
    for (const column of TABLE.columns) {
      expect(html, column.label).toContain(column.label);
    }
    expect(html).not.toContain('<span>Value</span>');
    const totalColsWidth = TABLE.columns.reduce((sum, c) => sum + c.width, 0);
    expect(totalColsWidth).toBeCloseTo(TABLE.width, 2);
  });

  it('renders the sample VAT invoice with correct Gross and totals without a Value column', async () => {
    const model = vatModel({
      items: [
        {
          partNumber: 'NT-01',
          description: 'New Tyres',
          quantity: '1',
          pricePence: 16_314,
          valuePence: 16_314,
          vatRateBasisPoints: 2000,
          vatPence: 3_263,
          grossPence: 19_577,
        },
        {
          partNumber: 'CO-01',
          description: 'Call Out Charges',
          quantity: '1',
          pricePence: 9_500,
          valuePence: 9_500,
          vatRateBasisPoints: 2000,
          vatPence: 1_900,
          grossPence: 11_400,
        },
      ],
      totalValuePence: 25_814,
      totalVatPence: 5_163,
      totalAmountPence: 30_977,
      amountPaidPence: 8_000,
      balanceDuePence: 22_977,
    });
    const html = await renderInvoiceHtml(model);
    expect(html).not.toContain('<span>Value</span>');
    expect(html).toContain('New Tyres');
    expect(html).toContain('163.14');
    expect(html).toContain('195.77');
    expect(html).toContain('Call Out Charges');
    expect(html).toContain('95.00');
    expect(html).toContain('114.00');
    expect(html).toContain('20.00%');
    expect(html).toContain('£309.77');
    expect(html).toContain('£80.00');
    expect(html).toContain('£229.77');
  });

  it('handles long descriptions and multi-page pagination cleanly', async () => {
    const longDesc =
      'Michelin Pilot Sport 5 245/40R18 XL Mobile Fitting Balanced and Valve Replacement Included';
    const items = Array.from({ length: 18 }, (_, i) => ({
      partNumber: `PART-${i + 1}`,
      description: i === 0 ? longDesc : `Standard tyre service line ${i + 1}`,
      quantity: '1',
      pricePence: 10_000,
      valuePence: 10_000,
      vatRateBasisPoints: 2000,
      vatPence: 2_000,
      grossPence: 12_000,
    }));
    const html = await renderInvoiceHtml(
      vatModel({
        items,
        totalValuePence: 180_000,
        totalVatPence: 36_000,
        totalAmountPence: 216_000,
        amountPaidPence: 0,
        balanceDuePence: 216_000,
      }),
    );
    expect(html).toContain(longDesc);
    expect(html).toContain('Page 2 of 2');
    expect(html).not.toContain('<span>Value</span>');
  });

  it('prints the rate exactly as the template does, to two decimals', async () => {
    const html = await renderInvoiceHtml(vatModel());
    // The supplied document shows "20.00%" against a £166.67 line.
    expect(html).toContain('20.00%');
  });

  it('prints a decimal rate as typed, not rounded to a whole percent', async () => {
    const model = vatModel();
    model.items[0]!.vatRateBasisPoints = 1750;
    model.items[0]!.vatPence = 1_750;
    model.items[0]!.grossPence = 11_750;
    const html = await renderInvoiceHtml(model);
    expect(html).toContain('17.50%');
  });

  it('keeps the six-column grid and AMOUNT PAID for an invoice already issued', async () => {
    const html = await renderInvoiceHtml(
      vatModel({ calculationRuleId: 'gross-equals-value', showsVat: false }),
    );
    expect(html).not.toContain('Vat Rate');
    expect(html).toContain('AMOUNT PAID');
    expect(html).not.toContain('BALANCE PAID');
  });

  it('renders the full vehicle model name without ellipsis truncation', async () => {
    const html = await renderInvoiceHtml(
      vatModel({
        vehicle: {
          registrationNumber: 'JS25MUD',
          vehicleModel: 'Mini Cooper S Clubman All4',
          colour: '',
        },
      }),
    );
    expect(html).toContain('Mini Cooper S Clubman All4');
    // The VEHICLE MODEL block wraps cleanly instead of clipping with ellipsis.
    expect(html).toContain('overflow-wrap:break-word');
  });

  it('uses the template wording BALANCE PAID on a VAT invoice', async () => {
    const html = await renderInvoiceHtml(vatModel());
    expect(html).toContain('TOTAL AMOUNT');
    expect(html).toContain('BALANCE PAID');
    expect(html).toContain('BALANCE DUE');
  });
});
