import { cva, type VariantProps } from 'class-variance-authority';

/**
 * STYLE VARIANTS -- DELIBERATELY NOT A CLIENT MODULE
 * ==================================================
 *
 * These are plain functions that turn props into a class string. They contain no
 * React, no state and no browser API, so they belong on both sides of the
 * server/client boundary.
 *
 * They used to live in components/ui/index.tsx, which carries `'use client'`.
 * Every export of a `'use client'` module -- including a pure helper -- is
 * replaced by a client *reference* when a Server Component imports it. Rendering
 * such a reference as a component is fine; calling it is not, and React throws:
 *
 *   Attempted to call buttonVariants() from the server but buttonVariants is on
 *   the client.
 *
 * A Server Component that styles a <Link> as a button has to call the function,
 * so the function cannot live behind that boundary. Keeping it in its own
 * dependency-free module fixes it for every caller at once.
 *
 * Note that re-exporting these from the client module would NOT be safe: the
 * re-export is itself a client reference. Server components must import from
 * this path.
 */

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-card',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
        outline: 'border border-input bg-surface hover:bg-muted text-foreground',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost: 'hover:bg-muted text-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-11 rounded-md px-6',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;

export const badgeVariants = cva(
  'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset',
  {
    variants: {
      tone: {
        neutral: 'bg-muted text-muted-foreground ring-border',
        success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
        warning: 'bg-amber-50 text-amber-800 ring-amber-200',
        danger: 'bg-red-50 text-red-800 ring-red-200',
        info: 'bg-blue-50 text-blue-800 ring-blue-200',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeVariantProps = VariantProps<typeof badgeVariants>;
