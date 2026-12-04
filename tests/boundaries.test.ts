import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * SERVER / CLIENT BOUNDARY
 * ========================
 *
 * React replaces every export of a `'use client'` module with a client
 * *reference* when a Server Component imports it. A reference can be rendered as
 * a component; it cannot be called as a function. A Server Component that calls
 * one gets:
 *
 *   Error: Attempted to call buttonVariants() from the server but
 *   buttonVariants is on the client.
 *
 * That is a runtime error -- it type-checks, it builds, and it only appears when
 * the page is actually requested -- so it is worth a static check. This file
 * reads the source and fails if a Server Component imports a plain helper from a
 * client module.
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

function isClientModule(file: string): boolean {
  return /^\s*['"]use client['"]/.test(readFileSync(file, 'utf8'));
}

/** Named imports a file takes from '@/components/ui' (the client module). */
function uiImports(source: string): string[] {
  const match = source.match(/import\s*\{([^}]*)\}\s*from\s*['"]@\/components\/ui['"]/s);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim());
}

const SOURCE_FILES = walk('src');

describe('the UI primitives module', () => {
  it('carries the client marker', () => {
    expect(isClientModule('src/components/ui/index.tsx')).toBe(true);
  });

  it('does not export the style-variant helpers', () => {
    // They live in components/ui/variants.ts, which is not a client module, so a
    // Server Component can call them. Re-exporting them from here would make the
    // re-export a client reference again and bring the bug straight back.
    const source = readFileSync('src/components/ui/index.tsx', 'utf8');
    expect(source).not.toMatch(/export\s*\{[^}]*buttonVariants/);
    expect(source).not.toMatch(/export\s+const\s+buttonVariants/);
    expect(source).not.toMatch(/export\s*\{[^}]*badgeVariants/);
  });

  it('keeps the variant helpers free of the client marker and of React', () => {
    const file = 'src/components/ui/variants.ts';
    expect(isClientModule(file)).toBe(false);
    const source = readFileSync(file, 'utf8');
    expect(source).toContain('export const buttonVariants');
    expect(source).toContain('export const badgeVariants');
    expect(source).not.toContain("from 'react'");
  });
});

describe('server components never call a client helper', () => {
  it('imports only components and types from the client UI module', () => {
    // Anything a Server Component may take from '@/components/ui'. These are all
    // rendered, never called.
    const RENDERABLE = new Set([
      'Button', 'Input', 'PasswordInput', 'Textarea', 'Select', 'Label', 'FieldError',
      'Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent', 'CardFooter',
      'Badge', 'Table', 'THead', 'TBody', 'TR', 'TH', 'TD', 'Dialog', 'Alert',
      'EmptyState', 'Spinner', 'ButtonProps',
      // The loading states. Components, rendered by a route's loading.tsx, which
      // is a Server Component -- so they belong on this list for the same
      // reason as the rest, and not because the test was in the way.
      'Skeleton', 'TableSkeleton',
    ]);

    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      if (isClientModule(file)) continue;
      const source = readFileSync(file, 'utf8');
      for (const name of uiImports(source)) {
        if (!RENDERABLE.has(name)) offenders.push(`${file}: ${name}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('calls buttonVariants only through the server-safe module', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      const source = readFileSync(file, 'utf8');
      if (!/buttonVariants\s*\(/.test(source)) continue;
      // The definition itself, and the client module that uses it internally.
      if (file.endsWith(join('ui', 'variants.ts'))) continue;
      if (!source.includes("from '@/components/ui/variants'") && !source.includes("from './variants'")) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('client components never import a server-only module', () => {
  it("does not pull 'server-only' code into the browser bundle", () => {
    const SERVER_ONLY = [
      '@/lib/db',
      '@/lib/auth',
      '@/lib/permissions',
      '@/lib/audit',
      '@/lib/gridfs',
      '@/lib/registration',
      '@/features/invoice/queries',
      '@/features/invoice/service',
    ];

    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      if (!isClientModule(file)) continue;
      const source = readFileSync(file, 'utf8');
      for (const mod of SERVER_ONLY) {
        // A type-only import is erased at compile time and is safe.
        const valueImport = new RegExp(`import\\s+(?!type\\s)[^;]*from\\s*['"]${mod}['"]`);
        if (valueImport.test(source)) offenders.push(`${file}: ${mod}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

/**
 * INTERNAL LINK TARGETS
 * =====================
 *
 * Every signed-in page lives under /dashboard. A link that omits the prefix
 * type-checks, builds, and renders -- and then 404s when someone clicks it,
 * which is exactly how the draft-invoice edit link was broken. A static check
 * is the cheapest way to catch the next one.
 */
describe('internal links point at routes that exist', () => {
  /**
   * Segments that exist ONLY under /dashboard. A string literal starting with
   * one of these at the root is a route that does not exist.
   *
   * Matching every route-shaped literal rather than only the ones written
   * directly after `href=` is deliberate: the link that actually broke was
   * inside a ternary, so an href-anchored pattern walked straight past it.
   */
  const DASHBOARD_ONLY = ['invoices', 'history', 'drafts', 'users', 'settings'];

  /** Every quoted or backticked string in the file that starts with a slash. */
  function routeLiterals(source: string): string[] {
    const out: string[] = [];
    for (const match of source.matchAll(/['"`](\/[A-Za-z0-9_\-/[\]${}.]*)/g)) {
      out.push(match[1]);
    }
    return out;
  }

  it('never links to a dashboard page without the /dashboard prefix', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_FILES) {
      // The middleware and the API routes legitimately talk about bare paths.
      if (file.endsWith('middleware.ts')) continue;

      for (const target of routeLiterals(readFileSync(file, 'utf8'))) {
        const first = target.split('/')[1];
        if (DASHBOARD_ONLY.includes(first)) offenders.push(`${file}: ${target}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('would catch the bug it was written for', () => {
    // Guards the guard: a check that silently matches nothing is worse than no
    // check, because it reads as proof. This is the exact shape that shipped.
    const brokenSource = "href={row.status === 'draft' ? `/invoices/${row.id}/edit` : '/x'}";
    const found = routeLiterals(brokenSource).filter((t) =>
      DASHBOARD_ONLY.includes(t.split('/')[1]),
    );
    expect(found.length).toBeGreaterThan(0);
  });
});
