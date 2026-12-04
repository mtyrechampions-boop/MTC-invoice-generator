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

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['mongoose', 'playwright-core', 'playwright', '@sparticuz/chromium'],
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
