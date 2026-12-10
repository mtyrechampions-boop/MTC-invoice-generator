/**
 * WHERE THIS APPLICATION LIVES IN A URL
 * =====================================
 *
 * The application is served in two places at once:
 *
 *   - https://mobiletyrechampions.com/invoice   (the public address staff use)
 *   - https://mtc-invoice-generator-hqgz.vercel.app/invoice  (the deployment
 *     the public address proxies to, and the standalone fallback)
 *
 * Both are a Next.js `basePath`, configured in next.config.mjs from
 * NEXT_PUBLIC_BASE_PATH. With no such variable set -- local development, the
 * verification scripts, the test suite -- the value is empty and the
 * application sits at the root exactly as it always did.
 *
 * WHAT NEXT DOES FOR US, AND WHAT IT DOES NOT
 *
 * `basePath` is applied automatically to `next/link`, `useRouter().push`,
 * `next/image` sources, route matching and the middleware's own NextURL. It is
 * NOT applied to anything the application builds as a plain string and hands
 * to the browser:
 *
 *   - `fetch('/api/...')` -- the browser resolves that against the ORIGIN, so
 *     under /invoice it would leave the application entirely and land on the
 *     public marketing site's routes.
 *   - `<a href="/api/invoices/.../download">` -- same, which would silently
 *     break every PDF download and preview.
 *   - `window.location.href = '/login'`.
 *
 * So every one of those paths goes through `appPath` below. It is a plain
 * string concatenation on purpose: it has to work identically in the browser
 * bundle and on the server, and NEXT_PUBLIC_BASE_PATH is inlined at build time
 * in both.
 */

/**
 * The path prefix this deployment is mounted at: '/invoice' in production,
 * '' everywhere else. Never has a trailing slash.
 */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

/**
 * An in-application absolute path, prefixed for wherever this deployment is
 * mounted.
 *
 * Pass a path that starts with '/', as it would be written for a root-mounted
 * deployment: `appPath('/api/invoices/123/pdf')`. With no basePath configured
 * the argument is returned unchanged, so nothing about local development or the
 * test suite changes.
 */
export function appPath(path: string): string {
  if (!BASE_PATH) return path;
  /**
   * Only a root-relative path is ours to move.
   *
   * The invoice document is rendered twice from the same component: in the
   * browser, where its logo and watermark are root-relative paths that need the
   * prefix, and on the server for PDF generation, where render-html.tsx has
   * already replaced those same values with `data:image/png;base64,...` so the
   * PDF carries its own images. Prefixing a data URI would corrupt it, and the
   * fault would appear only on a generated PDF. The same guard covers an
   * absolute http(s) URL.
   */
  if (!path.startsWith('/')) return path;
  // Defensive: an already-prefixed path must not be prefixed twice.
  if (path === BASE_PATH || path.startsWith(`${BASE_PATH}/`)) return path;
  return `${BASE_PATH}${path}`;
}
