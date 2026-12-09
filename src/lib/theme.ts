/**
 * THEME: WHERE THE CHOICE LIVES
 * =============================
 *
 * Three values, not two. "system" is a real choice -- it means "follow the
 * operating system, and keep following it if it changes" -- and collapsing it
 * into light or dark at the moment of the click loses that.
 *
 * The resolved value (what the page actually renders as) is always light or
 * dark, and is expressed as a class on <html>, which is what Tailwind's
 * `darkMode: ['class']` reads.
 *
 * This module is deliberately free of React and of browser globals at module
 * scope, so both the client provider and the server layout can import it.
 */

export const THEME_STORAGE_KEY = 'mtc-theme';

export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];
export type ResolvedTheme = 'light' | 'dark';

export const DEFAULT_THEME: Theme = 'system';

/** Narrow an untrusted string -- localStorage is user-writable -- to a theme. */
export function toTheme(value: unknown): Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
    ? (value as Theme)
    : DEFAULT_THEME;
}

/**
 * The script that runs before the first paint.
 *
 * THIS IS THE WHOLE NO-FLASH MECHANISM, and it has to be inline and
 * synchronous. Any other arrangement paints the default theme first and then
 * corrects it, which is the white flash this exists to prevent: a React effect
 * runs after paint, and a deferred or external script is too late by
 * definition.
 *
 * It is written as a string rather than as a function so it cannot acquire a
 * dependency, a transpiler helper, or a closure over something that will not
 * exist yet. It must not throw: a browser with storage access denied (Safari
 * private browsing, a locked-down corporate profile) throws on
 * `localStorage`, and an exception here would leave the page unstyled.
 *
 * Content-Security-Policy note: next.config.mjs allows `'unsafe-inline'` for
 * scripts already, because the App Router streams its payload through inline
 * script tags. This adds no new allowance.
 */
export const THEME_BOOT_SCRIPT = `
(function () {
  try {
    var stored = null;
    try { stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}); } catch (e) {}
    var theme = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
    var dark = theme === 'dark' ||
      (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
  } catch (e) {}
})();
`.trim();
