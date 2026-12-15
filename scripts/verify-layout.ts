/**
 * LAYOUT CHECK
 * ============
 *
 * Renders the invoice template through a real browser and asserts that nothing
 * is clipped, overprinted or pushed off the page. The template is composed from
 * absolute positions and measured text, so these are exactly the faults it can
 * have, and none of them shows up in a test about figures: the two defects that
 * reached issued invoices were a line of text printed on top of another and a
 * value cut off by its own rule.
 *
 * Usage:
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/verify-layout.ts
 *
 * Every case is rendered in BOTH faces the document can be set in -- Century
 * Gothic, which a Windows machine has, and the bundled URW Gothic, which the
 * server uses -- because a column that fits in one can overflow in the other.
 *
 * It renders in memory only; no invoice record is read or written.
 */
import { chromium, type Page } from 'playwright-core';
import { renderInvoiceHtml } from '../src/features/invoice/render-html';
import { PAGE } from '../src/features/invoice/template-geometry';
import { TEMPLATE_DEFAULTS } from '../src/models/CompanySettings';
import type { InvoiceRenderModel, RenderItem } from '../src/features/invoice/types';

const PX_PER_PT = 96 / 72;
/** Sub-pixel slack: Chromium rounds layout to 1/64 px, and borders land on it. */
const SLACK = 0.75;
/**
 * Slack for a clipping check, in CSS pixels.
 *
 * The pre-VAT column grid sums to 491.65 pt against a 491.6 pt table, which
 * Chromium rounds to one pixel of overflow on a table that has looked correct
 * since it was issued. A clipped character costs several pixels, so 1.25 tells
 * the two apart without re-cutting a grid that already shipped.
 */
const CLIP_SLACK = 1.25;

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

function model(overrides: Partial<InvoiceRenderModel> = {}): InvoiceRenderModel {
  const items = overrides.items ?? [line('TYRE-205', '205/55R16 budget tyre', '4', 5_500, 2000)];
  const totalValuePence = items.reduce((s, i) => s + i.valuePence, 0);
  const totalVatPence = items.reduce((s, i) => s + i.vatPence, 0);
  const totalAmountPence = items.reduce((s, i) => s + i.grossPence, 0);
  return {
    invoiceNumber: 9001,
    invoiceNumberLabel: '09-12-26-9001',
    invoiceDateISO: '2026-12-09T00:00:00.000Z',
    company: { ...TEMPLATE_DEFAULTS },
    vehicle: { registrationNumber: 'HV22 0ZJ', vehicleModel: 'Ford Transit', colour: 'White' },
    customer: { name: 'A Customer Ltd.', address: '1 Example Street\nAldershot\nGU11 1AA' },
    totalAmountPence,
    totalValuePence,
    totalVatPence,
    amountPaidPence: 10_000,
    balanceDuePence: totalAmountPence - 10_000,
    status: 'finalised',
    calculationRuleId: 'gross-is-value-plus-line-vat',
    showsVat: true,
    ...overrides,
    items,
  };
}

interface Case {
  name: string;
  model: InvoiceRenderModel;
}

