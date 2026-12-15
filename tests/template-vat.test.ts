import { describe, it, expect } from 'vitest';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { COLOURS, COMPANY_BLOCK, RIGHT_COLUMN, TABLE } from '@/features/invoice/template-geometry';
import { paginateInvoice } from '@/features/invoice/pagination';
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
    invoiceNumberLabel: '04-12-26-1024',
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
  // Some blocks carry a class, which the layout check uses to find them.
  const re =
    /<div (?:class="[^"]*" )?style="position:absolute;left:([\d.-]+)pt;top:([\d.-]+)pt;[^"]*"[^>]*>([\s\S]*?)<\/div>/g;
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
    // Expanded on the current template: the Word original's "ACCOUNT NO. :",
    // "VAT NO.", "PHONE NO.", "WEB" and "E-MAIL" are written out in full.
    const order = [
      'Company Registration:',
      'VAT Number:',
      'Invoice Number:',
      'Date:',
      'Account Name:',
      'Sort Code:',
      'Account Number:',
      'Phone Number:',
      'Website:',
      'Email Address:',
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

  it('leaves no abbreviated label on the current template', async () => {
    const html = await renderInvoiceHtml(vatModel());
    for (const abbreviation of ['ACCOUNT NO.', 'VAT NO.', 'PHONE NO.', 'WEB:', 'E-MAIL', 'REGISTRATION NO.']) {
      expect(html, abbreviation).not.toContain(abbreviation);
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

  it('omits the VAT line for a business that has no VAT number', async () => {
    const html = await renderInvoiceHtml(
      vatModel({ company: { ...TEMPLATE_DEFAULTS, vatNumber: '' } }),
    );
    expect(labelled(html, 'VAT Number:')).toBeUndefined();
    expect(labelled(html, 'Phone Number:')).toBeDefined();
    const letterhead = blocks(html).filter((b) => Math.abs(b.left - COMPANY_BLOCK.left) < 0.01);
    expect(letterhead.length).toBe(9);
  });

  it('groups Company Registration and VAT Number together with extra spacing before the remaining details', async () => {
    const html = await renderInvoiceHtml(vatModel());
    const tops = blocks(html)
      .filter((b) => Math.abs(b.left - COMPANY_BLOCK.left) < 0.01)
      .map((b) => b.top)
      .sort((a, b) => a - b);
    for (let i = 1; i < tops.length; i += 1) {
      const expected =
        i === 2
          ? COMPANY_BLOCK.modernPitch + COMPANY_BLOCK.modernGroupGap
          : COMPANY_BLOCK.modernPitch;
      expect(tops[i]! - tops[i - 1]!, `gap ${i}`).toBeCloseTo(expected, 2);
    }

    const noVatHtml = await renderInvoiceHtml(
      vatModel({ company: { ...TEMPLATE_DEFAULTS, vatNumber: '' } }),
    );
    const noVatTops = blocks(noVatHtml)
      .filter((b) => Math.abs(b.left - COMPANY_BLOCK.left) < 0.01)
      .map((b) => b.top)
      .sort((a, b) => a - b);
    expect(noVatTops[1]! - noVatTops[0]!, 'gap after Company Registration without VAT').toBeCloseTo(
      COMPANY_BLOCK.modernPitch + COMPANY_BLOCK.modernGroupGap,
      2,
    );
  });

  /**
   * The defect this pins is the one that reached every VAT invoice: with ten
   * letterhead lines at the Word original's pitches the last of them, the
   * e-mail address, was drawn at ink top 349.9 -- its descenders inside the
   * items table, whose top rule is at 358.2 -- so it printed over the navy
   * header. It is measured here rather than described, because a tenth line
   * appears only when the business has a VAT number.
   */
  it('finishes clear of the items table, with a VAT number and without', async () => {
    for (const vatNumber of [TEMPLATE_DEFAULTS.vatNumber, '']) {
      const html = await renderInvoiceHtml(
        vatModel({ company: { ...TEMPLATE_DEFAULTS, vatNumber } }),
      );
      const letterhead = blocks(html).filter(
        (b) => Math.abs(b.left - COMPANY_BLOCK.left) < 0.01,
      );
      const lowest = Math.max(...letterhead.map((b) => b.top));
      // Box top plus the 10 pt line box: the bottom of the type.
      expect(lowest + COMPANY_BLOCK.primaryFontSize, `vatNumber "${vatNumber}"`).toBeLessThan(
        TABLE.top,
      );
    }
  });
});

describe('the vehicle box', () => {
  it('holds two lines on the current template, both inside the rule', async () => {
    const html = await renderInvoiceHtml(vatModel());
    expect(labelled(html, 'Registration Number:')).toBeDefined();
    expect(labelled(html, 'Vehicle Model:')).toBeDefined();
    // COLOR is not on the 3 December template, and the box is too short for it.
    expect(labelled(html, 'Colour:')).toBeUndefined();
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
  it('prints the seven VAT template columns, numbered, without the Value column', async () => {
    const html = await renderInvoiceHtml(vatModel());
    expect(TABLE.columns.map((c) => c.label)).toEqual([
      'No.',
      'Part Number',
      'Description',
      'Quantity',
      'Price',
      'VAT Rate',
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

/**
 * The numbered, priced item table.
 *
 * Every assertion here is about how a figure is PRESENTED. None of them
 * recalculates anything: the models below carry pence worked out by hand from
 * the confirmed rules (Value = Quantity x Price, VAT = Value x rate, Gross =
 * Value + VAT, Balance Due = Total - Paid), and the template is checked for
 * printing exactly those pence.
 */
describe('item numbering', () => {
  const threeLines = () =>
    vatModel({
      items: [
        { partNumber: 'A-1', description: 'First line', quantity: '1', pricePence: 10_000, valuePence: 10_000, vatRateBasisPoints: 2000, vatPence: 2_000, grossPence: 12_000 },
        { partNumber: 'B-2', description: 'Second line', quantity: '2', pricePence: 5_000, valuePence: 10_000, vatRateBasisPoints: 2000, vatPence: 2_000, grossPence: 12_000 },
        { partNumber: 'C-3', description: 'Third line', quantity: '3', pricePence: 1_000, valuePence: 3_000, vatRateBasisPoints: 0, vatPence: 0, grossPence: 3_000 },
      ],
      totalValuePence: 23_000,
      totalVatPence: 4_000,
      totalAmountPence: 27_000,
      amountPaidPence: 10_000,
      balanceDuePence: 17_000,
    });

  /** The cells of each item row, in order, as the markup has them. */
  function itemRows(html: string): string[][] {
    const cellRe = /<div class="mtc-item-cell" data-column="[^"]*"[^>]*>([\s\S]*?)<\/div>/g;
    // Split on the row marker rather than matching a whole row: a row's last
    // cell closes against the row's own closing tag, so a lookahead for the
    // end of the row swallows it.
    return html
      .split('<div class="mtc-item-row"')
      .slice(1)
      .map((chunk) =>
        [...chunk.matchAll(cellRe)].map((m) =>
          m[1]!
            .replace(/<[^>]+>/g, '')
            .replace(/&#x27;/g, "'")
            .replace(/&amp;/g, '&')
            .trim(),
        ),
      );
  }

  it('numbers every line sequentially from one, in displayed order', async () => {
    const rows = itemRows(await renderInvoiceHtml(threeLines()));
    expect(rows).toHaveLength(3);
    expect(rows.map((cells) => cells[0])).toEqual(['1', '2', '3']);
    // And each number stays on the row of the part it numbers.
    expect(rows.map((cells) => cells[1])).toEqual(['A-1', 'B-2', 'C-3']);
  });

  it('gives each item its own row, with every column on that row', async () => {
    const rows = itemRows(await renderInvoiceHtml(threeLines()));
    for (const cells of rows) {
      expect(cells).toHaveLength(TABLE.columns.length);
    }
    expect(rows[1]).toEqual(['2', 'B-2', 'Second line', '2', '£50.00', '20.00%', '£120.00']);
  });

  it('carries the numbering on across a page break rather than restarting', async () => {
    const items = Array.from({ length: 22 }, (_, i) => ({
      partNumber: `PART-${i + 1}`,
      description: `Service line ${i + 1} with a description long enough to wrap onto a second line`,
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
        totalValuePence: 220_000,
        totalVatPence: 44_000,
        totalAmountPence: 264_000,
        amountPaidPence: 0,
        balanceDuePence: 264_000,
      }),
    );
    const numbers = itemRows(html).map((cells) => Number(cells[0]));
    expect(numbers).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    expect(html).toContain('Page 1 of');
  });

  it('never leaves the totals on a page with no items', async () => {
    // Seven wrapping lines fill page one exactly, which used to push TOTAL
    // AMOUNT, BALANCE PAID and BALANCE DUE onto a page of their own.
    const longDescription =
      'Michelin Pilot Sport 5 245/40R18 XL \u2014 mobile fitting, wheel balancing and new valve included';
    const items = Array.from({ length: 7 }, (_, i) => ({
      partNumber: `PART-${i + 1}`,
      description: longDescription,
      quantity: '1',
      pricePence: 10_000,
      valuePence: 10_000,
      vatRateBasisPoints: 2000,
      vatPence: 2_000,
      grossPence: 12_000,
    }));
    const pages = paginateInvoice(items);
    const totalsPage = pages.find((page) => page.showTotals);
    expect(totalsPage).toBeDefined();
    expect(totalsPage!.items.length).toBeGreaterThan(0);
  });
});

describe('money on the page', () => {
  const model = () =>
    vatModel({
      items: [
        { partNumber: 'NT-01', description: 'New tyres', quantity: '2', pricePence: 19_000, valuePence: 38_000, vatRateBasisPoints: 2000, vatPence: 7_600, grossPence: 45_600 },
        { partNumber: 'CO-01', description: 'Call out charges', quantity: '1', pricePence: 9_500, valuePence: 9_500, vatRateBasisPoints: 2000, vatPence: 1_900, grossPence: 11_400 },
      ],
      totalValuePence: 47_500,
      totalVatPence: 9_500,
      totalAmountPence: 57_000,
      amountPaidPence: 10_000,
      balanceDuePence: 47_000,
    });

  it('prints the pound sign before every price, gross and total', async () => {
    const html = await renderInvoiceHtml(model());
    for (const amount of ['£190.00', '£456.00', '£95.00', '£114.00', '£570.00', '£100.00', '£470.00']) {
      expect(html, amount).toContain(amount);
    }
    // No bare figure left anywhere a money figure is printed.
    for (const bare of ['>190.00<', '>456.00<', '>570.00<', '>470.00<']) {
      expect(html, bare).not.toContain(bare);
    }
  });

  it('leaves quantities and VAT rates alone', async () => {
    const html = await renderInvoiceHtml(model());
    expect(html).toContain('>20.00%<');
    expect(html).not.toContain('£20.00%');
    expect(html).not.toContain('£2<');
    expect(html).toContain('>2<');
  });

  it('does not change the figures, only how they are written', async () => {
    const html = await renderInvoiceHtml(model());
    // Gross = Value + VAT on each line; the total is the sum of the Gross
    // column; Balance Due is Total - Paid, with no VAT added to what was paid.
    expect(45_600 + 11_400).toBe(57_000);
    expect(57_000 - 10_000).toBe(47_000);
    expect(html).toContain('£570.00');
    expect(html).toContain('£470.00');
    // The amount paid is printed exactly as recorded.
    expect(html).toContain('£100.00');
  });

  it('keeps the bare figures on an invoice issued under the pre-VAT template', async () => {
    const html = await renderInvoiceHtml(
      vatModel({ calculationRuleId: 'gross-equals-value', showsVat: false }),
    );
    // The totals block always carried the symbol; the item cells did not, and
    // an already-issued document keeps the shape it was issued in.
    expect(html).toContain('>100.00<');
    expect(html).not.toContain('>£100.00<');
  });
});

describe('the totals block', () => {
  it('sets BALANCE DUE apart from the two rows above it', async () => {
    const html = await renderInvoiceHtml(vatModel());
    // The tint is drawn once, on the last row only.
    expect((html.match(new RegExp(COLOURS.totalsHighlightFill, 'gi')) ?? []).length).toBe(1);
  });

  /** How each totals amount is placed in its cell. */
  function amountAlignments(html: string): string[] {
    return [...html.matchAll(/justify-content:([a-z-]+)[^"]*"><span>-?£/g)].map((m) => m[1]!);
  }

  it('ranges the amounts right, under the Gross column', async () => {
    const alignments = amountAlignments(await renderInvoiceHtml(vatModel()));
    expect(alignments).toHaveLength(3);
    expect(alignments.every((a) => a === 'flex-end')).toBe(true);
  });

  it('leaves the pre-VAT template totals centred, as issued', async () => {
    const alignments = amountAlignments(
      await renderInvoiceHtml(vatModel({ calculationRuleId: 'gross-equals-value', showsVat: false })),
    );
    expect(alignments).toHaveLength(3);
    expect(alignments.every((a) => a === 'center')).toBe(true);
  });
});
