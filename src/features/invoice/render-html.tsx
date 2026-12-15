import { readFile } from 'node:fs/promises';
import path from 'node:path';
/**
 * `react-dom/server` is imported lazily, inside the render function.
 *
 * Next refuses a static `react-dom/server` import anywhere in the App Router
 * module graph, because in a page it would usually be a mistake. Here it is
 * correct: the invoice template is rendered to a standalone HTML string that
 * Chromium turns into the PDF, entirely outside React's own rendering. The
 * dynamic import keeps that out of the client graph while leaving this module
 * importable by the build and verification scripts.
 */
type RenderToStaticMarkup = (element: React.ReactElement) => string;

let renderToStaticMarkup: RenderToStaticMarkup | null = null;

async function getRenderer(): Promise<RenderToStaticMarkup> {
  if (!renderToStaticMarkup) {
    const mod = await import('react-dom/server');
    renderToStaticMarkup = mod.renderToStaticMarkup as RenderToStaticMarkup;
  }
  return renderToStaticMarkup;
}
import { InvoiceDocument } from './InvoiceDocument';
import { PAGE, COLOURS } from './template-geometry';
import type { InvoiceRenderModel } from './types';

/**
 * Turns an invoice model into a standalone HTML document with every asset
 * inlined. Shared by PDF generation and by the template verification script, so
 * what the verifier checks is exactly what customers receive.
 *
 * Kept free of `server-only` so build-time tooling can import it directly.
 */

const PUBLIC_DIR = path.join(process.cwd(), 'public');
const assetCache = new Map<string, string>();

export async function assetDataUri(relativePath: string, mime: string): Promise<string> {
  const cached = assetCache.get(relativePath);
  if (cached) return cached;

  const clean = relativePath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, clean);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
    throw new Error(`Refusing to read asset outside /public: ${relativePath}`);
  }
  const buf = await readFile(resolved);
  const uri = `data:${mime};base64,${buf.toString('base64')}`;
  assetCache.set(relativePath, uri);
  return uri;
}

export async function fontFaceCss(): Promise<string> {
  const [book, demi, oblique] = await Promise.all([
    assetDataUri('fonts/URWGothic-Book.otf', 'font/otf'),
    assetDataUri('fonts/URWGothic-Demi.otf', 'font/otf'),
    assetDataUri('fonts/URWGothic-BookOblique.otf', 'font/otf'),
  ]);
  return `
@font-face { font-family: 'URW Gothic'; font-style: normal; font-weight: 400; src: url('${book}') format('opentype'); }
@font-face { font-family: 'URW Gothic'; font-style: normal; font-weight: 700; src: url('${demi}') format('opentype'); }
@font-face { font-family: 'URW Gothic'; font-style: italic; font-weight: 400; src: url('${oblique}') format('opentype'); }
`.trim();
}

export function invoiceDocumentCss(): string {
  return `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: ${COLOURS.page}; }
body { -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; }
img { display: block; }
@page { size: ${PAGE.width}pt ${PAGE.height}pt; margin: 0; }
.mtc-invoice-page { page-break-after: always; break-after: page; }
.mtc-invoice-page:last-child { page-break-after: auto; break-after: auto; }
`.trim();
}

export async function inlineModelAssets(model: InvoiceRenderModel): Promise<InvoiceRenderModel> {
  const [logo, watermark] = await Promise.all([
    assetDataUri(model.company.logoPath, 'image/png'),
    assetDataUri(model.company.watermarkPath, 'image/png'),
  ]);
  return { ...model, company: { ...model.company, logoPath: logo, watermarkPath: watermark } };
}

export async function renderInvoiceHtml(model: InvoiceRenderModel): Promise<string> {
  const inlined = await inlineModelAssets(model);
  const render = await getRenderer();
  const body = render(<InvoiceDocument model={inlined} />);
  const fonts = await fontFaceCss();

  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<title>${
    model.invoiceNumberLabel === null
      ? 'MTC Invoice (draft)'
      : `MTC Invoice ${model.invoiceNumberLabel.replace(/^#/, '')}`
  }</title>
<style>${fonts}</style>
<style>${invoiceDocumentCss()}</style>
</head>
<body>${body}</body>
</html>`;
}
