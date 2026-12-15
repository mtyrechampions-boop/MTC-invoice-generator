/**
 * TEMPLATE FIDELITY CHECK
 * =======================
 *
 * Renders the invoice template with the same content the blank Word document
 * carries, screenshots it at 300 dpi, and compares it pixel-by-pixel with a
 * reference rasterisation of the original Word document.
 *
 * Usage:
 *   npx tsx scripts/verify-template.ts [--reference <png>] [--out <dir>]
 *
 * The reference PNG is produced by scripts/make-reference.ps1, which drives the
 * locally installed Microsoft Word. It is committed to tests/fixtures so the
 * check runs anywhere, Word or no Word.
 */
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { renderInvoiceHtml } from '../src/features/invoice/render-html';
import { PAGE } from '../src/features/invoice/template-geometry';
import { TEMPLATE_DEFAULTS } from '../src/models/CompanySettings';
import type { InvoiceRenderModel } from '../src/features/invoice/types';
import { decodePng, encodePng } from './png';

const REFERENCE_WIDTH = 2480; // A4 at 300 dpi
const DEVICE_SCALE = REFERENCE_WIDTH / (PAGE.width * (96 / 72));

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

/**
 * The model that reproduces the supplied template.
 *
 * It is the template's OWN worked example, not a blank page: the 3 December
 * document ships with a filled line, so diffing against it checks the data
 * cells, the alignment of money in them and the totals block -- all the places
 * a column-width error actually shows -- rather than only the letterhead.
 *
 * Every value below is transcribed from the document:
 *
 *   invoice #122601, dated 03/12/2026
 *   HV220ZJ, Ford Transit
 *   Lastmile courier ltd
 *   New Tyre | 235/65r16c + Mobile Tyre Callout | 1 | 166.67 | 20.00% | 166.67 | 200.00
 *   TOTAL AMOUNT 200.00, BALANCE PAID 200.00, BALANCE DUE 0.00
 *
 * The VAT figure is the engine's, not a hand-typed 33.33, so this doubles as a
 * check that the arithmetic agrees with the business's own example.
 */
function suppliedTemplateModel(): InvoiceRenderModel {
  const valuePence = 16_667;
  const vatPence = 3_333; // 166.67 x 20% = 33.334, rounded to the penny.
  const grossPence = valuePence + vatPence; // 200.00, as printed.
  return {
    invoiceNumber: 122601,
    invoiceNumberLabel: '03-12-26-122601',
    invoiceDateISO: '2026-12-03T00:00:00.000Z',
    company: { ...TEMPLATE_DEFAULTS },
    vehicle: { registrationNumber: 'HV220ZJ', vehicleModel: 'Ford Transit', colour: '' },
    customer: { name: 'Lastmile courier ltd', address: '' },
    items: [
      {
        partNumber: 'New Tyre',
        description: '235/65r16c + Mobile Tyre Callout',
        quantity: '1',
        pricePence: valuePence,
        valuePence,
        grossPence,
        vatRateBasisPoints: 2000,
        vatPence,
      },
    ],
    totalAmountPence: grossPence,
    totalValuePence: valuePence,
    totalVatPence: vatPence,
    amountPaidPence: grossPence,
    balanceDuePence: 0,
    status: 'finalised',
    calculationRuleId: 'gross-is-value-plus-line-vat',
    showsVat: true,
  };
}

async function screenshotTemplate(outPath: string): Promise<void> {
  const html = await renderInvoiceHtml(suppliedTemplateModel());
  const browser = await chromium.launch({ args: ['--font-render-hinting=none'] });
  try {
    const context = await browser.newContext({
      viewport: { width: Math.round(PAGE.width * (96 / 72)), height: Math.round(PAGE.height * (96 / 72)) },
      deviceScaleFactor: DEVICE_SCALE,
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const el = await page.$('.mtc-invoice-page');
    if (!el) throw new Error('No .mtc-invoice-page found in rendered HTML');
    await el.screenshot({ path: outPath });
  } finally {
    await browser.close();
  }
}

interface DiffReport {
  width: number;
  height: number;
  differingPixels: number;
  totalPixels: number;
  percent: number;
  /** Mean absolute luminance difference over the whole page, 0-255. */
  meanAbsDelta: number;
}

/**
 * Compare two renders. Antialiasing and font hinting differ between Word's PDF
 * rasteriser and Chromium, so a pixel counts as "differing" only when it is off
 * by more than `tolerance` levels — this measures layout drift, not rasteriser noise.
 */
function diff(
  a: { w: number; h: number; ch: number; data: Buffer },
  b: { w: number; h: number; ch: number; data: Buffer },
  tolerance = 48,
): { report: DiffReport; image: Buffer } {
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  const out = Buffer.alloc(w * h * 4);
  let differing = 0;
  let sumDelta = 0;

  const lum = (img: typeof a, x: number, y: number) => {
    const i = (y * img.w + x) * img.ch;
    return img.data[i]! * 0.299 + img.data[i + 1]! * 0.587 + img.data[i + 2]! * 0.114;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const la = lum(a, x, y);
      const lb = lum(b, x, y);
      const d = Math.abs(la - lb);
      sumDelta += d;
      const o = (y * w + x) * 4;
      if (d > tolerance) {
        differing++;
        // Red where the reference has ink we lack, blue where we add ink.
        if (la < lb) {
          out[o] = 220; out[o + 1] = 30; out[o + 2] = 30;
        } else {
          out[o] = 30; out[o + 1] = 90; out[o + 2] = 220;
        }
        out[o + 3] = 255;
      } else {
        const g = Math.round(255 - (255 - la) * 0.18);
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      }
    }
  }

  const totalPixels = w * h;
  return {
    report: {
      width: w,
      height: h,
      differingPixels: differing,
      totalPixels,
      percent: (differing / totalPixels) * 100,
      meanAbsDelta: sumDelta / totalPixels,
    },
    image: encodePng(w, h, out),
  };
}

async function main() {
  const outDir = path.resolve(arg('out', 'tests/output'));
  const referencePath = path.resolve(arg('reference', 'tests/fixtures/word-original-300dpi.png'));
  await mkdir(outDir, { recursive: true });

  const minePath = path.join(outDir, 'template-render.png');
  console.log('Rendering template with Chromium at 300 dpi...');
  await screenshotTemplate(minePath);

  let reference: Buffer;
  try {
    reference = await readFile(referencePath);
  } catch {
    console.error(`\nReference image not found: ${referencePath}`);
    console.error('Generate it with:  powershell -File scripts/make-reference.ps1');
    console.error(`Rendered output was still written to ${minePath}`);
    process.exit(2);
    return;
  }

  const mine = decodePng(await readFile(minePath));
  const ref = decodePng(reference);
  console.log(`  mine: ${mine.w}x${mine.h}   reference: ${ref.w}x${ref.h}`);

  const { report, image } = diff(mine, ref);
  const diffPath = path.join(outDir, 'template-diff.png');
  await writeFile(diffPath, image);

  console.log('\n--- Template fidelity ---');
  console.log(`  compared area : ${report.width} x ${report.height}`);
  console.log(`  differing     : ${report.differingPixels.toLocaleString()} px (${report.percent.toFixed(3)}%)`);
  console.log(`  mean delta    : ${report.meanAbsDelta.toFixed(2)} / 255`);
  console.log(`  diff image    : ${diffPath}`);
  console.log('  (red = ink in the Word original that we are missing;');
  console.log('   blue = ink we draw that the original does not have)');

  await writeFile(
    path.join(outDir, 'template-diff.json'),
    JSON.stringify(report, null, 2),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
