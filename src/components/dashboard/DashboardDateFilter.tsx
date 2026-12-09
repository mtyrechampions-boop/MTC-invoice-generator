'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import type { DashboardRangeKey } from '@/features/invoice/queries';

/**
 * The periods offered.
 *
 * The labels and keys mirror DASHBOARD_RANGES on the server. The server
 * narrows whatever arrives to a known key before it reaches an aggregation, so
 * this list is a convenience and not a trust boundary -- and the date
 * arithmetic itself stays entirely on the server, where "last 3 months" means
 * whole UTC months counted back from the first of this one.
 */
export const RANGES: { key: DashboardRangeKey; label: string; short: string }[] = [
  { key: '3m', label: 'Last 3 months', short: '3M' },
  { key: '6m', label: 'Last 6 months', short: '6M' },
  { key: '12m', label: 'Last 12 months', short: '12M' },
  { key: 'all', label: 'All time', short: 'All' },
];

/**
 * A segmented control over the four periods.
 *
 * Built as a radio group rather than a row of buttons, which is what it
 * actually is: exactly one is chosen, so arrow keys move between the options
 * and only the selected one is a tab stop. That is the native behaviour of
 * `role="radio"` with a managed tabindex, and it is what a keyboard user will
 * try first.
 *
 * `aria-pressed` is kept alongside `aria-checked` because the existing
 * responsive check asserts on it, and because some screen reader and browser
 * pairings announce the pressed state more reliably inside a toolbar.
 */
export function DashboardDateFilter({
  value,
  onChange,
  disabled = false,
  className,
}: {
  value: DashboardRangeKey;
  onChange: (key: DashboardRangeKey) => void;
  disabled?: boolean;
  className?: string;
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: React.KeyboardEvent, index: number) {
    const delta =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (delta === 0) return;
    event.preventDefault();
    const next = (index + delta + RANGES.length) % RANGES.length;
    refs.current[next]?.focus();
    onChange(RANGES[next]!.key);
  }

  return (
    <div
      role="radiogroup"
      aria-label="Period"
      className={cn(
        'inline-flex w-full rounded-lg border border-border bg-surface p-1 shadow-card sm:w-auto',
        className,
      )}
    >
      {RANGES.map((option, index) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            aria-pressed={active}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              'flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors sm:flex-none sm:px-3',
              'disabled:cursor-not-allowed disabled:opacity-60',
              active
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-hover hover:text-foreground',
            )}
          >
            {/* The same control at both sizes: a short label on a phone, the
                full one from `sm` up. Not two controls. */}
            <span className="sm:hidden">{option.short}</span>
            <span className="hidden sm:inline">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
