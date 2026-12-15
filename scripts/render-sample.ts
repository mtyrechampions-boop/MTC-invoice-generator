/**
 * SAMPLE INVOICE RENDERER
 * =======================
 *
 * Renders a worked invoice through the real template and writes one PNG per
 * page plus the PDF, so a layout change can be looked at rather than guessed
 * at. Nothing here touches the database: the model is built in memory, so it
 * cannot read or alter a production invoice.
 *
 * Usage:
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/render-sample.ts --out <dir>
 *     [--legacy]      the pre-VAT template
 *     [--long]        22 lines, to see pagination
 *     [--items <n>]   n lines, half of them wrapping, to see row spacing
 *
 * The sample deliberately carries everything the layout has to survive: seven
 * lines with different part numbers, quantities, prices and VAT rates, a
 * description long enough to wrap twice, a four-line customer address, a long
 * vehicle model, a non-zero amount paid and a remaining balance.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { renderInvoiceHtml } from '../src/features/invoice/render-html';
import { PAGE } from '../src/features/invoice/template-geometry';
import { TEMPLATE_DEFAULTS } from '../src/models/CompanySettings';
import type { InvoiceRenderModel, RenderItem } from '../src/features/invoice/types';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

/** value, vat and gross derived exactly as the engine derives them. */
function line(
  partNumber: string,
  description: string,
  quantity: string,
  pricePence: number,
  basisPoints: number,
): RenderItem {
  const valuePence = Math.round(Number(quantity) * pricePence);
  const vatPence = Math.round((valuePence * basisPoints) / 10_000);
  return {
    partNumber,
    description,
    quantity,
    pricePence,
    valuePence,
    grossPence: valuePence + vatPence,
    vatRateBasisPoints: basisPoints,
    vatPence,
  };
}

export function sampleInvoice(showsVat: boolean, items: RenderItem[]): InvoiceRenderModel {
  const totalValuePence = items.reduce((s, i) => s + i.valuePence, 0);
  const totalVatPence = items.reduce((s, i) => s + i.vatPence, 0);
  const totalAmountPence = items.reduce((s, i) => s + i.grossPence, 0);
  const amountPaidPence = 10_000;
  return {
    invoiceNumber: 9001,
    invoiceNumberLabel: '09-12-26-9001',
    invoiceDateISO: '2026-12-09T00:00:00.000Z',
    company: { ...TEMPLATE_DEFAULTS },
    vehicle: {
      registrationNumber: 'HV22 0ZJ',
      vehicleModel: 'Ford Transit Custom 320 Limited L2H1',
      colour: 'White',
    },
    customer: {
      name: 'Lastmile Courier Logistics (Southern) Limited',
      address: 'Unit 14B, Riverside Industrial Estate\n221 Grosvenor Road\nAldershot\nHampshire GU11 3HY',
    },
    items,
    totalAmountPence,
    totalValuePence,
    totalVatPence,
    amountPaidPence,
    balanceDuePence: totalAmountPence - amountPaidPence,
    status: 'finalised',
    calculationRuleId: showsVat ? 'gross-is-value-plus-line-vat' : 'gross-equals-value',
    showsVat,
  };
}

export function sampleItems(): RenderItem[] {
  return [
    line('MICH-24540', 'Michelin Pilot Sport 5 245/40R18 XL — mobile fitting, wheel balancing and new valve included', '2', 19_000, 2000),
    line('CO-01', 'Mobile tyre callout charge', '1', 9_500, 2000),
    line('TPMS-V2', 'TPMS valve service kit', '4', 1_250, 2000),
    line('DISP-TYR', 'Old tyre disposal (environmental levy, zero rated)', '2', 350, 0),
    line('BAL-WHL', 'Wheel balance and alignment check', '1', 2_450, 2000),
    line('LOCK-NUT', 'Locking wheel nut removal — seized nut, extended labour', '0.5', 4_800, 1750),
    line('VALVE-STD', 'Standard rubber valve', '2', 199, 2000),
  ];
}

async function main(): Promise<void> {
  const outDir = path.resolve(arg('out', 'tests/output/sample'));
  const legacy = process.argv.includes('--legacy');
  const long = process.argv.includes('--long');
  /**
   * --blank: every optional vehicle and customer detail empty.
   *
   * All five are optional, so this is an invoice the business can really issue.
   * It is here to be looked at: the two ruled boxes should keep their height and
   * print no caption they have nothing to follow.
   */
  const blank = process.argv.includes('--blank');
  await mkdir(outDir, { recursive: true });

  const count = Number(arg('items', '0'));
  const items = long
    ? Array.from({ length: 22 }, (_, i) =>
        line(`PART-${1000 + i}`, `Service line ${i + 1} — mobile fitting with balancing`, '1', 7_500 + i * 125, i % 3 === 0 ? 0 : 2000),
      )
    : count > 0
      ? // Every third line wraps, so the spacing can be judged against both a
        // one-line item and a wrapped one on the same page.
        Array.from({ length: count }, (_, i) =>
          line(
            `PART-${1000 + i}`,
            i % 3 === 2
              ? `Michelin Pilot Sport 5 245/40R18 XL — mobile fitting, wheel balancing and new valve included (line ${i + 1})`
              : `Tyre fitting line ${i + 1}`,
            '1',
            7_500 + i * 125,
            i % 4 === 0 ? 0 : 2000,
          ),
        )
      : sampleItems();
  const model = blank
    ? {
        ...sampleInvoice(!legacy, items),
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
      }
    : sampleInvoice(!legacy, items);
  const html = await renderInvoiceHtml(model);
  await writeFile(path.join(outDir, 'invoice.html'), html, 'utf8');

  const browser = await chromium.launch({ args: ['--font-render-hinting=none'] });
  try {
    const context = await browser.newContext({
      viewport: {
        width: Math.round(PAGE.width * (96 / 72)),
        height: Math.round(PAGE.height * (96 / 72)),
      },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    const pages = await page.$$('.mtc-invoice-page');
    for (const [index, el] of pages.entries()) {
      const file = path.join(outDir, `page-${index + 1}.png`);
      await el.screenshot({ path: file });
      console.log(`wrote ${file}`);
    }

    const pdf = await page.pdf({
      width: `${PAGE.width / 72}in`,
      height: `${PAGE.height / 72}in`,
      printBackground: true,
      preferCSSPageSize: false,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
    });
    await writeFile(path.join(outDir, 'invoice.pdf'), pdf);
    console.log(`wrote ${path.join(outDir, 'invoice.pdf')} (${pages.length} page(s))`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
