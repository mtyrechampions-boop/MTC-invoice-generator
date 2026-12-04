'use client';

/**
 * The dashboard's two charts, drawn as plain SVG.
 *
 * No charting library: the application needs exactly two shapes, and a library
 * would add a dependency, a bundle and a set of defaults to fight for less
 * control than fifty lines of arithmetic gives. Everything here is pure --
 * values in, geometry out -- so it renders identically on the server and the
 * client and is straightforward to reason about.
 *
 * Both charts take figures that have already been aggregated in MongoDB. They
 * invent nothing: an empty series draws an empty chart and says so, rather than
 * showing a plausible-looking shape.
 *
 * Accessibility: the SVG carries a text summary, and every number it plots is
 * also present as real text in the legend and in the table beneath it, so the
 * chart is decorative rather than load-bearing for a screen reader.
 */
import * as React from 'react';
import { formatGBP } from '@/lib/money';

/** Round an axis maximum up to a value a person would choose. */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    const candidate = step * magnitude;
    if (candidate >= value) return candidate;
  }
  return 10 * magnitude;
}

/** Axis labels: £0, £1.2k, £48k, £1.4m -- short enough not to crowd the plot. */
function compactGBP(pence: number): string {
  const pounds = pence / 100;
  if (pounds === 0) return '£0';
  const abs = Math.abs(pounds);
  if (abs >= 1_000_000) return `£${(pounds / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}m`;
  if (abs >= 1_000) return `£${(pounds / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return `£${Math.round(pounds)}`;
}

/** 'YYYY-MM' -> { short: 'Dec', long: 'December 2026' }, parsed as UTC. */
export function monthParts(month: string): { short: string; long: string; year: string } {
  const [year, m] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, (m || 1) - 1, 1));
  return {
    short: date.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }),
    long: date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    year: String(year),
  };
}

export interface MonthlyBar {
  month: string;
  invoicedPence: number;
  paidPence: number;
  count: number;
}

/* The two series. Kept here so the chart, its legend and the table agree. */
export const SERIES_INVOICED = '#1e3a8a';
export const SERIES_RECEIVED = '#60a5fa';

/**
 * Grouped bars: invoiced against received, one pair per month.
 *
 * Laid out in a fixed coordinate space and scaled by the browser, so it stays
 * sharp at any width. Below about 640px the plot keeps its minimum width and the
 * wrapper scrolls, which keeps the bars readable instead of shrinking them to
 * slivers.
 */
export function MonthlyBarChart({ data }: { data: MonthlyBar[] }) {
  const W = 760;
  const H = 260;
  const PAD = { top: 16, right: 12, bottom: 34, left: 54 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const peak = Math.max(0, ...data.flatMap((d) => [d.invoicedPence, d.paidPence]));
  const max = niceMax(peak);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const y = (pence: number) => PAD.top + plotH - (pence / max) * plotH;

  const slot = data.length > 0 ? plotW / data.length : plotW;
  // Two bars per month with a sliver between them, inside a padded slot.
  const barW = Math.max(3, Math.min(18, (slot * 0.62) / 2));
  const gap = Math.max(1.5, barW * 0.18);

  // On a long series, label every other month so the axis does not collide.
  const stride = data.length > 14 ? 3 : data.length > 8 ? 2 : 1;

  const summary =
    data.length === 0
      ? 'No invoices in this period.'
      : `Invoiced and received by month, ${monthParts(data[0]!.month).long} to ${monthParts(data[data.length - 1]!.month).long}. Highest month ${formatGBP(peak)}.`;

  /**
   * A time series is read from its newest end, but a scroll box opens at its
   * oldest. On a phone that put the current month out of sight, so the box is
   * scrolled to the right once it has a width -- and whenever the series
   * changes, since switching the period replaces it.
   */
  const scrollRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [data]);

  return (
    <div ref={scrollRef} className="-mx-1 overflow-x-auto px-1 pb-1">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full min-w-[520px]"
        role="img"
        aria-label={summary}
      >
        <title>Monthly invoicing</title>
        <desc>{summary}</desc>

        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(t)}
              y2={y(t)}
              stroke="currentColor"
              strokeWidth={1}
              className="text-slate-200"
            />
            <text
              x={PAD.left - 8}
              y={y(t) + 4}
              textAnchor="end"
              className="fill-slate-400 text-[11px] tabular-nums"
            >
              {compactGBP(t)}
            </text>
          </g>
        ))}

        {data.map((d, i) => {
          const centre = PAD.left + slot * i + slot / 2;
          const left = centre - barW - gap / 2;
          const right = centre + gap / 2;
          const label = monthParts(d.month);
          return (
            <g key={d.month}>
              {/* A zero month still gets a 2px stub, so the reader can see it
                  was measured and came back empty. */}
              <rect
                x={left}
                y={d.invoicedPence > 0 ? y(d.invoicedPence) : y(0) - 2}
                width={barW}
                height={d.invoicedPence > 0 ? Math.max(2, y(0) - y(d.invoicedPence)) : 2}
                rx={2}
                fill={SERIES_INVOICED}
              />
              <rect
                x={right}
                y={d.paidPence > 0 ? y(d.paidPence) : y(0) - 2}
                width={barW}
                height={d.paidPence > 0 ? Math.max(2, y(0) - y(d.paidPence)) : 2}
                rx={2}
                fill={SERIES_RECEIVED}
              />
              {i % stride === 0 ? (
                <text
                  x={centre}
                  y={H - PAD.bottom + 18}
                  textAnchor="middle"
                  className="fill-slate-500 text-[11px]"
                >
                  {label.short}
                </text>
              ) : null}
            </g>
          );
        })}

        <line
          x1={PAD.left}
          x2={W - PAD.right}
          y1={y(0)}
          y2={y(0)}
          stroke="currentColor"
          strokeWidth={1}
          className="text-slate-300"
        />
      </svg>
    </div>
  );
}

export interface DonutSlice {
  label: string;
  count: number;
  colour: string;
}

/**
 * Invoice status as a ring, with the total in the middle.
 *
 * Drawn with one circle per slice and a dash offset, which avoids arc-path
 * arithmetic and degrades gracefully: a single 100% slice is a plain ring rather
 * than a zero-length arc.
 */
export function StatusDonut({ slices, centreLabel }: { slices: DonutSlice[]; centreLabel: string }) {
  const total = slices.reduce((sum, s) => sum + s.count, 0);
  const R = 56;
  const STROKE = 18;
  const C = 2 * Math.PI * R;

  let offset = 0;
  const arcs = slices
    .filter((s) => s.count > 0)
    .map((s) => {
      const length = (s.count / total) * C;
      const arc = { ...s, length, offset };
      offset += length;
      return arc;
    });

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[180px]">
      <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
        <circle cx={70} cy={70} r={R} fill="none" stroke="#eef2f7" strokeWidth={STROKE} />
        {arcs.map((a) => (
          <circle
            key={a.label}
            cx={70}
            cy={70}
            r={R}
            fill="none"
            stroke={a.colour}
            strokeWidth={STROKE}
            strokeDasharray={`${a.length} ${C - a.length}`}
            strokeDashoffset={-a.offset}
            strokeLinecap="butt"
          />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold tabular-nums text-slate-900">{total}</span>
        <span className="text-[11px] text-slate-500">{centreLabel}</span>
      </div>
    </div>
  );
}
