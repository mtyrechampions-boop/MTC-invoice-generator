/**
 * Content Security Policy.
 *
 * 'unsafe-inline' for styles is unavoidable here: the invoice document and its
 * preview position every element to a measured point on the page, which means
 * inline style attributes, and Next injects its own inline <style> blocks.
 *
 * Scripts are the part that matters, and they are restricted to this origin.
 * 'unsafe-inline' is needed there too because Next's App Router streams the
 * React payload through inline <script> tags; 'unsafe-eval' is included only
 * outside production, where the dev server's React refresh runtime needs it.
 *
 * img-src allows data: because the invoice logo and watermark are inlined as
 * data URIs for PDF rendering, and font-src likewise for the embedded typeface.
 */
function contentSecurityPolicy(isProduction) {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isProduction ? '' : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // The application makes no third-party requests at all.
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    // Only this origin may post to this origin's forms, and nothing may frame it.
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProduction ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Where the build output goes.
 *
 * THIS IS THE FIX FOR THE DASHBOARD LOSING ITS STYLING.
 *
 * `next dev` serves the application out of the build directory and holds that
 * directory's manifests in memory: the stylesheet URL it has already sent to the
 * browser, and the client-component manifest the server needs to render a page.
 * A `next build` deletes that directory and writes a fresh one with different
 * content hashes. The dev server does not notice, so from that moment it serves
 * markup that references a stylesheet which no longer exists -- and the browser
 * renders unstyled HTML. It persists until the dev server is restarted, which is
 * exactly why it looked intermittent and why a refresh did not cure it.
 *
 * This project makes that collision easy to hit: `npm run screenshots`,
 * `verify:responsive`, `verify:template` and `scripts/smoke.mjs` all run a
 * production build. Any one of them, run while a dev server was open, broke the
 * dev server's styling.
 *
 * So those scripts now set NEXT_DIST_DIR and build into their own directory. The
 * dev server keeps `.next` to itself and nothing else writes to it. Reproduced
 * and verified by `npm run verify:css`.
 */
const distDir = process.env.NEXT_DIST_DIR?.trim() || '.next';

/**
 * WHERE THIS DEPLOYMENT IS MOUNTED IN A URL
 * =========================================
 *
 * Staff reach this application at https://mobiletyrechampions.com/invoice.
 * That address belongs to the public marketing site's Vercel project, which
 * forwards /invoice/* here with a rewrite. For that to work this application
 * has to KNOW it lives under /invoice: a Next.js application mounted at a
 * subpath must emit its own asset URLs, route matches and redirects with the
 * prefix, or the browser asks the marketing site for /_next/static/... and
 * gets its chunks instead of ours.
 *
 * So the prefix is a real `basePath`, not a proxy that rewrites HTML on the
 * way out. It is driven by NEXT_PUBLIC_BASE_PATH so that:
 *
 *   - production (both Vercel projects) sets it to /invoice;
 *   - local development, the test suite and every verification script in
 *     scripts/ leave it unset and the application sits at the root exactly as
 *     it did before, so nothing about the existing workflow changes.
 *
 * NEXT_PUBLIC_ is deliberate: src/lib/base-path.ts needs the same value in the
 * browser bundle, because basePath is NOT applied to fetch() or to a plain
 * <a href>, and this application has both.
 */
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH?.trim() || '').replace(/\/+$/, '');


/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir,
  ...(basePath ? { basePath } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: [
    'mongoose',
    'playwright-core',
    'playwright',
    '@sparticuz/chromium',
    // The Cloudinary SDK is CommonJS and reaches for Node's own https stack.
    // Left to the bundler it works, but externalising it keeps the server
    // runtime it expects rather than a rewritten copy of it.
    'cloudinary',
  ],
  /**
   * The serverless Chromium pack is a set of brotli archives, not JavaScript,
   * so Next's tracer does not see them as imports. They have to be named
   * explicitly or the function deploys without a browser to launch -- which
   * fails only at run time, on the first invoice someone tries to issue.
   */
  outputFileTracingIncludes: {
    '/api/invoices/[id]/pdf': ['./node_modules/@sparticuz/chromium/bin/**'],
    '/api/invoices/[id]/finalise': ['./node_modules/@sparticuz/chromium/bin/**'],
  },
  /**
   * The addresses this application used to answer on.
   *
   * Before the move to /invoice the standalone deployment served /login,
   * /register and /dashboard at the root of
   * mtc-invoice-generator-hqgz.vercel.app, and those URLs are in people's
   * bookmarks and browser history. With a basePath they would 404, so each one
   * redirects to its new place.
   *
   * `basePath: false` is what makes this possible: without it Next would
   * prefix the source too, and the rule would only ever match the URL it is
   * trying to rescue someone from.
   */
  async redirects() {
    if (!basePath) return [];
    return [
      { source: '/', destination: basePath, permanent: false, basePath: false },
      { source: '/login', destination: `${basePath}/login`, permanent: false, basePath: false },
      { source: '/register', destination: `${basePath}/register`, permanent: false, basePath: false },
      {
        source: '/dashboard/:path*',
        destination: `${basePath}/dashboard/:path*`,
        permanent: false,
        basePath: false,
      },
    ];
  },
  /**
   * THE RESEND WEBHOOK MOVES WITH THE APPLICATION
   * =============================================
   *
   * Resend is configured, in its own dashboard, with the full URL of
   * /api/webhooks/resend. Under a basePath that endpoint becomes
   *
   *     https://mobiletyrechampions.com/invoice/api/webhooks/resend
   *
   * and the old root-level path stops answering. There is deliberately no
   * compatibility rule here for it: Next refuses a rewrite whose source is
   * outside the basePath and whose destination is inside it, and the only
   * remaining shape -- an absolute https destination pointing back at this same
   * deployment -- would send every delivery event through a second proxy hop.
   * A webhook's signature covers the exact bytes of its body, so adding a hop
   * that may alter headers or re-chunk the body to an endpoint whose whole
   * defence is that signature is a bad trade for a URL that can simply be
   * updated once.
   *
   * Updating it is a dashboard change, not a code change, and it is listed in
   * the deployment notes.
   */
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy(isProduction) },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          // The application needs none of these, so none are granted.
          {
            key: 'Permissions-Policy',
            value: [
              'accelerometer=()',
              'camera=()',
              'geolocation=()',
              'gyroscope=()',
              'magnetometer=()',
              'microphone=()',
              'payment=()',
              'usb=()',
            ].join(', '),
          },
          // HSTS only in production: sending it from a local HTTP dev server
          // would pin the browser to HTTPS on localhost for other projects too.
          ...(isProduction
            ? [
                {
                  key: 'Strict-Transport-Security',
                  value: 'max-age=31536000; includeSubDomains',
                },
              ]
            : []),
        ],
      },
      {
        // Invoice PDFs are private documents: never cached by a shared proxy,
        // and never kept on disk by the browser after the tab closes.
        source: '/api/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
    ];
  },
};
export default nextConfig;
