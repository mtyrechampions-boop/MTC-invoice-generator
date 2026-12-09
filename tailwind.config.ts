import type { Config } from 'tailwindcss';

/**
 * Every colour here is a token from globals.css, never a literal. That is what
 * makes one component correct in both themes: the class names do not change
 * when the theme does, only the values behind them.
 *
 * `darkMode: ['class']` -- the theme is a class on <html>, set before first
 * paint by the inline script in app/layout.tsx. It is not a media query,
 * because the user's choice has to be able to override the system's.
 */
export default {
  darkMode: ['class'],
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    container: { center: true, padding: '1.5rem', screens: { '2xl': '1360px' } },
    extend: {
      colors: {
        border: 'hsl(var(--border))',
        'border-strong': 'hsl(var(--border-strong))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        surface: { DEFAULT: 'hsl(var(--surface))', 2: 'hsl(var(--surface-2))' },
        hover: 'hsl(var(--hover))',
        primary: { DEFAULT: 'hsl(var(--primary))', foreground: 'hsl(var(--primary-foreground))' },
        'accent-blue': 'hsl(var(--accent-blue))',
        secondary: { DEFAULT: 'hsl(var(--secondary))', foreground: 'hsl(var(--secondary-foreground))' },
        muted: { DEFAULT: 'hsl(var(--muted))', foreground: 'hsl(var(--muted-foreground))' },
        accent: { DEFAULT: 'hsl(var(--accent))', foreground: 'hsl(var(--accent-foreground))' },
        destructive: { DEFAULT: 'hsl(var(--destructive))', foreground: 'hsl(var(--destructive-foreground))' },
        success: { DEFAULT: 'hsl(var(--success))', foreground: 'hsl(var(--success-foreground))' },
        warning: { DEFAULT: 'hsl(var(--warning))', foreground: 'hsl(var(--warning-foreground))' },
        info: {
          DEFAULT: 'hsl(var(--info))',
          ink: 'hsl(var(--info-ink))',
          soft: 'hsl(var(--info-soft))',
        },
        /**
         * Payment state, three values each -- the mark, the ink and the fill.
         * Use `status-part` to DRAW the state (an arc, a bar, a dot) and
         * `status-part-ink` to WRITE it. See the note in globals.css: one
         * value cannot do both and clear AA.
         */
        status: {
          paid: 'hsl(var(--status-paid))',
          'paid-ink': 'hsl(var(--status-paid-ink))',
          'paid-soft': 'hsl(var(--status-paid-soft))',
          part: 'hsl(var(--status-part))',
          'part-ink': 'hsl(var(--status-part-ink))',
          'part-soft': 'hsl(var(--status-part-soft))',
          unpaid: 'hsl(var(--status-unpaid))',
          'unpaid-ink': 'hsl(var(--status-unpaid-ink))',
          'unpaid-soft': 'hsl(var(--status-unpaid-soft))',
        },
        chart: {
          invoiced: 'hsl(var(--chart-invoiced))',
          received: 'hsl(var(--chart-received))',
          grid: 'hsl(var(--chart-grid))',
          axis: 'hsl(var(--chart-axis))',
          track: 'hsl(var(--chart-track))',
        },
        sidebar: {
          DEFAULT: 'hsl(var(--sidebar))',
          foreground: 'hsl(var(--sidebar-foreground))',
          muted: 'hsl(var(--sidebar-muted))',
          active: 'hsl(var(--sidebar-active))',
          border: 'hsl(var(--sidebar-border))',
          hover: 'hsl(var(--sidebar-hover))',
        },
        overlay: 'hsl(var(--shadow-overlay))',
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
        xl: 'calc(var(--radius) + 4px)',
      },
      fontFamily: {
        sans: ['var(--font-ui)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      /* Themed, so a shadow over a dark surface is a shadow and not grime. */
      boxShadow: {
        card: 'var(--shadow-card)',
        raised: 'var(--shadow-raised)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'slide-in-left': {
          from: { transform: 'translateX(-100%)' },
          to: { transform: 'translateX(0)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 140ms ease-out',
        'slide-in-left': 'slide-in-left 200ms cubic-bezier(0.32, 0.72, 0, 1)',
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
} satisfies Config;
