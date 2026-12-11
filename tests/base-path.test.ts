import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { appPath, BASE_PATH } from '@/lib/base-path';

/**
 * THE BASE PATH
 * =============
 *
 * In production this application is mounted at `/invoice`, through Next's
 * `basePath`. Next prefixes `next/link`, `useRouter().push`, `next/image`,
 * route matching and the middleware's NextURL -- and nothing else. Every URL
 * the application builds as a plain string and hands to the browser has to be
 * prefixed by `appPath`, or it resolves against the ORIGIN and leaves the
 * application entirely.
 *
 * WHY THIS IS A TEST AND NOT A CODE REVIEW
 *
 * A missing prefix type-checks, builds, passes every test and works perfectly
 * in development, because locally BASE_PATH is '' and `appPath` is the identity
 * function. It fails only on the deployed site. That is the worst possible
 * failure mode, and it is exactly what happened: `fetch('/api/invoices')` in the
 * invoice editor meant "Save as Draft" posted to the marketing site's origin,
 * got its 404 page back, and reported "Could not save the draft." to the user.
 *
 * So the check is static. It reads the source and fails if a browser-bound URL
 * is built without `appPath`. It cannot be satisfied by a passing request in
 * development, which is the whole point.
 */

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

const SOURCE_FILES = walk('src').filter((f) => f !== join('src', 'lib', 'base-path.ts'));

/** Whether the module runs in the browser, where a bare path is resolved against the origin. */
function isClientModule(file: string): boolean {
  return /^\s*['"]use client['"]/.test(readFileSync(file, 'utf8'));
}

/** Source with comments stripped, so prose about `fetch('/api/...')` is not a finding. */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** Every line of a file, numbered, with comments stripped. */
function lines(file: string): Array<{ n: number; text: string }> {
  return code(file)
    .split('\n')
    .map((text, i) => ({ n: i + 1, text }));
}

describe('appPath', () => {
  it('is the identity function when no basePath is configured', () => {
    // The test suite and local development run unmounted, so nothing about them
    // may change. If this ever fails, every URL in the application moved.
    expect(BASE_PATH).toBe('');
    expect(appPath('/api/invoices')).toBe('/api/invoices');
    expect(appPath('/dashboard')).toBe('/dashboard');
  });

  it('leaves alone what is not a root-relative path', () => {
    // A data URI is the one that matters: the invoice document is rendered for
    // the PDF with its images already inlined, and prefixing one would corrupt
    // it in a way that shows up only on a generated PDF.
    expect(appPath('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(appPath('https://example.test/x')).toBe('https://example.test/x');
    expect(appPath('relative/path')).toBe('relative/path');
  });
});

describe('every URL handed to the browser', () => {
  /**
   * `fetch` resolves a root-relative path against the origin, not the basePath.
   * Under /invoice, `fetch('/api/invoices')` leaves the application.
   *
   * The rule is deliberately about the LITERAL, not about the `fetch` call. The
   * bug this test exists for was written as
   *
   *   const url = invoiceId ? `/api/invoices/${invoiceId}` : '/api/invoices';
   *   const res = await fetch(url, { ... });
   *
   * so a check that only read the `fetch(...)` line saw a bare variable and
   * passed. In a client module an `/api/` path is always about to be given to
   * the browser, so requiring the prefix wherever the literal is written is both
   * simpler and the thing that actually holds.
   */
  it('is prefixed wherever a client module writes an /api/ path', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_FILES.filter(isClientModule)) {
      const all = lines(file);
      for (const { n, text } of all) {
        if (!/['"`]\/api\//.test(text)) continue;
        if (/appPath/.test(text)) continue;
        // A call broken across lines: `appPath(` sits on the line above.
        const previous = all[n - 2]?.text ?? '';
        if (/appPath\(\s*$/.test(previous)) continue;
        offenders.push(`${file}:${n} ${text.trim()}`);
      }
    }
    expect(offenders, `an unprefixed /api/ path:\n${offenders.join('\n')}`).toEqual([]);
  });

  /**
   * A plain <a href> is a real browser navigation, so it needs the prefix too.
   * `next/link` does not: Next prefixes it.
   */
  it('is prefixed on a plain anchor', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      const source = code(file);
      // Each <a ...> tag, including the multi-line form, up to the closing '>'.
      for (const tag of source.matchAll(/<a[\s\n][^>]*>/g)) {
        const href = tag[0].match(/href=\{?\s*[`'"]?\//);
        if (!href) continue;
        if (/href=\{\s*appPath\(/.test(tag[0])) continue;
        const n = source.slice(0, tag.index).split('\n').length;
        offenders.push(`${file}:${n} ${tag[0].replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
    expect(offenders, `<a> with an unprefixed href:\n${offenders.join('\n')}`).toEqual([]);
  });

  /**
   * Assigning window.location or rewriting history with an unprefixed path sends
   * the browser out of the application. The editor's replaceState after a first
   * save is the one that bit: the address bar lost /invoice, so a reload 404d.
   */
  it('is prefixed when it is assigned to the address bar', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      for (const { n, text } of lines(file)) {
        if (!/window\.location|replaceState|pushState/.test(text)) continue;
        if (!/['"`]\//.test(text)) continue;
        if (/appPath\(/.test(text)) continue;
        offenders.push(`${file}:${n} ${text.trim()}`);
      }
    }
    expect(offenders, `an unprefixed path given to the browser:\n${offenders.join('\n')}`).toEqual([]);
  });
});
