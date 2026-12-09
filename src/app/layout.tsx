import type { Metadata, Viewport } from 'next';
import './globals.css';
import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import { ThemeProvider } from '@/components/theme/ThemeProvider';

export const metadata: Metadata = {
  title: 'MTC Invoice Generator',
  description: 'Invoice generation for Mobile Tyre Champions.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  /**
   * Both, so the browser's own chrome -- the URL bar, the overscroll area,
   * form controls it draws itself -- follows the page instead of staying white
   * above a dark dashboard.
   */
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f5f7fa' },
    { media: '(prefers-color-scheme: dark)', color: '#0f141f' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    /**
     * `suppressHydrationWarning` is required and is narrow in effect: it
     * applies to this element's own attributes only. The boot script below
     * adds `class="dark"` and a `color-scheme` style to <html> before React
     * hydrates, so the server's markup and the live DOM differ here by design.
     * Without it React logs a mismatch on every page load in both themes.
     */
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        {/*
          Sets the theme class before the first paint, so the page never renders
          light and then correct. It must stay inline and synchronous, here in
          <head>, ahead of the stylesheet's first use -- see lib/theme.ts.
        */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