function cases(): Case[] {
  const longDescription =
    'Michelin Pilot Sport 5 245/40R18 XL — mobile fitting, wheel balancing and new valve included';
  return [
    { name: 'minimal one-line invoice', model: model() },
    {
      name: 'the brief’s worked example (7 lines, long address, part paid)',
      model: model({
        vehicle: {
          registrationNumber: 'HV22 0ZJ',
          vehicleModel: 'Ford Transit Custom 320 Limited L2H1',
          colour: 'White',
        },
        customer: {
          name: 'Lastmile Courier Logistics (Southern) Limited',
          address:
            'Unit 14B, Riverside Industrial Estate\n221 Grosvenor Road\nAldershot\nHampshire GU11 3HY',
        },
        items: [
          line('MICH-24540', longDescription, '2', 19_000, 2000),
          line('CO-01', 'Mobile tyre callout charge', '1', 9_500, 2000),
          line('TPMS-V2', 'TPMS valve service kit', '4', 1_250, 2000),
          line('DISP-TYR', 'Old tyre disposal (environmental levy, zero rated)', '2', 350, 0),
          line('BAL-WHL', 'Wheel balance and alignment check', '1', 2_450, 2000),
          line('LOCK-NUT', 'Locking wheel nut removal — seized nut, extended labour', '0.5', 4_800, 1750),
          line('VALVE-STD', 'Standard rubber valve', '2', 199, 2000),
        ],
      }),
    },
    {
      name: 'widest realistic figures',
      model: model({
        items: [line('ALLOY-20-GLOSSBLK', 'Alloy wheel set, four', '1', 1_234_567, 2000)],
      }),
    },
    {
      name: 'extreme customer and vehicle details',
      model: model({
        vehicle: {
          registrationNumber: 'ABC 1234 LONGPLATE',
          vehicleModel: 'Mercedes-Benz Sprinter 319 CDI Progressive L3H2 RWD Panel Van',
          colour: 'Obsidian Black Metallic',
        },
        customer: {
          name: 'Northern Counties Commercial Vehicle Leasing and Fleet Management Limited',
          address:
            'Unit 14B, Riverside Industrial Estate\nSomething Very Long Road Indeed\n221 Grosvenor Road\nAldershot\nHampshire\nGU11 3HY',
        },
      }),
    },
    {
      name: 'a word longer than its column',
      model: model({
        items: [
          line(
            'SUPERCALIFRAGILISTICEXPIALIDOCIOUS',
            'Antidisestablishmentarianismantidisestablishmentarianism fitted',
            '1',
            9_900,
            2000,
          ),
        ],
      }),
    },
    /**
     * Row spacing has to hold at every length. Two items must not look lost,
     * ten single-line items must still fit beside the totals on one page, and
     * the same counts with descriptions that wrap must not run a row past the
     * items area.
     */
    ...[2, 5, 10].flatMap((count) => [
      {
        name: `${count} items, single-line descriptions`,
        model: model({
          items: Array.from({ length: count }, (_, i) =>
            line(`PART-${i + 1}`, `Tyre fitting line ${i + 1}`, '1', 9_500, 2000),
          ),
        }),
      },
      {
        name: `${count} items, wrapping descriptions`,
        model: model({
          items: Array.from({ length: count }, (_, i) =>
            line(`PART-${i + 1}`, `${longDescription} (line ${i + 1})`, '1', 9_500, 2000),
          ),
        }),
      },
    ]),
    {
      name: 'multi-page (22 lines)',
      model: model({
        items: Array.from({ length: 22 }, (_, i) =>
          line(
            `PART-${1000 + i}`,
            `Service line ${i + 1} — mobile fitting with balancing and valve`,
            '1',
            7_500 + i * 125,
            i % 3 === 0 ? 0 : 2000,
          ),
        ),
      }),
    },
    {
      name: 'an invoice issued under the pre-VAT template',
      model: model({
        calculationRuleId: 'gross-equals-value',
        showsVat: false,
        items: [line('TYRE-205', '205/55R16 budget tyre', '4', 5_500, 0)],
      }),
    },
    /**
     * All five optional details blank, on both templates.
     *
     * Registration number, vehicle model, colour, customer name and customer
     * address are optional at every stage, so this is an invoice the business
     * can really issue -- work with no vehicle to quote and no address to
     * deliver to. The boxes keep their template height and print no caption
     * they have nothing to follow, and these cases are here so that stays true.
     */
    {
      name: 'every optional vehicle and customer detail blank',
      model: model({
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
      }),
    },
    {
      name: 'every optional detail blank, pre-VAT template',
      model: model({
        calculationRuleId: 'gross-equals-value',
        showsVat: false,
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
        items: [line('TYRE-205', '205/55R16 budget tyre', '4', 5_500, 0)],
      }),
    },
    {
      name: 'only a registration number, everything else blank',
      model: model({
        vehicle: { registrationNumber: 'HV22 0ZJ', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
      }),
    },
    {
      name: 'an address but no customer name',
      model: model({
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '1 Example Street\nAldershot\nGU11 1AA' },
      }),
    },
  ];
}

