import 'server-only';
import { chromium, type Browser } from 'playwright-core';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { PAGE } from '@/features/invoice/template-geometry';
import type { InvoiceRenderModel } from '@/features/invoice/types';

/**
 * Server-side PDF generation.
 *
 * The HTML handed to Chromium comes from the SAME React component the browser
 * preview uses, so what an employee approves on screen is what gets printed.
 * Assets (logo, watermark, fonts) are inlined as data URIs, which means rendering
 * makes no network request and needs no authenticated self-call -- the renderer
 * cannot be affected by session state, DNS, or the app being mid-deploy.
 */

declare global {
  // eslint-disable-next-line no-var
  var __mtcBrowser: Browser | undefined;
}

async function getBrowser(): Promise<Browser> {
  if (global.__mtcBrowser?.isConnected()) return global.__mtcBrowser;

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined;
  const browser = await chromium.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  global.__mtcBrowser = browser;
  return browser;
}

export async function closeBrowser(): Promise<void> {
  if (global.__mtcBrowser) {
    await global.__mtcBrowser.close().catch(() => undefined);
    global.__mtcBrowser = undefined;
  }
}

export class PdfGenerationError extends Error {}

/**
 * Render an invoice to a PDF buffer.
 *
 * The page size is given explicitly as 595 x 842.5 pt -- the exact size Word uses
 * for this document (11900 x 16850 twips, i.e. A4) -- so the output lines up with
 * the original to the point rather than being re-flowed onto Chromium's nominal
 * 595.28 x 841.89 pt A4 and drifting.
 */
export async function generateInvoicePdf(model: InvoiceRenderModel): Promise<Buffer> {
  const html = await renderInvoiceHtml(model);
  const browser = await getBrowser();
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await page.setContent(html, { waitUntil: 'load' });
    // Fonts must be ready before layout is measured, or metrics shift mid-render.
    await page.evaluate(() => document.fonts.ready);

    const pdf = await page.pdf({
      // Chromium's pdf() accepts px, in, cm and mm -- NOT pt, which it rejects
      // outright ("Failed to parse parameter value: 595pt"). The measurements are
      // in points, so they are converted to inches here at full precision:
      // 595 pt = 8.2638..in, 842.5 pt = 11.7013..in.
      width: `${PAGE.width / 72}in`,
      height: `${PAGE.height / 72}in`,
      printBackground: true,
      /**
       * `preferCSSPageSize: false` on purpose.
       *
       * With it true, Chromium resolved the CSS `@page` size to its own nominal
       * A4 -- a 841.92 pt page box holding an 842.5 pt page element, which clips
       * the bottom edge and risks a blank trailing page once there is more than
       * one page. With it false the requested size is used and quantised up to
       * the nearest 1/300 in, giving 842.88 pt: 0.38 pt (0.13 mm) of extra white
       * space below the footer, where the lowest ink sits at 782.8 pt. That is
       * well inside print tolerance and, unlike clipping, cannot lose anything.
       */
      preferCSSPageSize: false,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
      displayHeaderFooter: false,
    });

    if (!pdf || pdf.length < 1000) {
      throw new PdfGenerationError('Chromium produced an empty PDF.');
    }
    return Buffer.from(pdf);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new PdfGenerationError(`Failed to render invoice PDF: ${message}`);
  } finally {
    await page.close().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}

export { renderInvoiceHtml };
