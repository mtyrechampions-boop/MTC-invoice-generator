'use client';

import * as React from 'react';
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  toTheme,
  type ResolvedTheme,
  type Theme,
} from '@/lib/theme';

interface ThemeContextValue {
  /** What the user chose: light, dark, or follow the system. */
  theme: Theme;
  /** What the page is actually rendering as. Never 'system'. */
  resolved: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  /** Light -> dark -> light. The toggle's action. */
  toggle: () => void;
  /** False until the provider has mounted and knows which theme is showing. */
  ready: boolean;
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function resolve(theme: Theme): ResolvedTheme {
  if (theme === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return theme;
}

/**
 * Holds the theme and keeps <html> in step with it.
 *
 * The class on <html> is already correct when this mounts -- the inline boot
 * script in the root layout set it before the first paint -- so this provider
 * never causes a flash. Its job afterwards is to (a) know which theme is
 * showing so the toggle can say so, (b) write the choice down, and (c) follow
 * the system if that is what was chosen.
 *
 * Initial state is read in a `useState` initialiser rather than an effect, so
 * the first client render already agrees with the DOM. The server cannot know
 * the answer, so `ready` stays false until mount and the toggle renders a
 * stable placeholder until then -- guessing would be a hydration mismatch.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = React.useState<Theme>(() => {
    if (typeof window === 'undefined') return DEFAULT_THEME;
    try {
      return toTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
    } catch {
      return DEFAULT_THEME;
    }
  });

  const [resolved, setResolved] = React.useState<ResolvedTheme>('light');
  const [ready, setReady] = React.useState(false);

  /** Put the decision on <html>, where Tailwind and `color-scheme` read it. */
  const apply = React.useCallback((next: ResolvedTheme, animate: boolean) => {
    const root = document.documentElement;
    if (animate) {
      root.classList.add('theme-switching');
      // Long enough for the 180ms colour transition in globals.css to finish,
      // then removed so nothing else on the page is ever animated by it.
      window.setTimeout(() => root.classList.remove('theme-switching'), 260);
    }
    root.classList.toggle('dark', next === 'dark');
    root.style.colorScheme = next;
    setResolved(next);
    setReady(true);
  }, []);

  const setTheme = React.useCallback(
    (next: Theme) => {
      setThemeState(next);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        /* Storage denied -- Safari private browsing, a locked-down profile.
           The choice then lasts for this page only, which is better than
           failing to switch at all. */
      }
      apply(resolve(next), true);
    },
    [apply],
  );

  const toggle = React.useCallback(() => {
    setTheme(resolved === 'dark' ? 'light' : 'dark');
  }, [resolved, setTheme]);

  /** Adopt whatever the boot script decided, without animating it. */
  React.useEffect(() => {
    apply(document.documentElement.classList.contains('dark') ? 'dark' : 'light', false);
  }, [apply]);

  /**
   * Follow the operating system while 'system' is chosen -- including a change
   * made after the page loaded, which is what macOS and Windows do at sunset.
   */
  React.useEffect(() => {
    if (theme !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply(media.matches ? 'dark' : 'light', true);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme, apply]);

  const value = React.useMemo(
    () => ({ theme, resolved, setTheme, toggle, ready }),
    [theme, resolved, setTheme, toggle, ready],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * Read the theme.
 *
 * Returns a working default outside the provider rather than throwing: a
 * component that only wants to label a button should not be able to take the
 * page down, and the class on <html> is the real source of truth either way.
 */
export function useTheme(): ThemeContextValue {
  const context = React.useContext(ThemeContext);
  if (context) return context;
  return {
    theme: DEFAULT_THEME,
    resolved: 'light',
    setTheme: () => undefined,
    toggle: () => undefined,
    ready: false,
  };
}