interface Problem {
  page: number;
  kind: string;
  detail: string;
}

async function checkPage(page: Page): Promise<Problem[]> {
  return page.evaluate(
    ({ slack, clipSlack }) => {
      const found: Problem[] = [];
      const pages = Array.from(document.querySelectorAll('.mtc-invoice-page'));

      const overlaps = (a: DOMRect, b: DOMRect) =>
        a.left < b.right - slack &&
        b.left < a.right - slack &&
        a.top < b.bottom - slack &&
        b.top < a.bottom - slack;

      pages.forEach((pageEl, i) => {
        const n = i + 1;
        const pageRect = pageEl.getBoundingClientRect();

        // 1. Nothing clipped by a box it sits in, and nothing wider than its cell.
        for (const el of Array.from(pageEl.querySelectorAll<HTMLElement>('*'))) {
          if (el.scrollWidth > el.clientWidth + clipSlack && el.clientWidth > 0) {
            found.push({
              page: n,
              kind: 'overflows horizontally',
              detail: `${el.className || el.tagName} "${(el.textContent ?? '').slice(0, 48)}" ${
                el.scrollWidth
              } > ${el.clientWidth}`,
            });
          }
        }
        for (const el of Array.from(pageEl.querySelectorAll<HTMLElement>('.mtc-ruled-box'))) {
          if (el.scrollHeight > el.clientHeight + clipSlack) {
            found.push({
              page: n,
              kind: 'text clipped by a ruled box',
              detail: `"${(el.textContent ?? '').slice(0, 56)}" ${el.scrollHeight} > ${el.clientHeight}`,
            });
          }
        }

        // 2. Nothing outside the page.
        for (const el of Array.from(pageEl.querySelectorAll<HTMLElement>('div, img'))) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (
            r.left < pageRect.left - slack ||
            r.right > pageRect.right + slack ||
            r.top < pageRect.top - slack ||
            r.bottom > pageRect.bottom + slack
          ) {
            found.push({
              page: n,
              kind: 'outside the page',
              detail: `${el.className || el.tagName} "${(el.textContent ?? '').slice(0, 40)}"`,
            });
          }
        }

        // 3. No letterhead line printed over another, or over the table.
        const letterhead = Array.from(
          pageEl.querySelectorAll<HTMLElement>('.mtc-letterhead-line'),
        ).map((el) => ({ el, rect: el.getBoundingClientRect() }));
        for (let a = 0; a < letterhead.length; a += 1) {
          for (let b = a + 1; b < letterhead.length; b += 1) {
            if (overlaps(letterhead[a]!.rect, letterhead[b]!.rect)) {
              found.push({
                page: n,
                kind: 'two letterhead lines overprinted',
                detail: `"${letterhead[a]!.el.textContent}" / "${letterhead[b]!.el.textContent}"`,
              });
            }
          }
        }

        const table = pageEl.querySelector<HTMLElement>('.mtc-items-table');
        const boxes = Array.from(pageEl.querySelectorAll<HTMLElement>('.mtc-ruled-box'));
        if (table) {
          const tableRect = table.getBoundingClientRect();
          for (const { el, rect } of letterhead) {
            if (overlaps(rect, tableRect)) {
              found.push({
                page: n,
                kind: 'letterhead printed over the items table',
                detail: `"${el.textContent}"`,
              });
            }
          }
          for (const box of boxes) {
            if (overlaps(box.getBoundingClientRect(), tableRect)) {
              found.push({
                page: n,
                kind: 'a ruled box printed over the items table',
                detail: `"${(box.textContent ?? '').slice(0, 40)}"`,
              });
            }
          }
          // 4. The table, items included, stays clear of the footer.
          const footer = pageEl.querySelector<HTMLElement>('.mtc-footer-top');
          if (footer) {
            const footerTop = footer.getBoundingClientRect().top;
            if (tableRect.bottom > footerTop - slack) {
              found.push({
                page: n,
                kind: 'the items table runs into the footer',
                detail: `table bottom ${tableRect.bottom}px vs footer top ${footerTop}px`,
              });
            }
          }
          const rows = Array.from(pageEl.querySelectorAll<HTMLElement>('.mtc-item-row'));
          const lastRow = rows[rows.length - 1];
          const area = pageEl.querySelector<HTMLElement>('.mtc-items-area');
          if (lastRow && area) {
            const areaRect = area.getBoundingClientRect();
            if (lastRow.getBoundingClientRect().bottom > areaRect.bottom + slack) {
              found.push({
                page: n,
                kind: 'item rows overflow the items area',
                detail: `${rows.length} rows, last bottom ${
                  lastRow.getBoundingClientRect().bottom - areaRect.bottom
                }px past it`,
              });
            }
          }
        }

        // 5. The two ruled boxes must not print over each other.
        for (let a = 0; a < boxes.length; a += 1) {
          for (let b = a + 1; b < boxes.length; b += 1) {
            if (overlaps(boxes[a]!.getBoundingClientRect(), boxes[b]!.getBoundingClientRect())) {
              found.push({ page: n, kind: 'two ruled boxes overlap', detail: '' });
            }
          }
        }
      });

      return found;
    },
    { slack: SLACK, clipSlack: CLIP_SLACK },
  );
}

