'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * The four tints a KPI tile can carry. A fixed set, not an arbitrary colour:
 * four meanings, four tints, used consistently -- and all four are tokens, so
 * each is a soft wash in the light theme and a deep one in the dark theme
 * rather than a pastel block glowing on a near-black card.
 */
const TINTS = {
  brand: 'bg-primary/10 text-primary ring-primary/15',
  paid: 'bg-status-paid-soft text-status-paid-ink ring-status-paid/20',
  owing: 'bg-status-part-soft text-status-part-ink ring-status-part/20',
  neutral: 'bg-info-soft text-info-ink ring-info/20',
} as const;

export type StatTint = keyof typeof TINTS;

/**
 * One headline financial figure.
 *
 * The hierarchy is deliberate and is the same on all four tiles: a small
 * uppercase label, then the figure at the largest size on the page, then one
 * line of context in muted text. Reading across the row should be reading four
 * figures, not four designs -- so the tile fixes its own vertical rhythm and
 * stretches to the tallest in the row rather than sizing to its own content.
 *
 * `meter` draws a thin proportion bar at the foot of the tile. It is only ever
 * passed a share that the dashboard genuinely knows (received against invoiced,
 * for instance); nothing here derives a figure, and nothing here invents a
 * trend. A percentage change against a previous period would need a second
 * aggregation the API does not perform, and inventing one is the single most
 * common way a finance dashboard starts lying.
 */
export function FinancialStatCard({
  label,
  value,
  context,
  icon: Icon,
  tint = 'neutral',
  meter,
}: {
  label: string;
  value: string;
  context?: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tint?: StatTint;
  meter?: { share: number; tone: StatTint };
}) {
  return (
    <div
      className={cn(
        'group relative flex h-full flex-col rounded-lg border border-border bg-surface p-4 shadow-card transition-colors sm:p-5',
        'hover:border-border-strong',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          {label}
        </p>
        <span className={cn('shrink-0 rounded-lg p-2 ring-1 ring-inset', TINTS[tint])}>
          <Icon className="h-[18px] w-[18px]" aria-hidden />
        </span>
      </div>

      <p className="mt-3 break-words text-[26px] font-semibold leading-none tracking-tight tnum sm:text-[30px]">
        {value}
      </p>

      {context ? (
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{context}</p>
      ) : null}

      {meter ? (
        <div className="mt-auto pt-3.5">
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-chart-track"
            role="img"
            aria-label={`${Math.round(meter.share * 100)}%`}
          >
            <div
              className={cn(
                'h-full rounded-full',
                meter.tone === 'paid'
                  ? 'bg-status-paid'
                  : meter.tone === 'owing'
                    ? 'bg-status-part'
                    : meter.tone === 'brand'
                      ? 'bg-primary'
                      : 'bg-info',
              )}
              /* Clamped, because an overpaid period can exceed 100% and a bar
                 wider than its track is a rendering fault, not information. */
              style={{ width: `${Math.max(0, Math.min(1, meter.share)) * 100}%` }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The tile's shape while the figures are still arriving. */
export function FinancialStatCardSkeleton() {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="h-3 w-24 animate-pulse rounded bg-muted" />
        <div className="h-9 w-9 animate-pulse rounded-lg bg-muted" />
      </div>
      <div className="mt-3 h-7 w-32 animate-pulse rounded bg-muted" />
      <div className="mt-2.5 h-3 w-40 animate-pulse rounded bg-muted" />
    </div>
  );
}