/** Force one of the two faces, so each case is checked under both. */
function withFont(html: string, face: 'century' | 'urw'): string {
  if (face === 'century') {
    return html.replace(
      '</head>',
      `<style>.mtc-invoice-page, .mtc-invoice-page * { font-family: 'Century Gothic' !important; }</style></head>`,
    );
  }
  return html.replace(
    '</head>',
    `<style>.mtc-invoice-page, .mtc-invoice-page * { font-family: 'URW Gothic' !important; }</style></head>`,
  );
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ args: ['--font-render-hinting=none'] });
  let failures = 0;
  try {
    const context = await browser.newContext({
      viewport: {
        width: Math.round(PAGE.width * PX_PER_PT),
        height: Math.round(PAGE.height * PX_PER_PT),
      },
    });
    const page = await context.newPage();

    for (const testCase of cases()) {
      const html = await renderInvoiceHtml(testCase.model);
      for (const face of ['urw', 'century'] as const) {
        await page.setContent(withFont(html, face), { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready);
        /**
         * tsx compiles this file with esbuild's keepNames, which rewrites a
         * named arrow function into a call to its `__name` helper. The helper
         * exists in Node but not in the page, so a named function inside
         * page.evaluate throws there. This defines an identity one in the page;
         * it is passed as a string so esbuild does not compile it too.
         */
        await page.evaluate('window.__name = window.__name || ((fn) => fn)');
        const problems = await checkPage(page);
        const pageCount = await page.evaluate(
          () => document.querySelectorAll('.mtc-invoice-page').length,
        );
        const label = `${testCase.name} [${face}]`;
        if (problems.length === 0) {
          console.log(`  ok   ${label} (${pageCount} page${pageCount === 1 ? '' : 's'})`);
        } else {
          failures += problems.length;
          console.log(`  FAIL ${label} (${pageCount} pages)`);
          for (const problem of problems) {
            console.log(`         page ${problem.page}: ${problem.kind} -- ${problem.detail}`);
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  if (failures > 0) {
    console.error(`\n${failures} layout problem(s).`);
    process.exit(1);
  }
  console.log('\nNo clipping, overprinting or overflow in any case.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
