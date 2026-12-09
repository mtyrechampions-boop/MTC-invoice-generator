'use client';

/**
 * The dashboard's two charts, drawn as plain SVG.
 *
 * No charting library: the application needs exactly two shapes, and a library
 * would add a dependency, a bundle and a set of defaults to fight for less
 * control than a hundred lines of arithmetic gives. The geometry is pure --
 * values in, coordinates out -- so it renders identically on the server and the
 * client and is straightforward to reason about.
 *
 * Both charts take figures that have already been aggregated in MongoDB. They
 * invent nothing: an empty series draws an empty chart and says so, rather than
 * showing a plausible-looking shape.
 *
 * THEME. Every colour is a token, referenced as `hsl(var(--chart-*))` rather
 * than as a literal, so the same markup is correct in both themes and the
 * chart, its legend and the table beneath it cannot disagree. A chart that
 * hardcoded #1e3a8a would be a navy smudge on a near-black card.
 *
 * ACCESSIBILITY. The SVG carries a text summary, and every number it plots is
 * also present as real text -- in the legend, and in the table view -- so the
 * chart is decorative rather than load-bearing for a screen reader. The tooltip
 * is pointer sugar on top of that, never the only way to read a value.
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

/* The two series. Kept here so the chart, its legend and the table agree, and
   expressed as tokens so they follow the theme. */
export const SERIES_INVOICED = 'hsl(var(--chart-invoiced))';
export const SERIES_RECEIVED = 'hsl(var(--chart-received))';

/**
 * Grouped bars: invoiced against received, one pair per month.
 *
 * Laid out in a fixed coordinate space and scaled by the browser, so it stays
 * sharp at any width. Below about 640px the plot keeps its minimum width and
 * the wrapper scrolls, which keeps the bars readable instead of shrinking them
 * to slivers.
 *
 * SCALING IS HONEST, which matters more here than it looks. The axis starts at
 * zero and never at the series minimum, so a month twice another month's size
 * is twice as tall; the maximum is rounded up to a round number rather than
 * fitted to the peak, so the tallest bar does not always touch the ceiling; and
 * a month with no invoices keeps its slot and gets a 2px stub rather than being
 * dropped, which would compress the axis and change the shape of the series.
 */
export function MonthlyBarChart({ data }: { data: MonthlyBar[] }) {
  const W = 760;
  /**
   * Taller than wide-screen proportions would suggest, deliberately. In the
   * dashboard's two-thirds / one-third row this card is sized by the status
   * panel beside it, not by its own content, so a short plot leaves a band of
   * dead space under it. 760x320 fills that row at desktop widths and still
   * reads correctly on a phone, where the card is sized by the chart itself.
   */
  const H = 320;
  const PAD = { top: 16, right: 14, bottom: 36, left: 58 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const peak = Math.max(0, ...data.flatMap((d) => [d.invoicedPence, d.paidPence]));
  const max = niceMax(peak);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const y = (pence: number) => PAD.top + plotH - (pence / max) * plotH;

  const slot = data.length > 0 ? plotW / data.length : plotW;
  // Two bars per month with a sliver between them, inside a padded slot.
  const barW = Math.max(3, Math.min(20, (slot * 0.6) / 2));
  const gap = Math.max(1.5, barW * 0.2);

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

  /** Which month the pointer is over, as an index into `data`. */
  const [hover, setHover] = React.useState<number | null>(null);
  const hovered = hover === null ? null : data[hover] ?? null;

  return (
    <div className="relative">
      <div ref={scrollRef} className="-mx-1 overflow-x-auto px-1 pb-1">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full min-w-[520px]"
          role="img"
          aria-label={summary}
          onMouseLeave={() => setHover(null)}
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
                stroke="hsl(var(--chart-grid))"
                strokeWidth={1}
              />
              <text
                x={PAD.left - 10}
                y={y(t) + 4}
                textAnchor="end"
                fill="hsl(var(--chart-axis))"
                className="text-[11px] tabular-nums"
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
            const active = hover === i;
            return (
              <g key={d.month}>
                {/* A full-height, invisible hit area, so the tooltip is easy to
                    reach for a month whose bars are two pixels tall. */}
                <rect
                  x={PAD.left + slot * i}
                  y={PAD.top}
                  width={slot}
                  height={plotH}
                  fill={active ? 'hsl(var(--chart-track))' : 'transparent'}
                  onMouseEnter={() => setHover(i)}
                  style={{ cursor: 'default' }}
                />
                {/* A zero month still gets a 2px stub, so the reader can see it
                    was measured and came back empty. */}
                <rect
                  x={left}
                  y={d.invoicedPence > 0 ? y(d.invoicedPence) : y(0) - 2}
                  width={barW}
                  height={d.invoicedPence > 0 ? Math.max(2, y(0) - y(d.invoicedPence)) : 2}
                  rx={2.5}
                  fill={SERIES_INVOICED}
                  opacity={hover === null || active ? 1 : 0.45}
                  pointerEvents="none"
                />
                <rect
                  x={right}
                  y={d.paidPence > 0 ? y(d.paidPence) : y(0) - 2}
                  width={barW}
                  height={d.paidPence > 0 ? Math.max(2, y(0) - y(d.paidPence)) : 2}
                  rx={2.5}
                  fill={SERIES_RECEIVED}
                  opacity={hover === null || active ? 1 : 0.45}
                  pointerEvents="none"
                />
                {i % stride === 0 || active ? (
                  <text
                    x={centre}
                    y={H - PAD.bottom + 19}
                    textAnchor="middle"
                    fill="hsl(var(--chart-axis))"
                    className="text-[11px]"
                    pointerEvents="none"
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
            stroke="hsl(var(--border-strong))"
            strokeWidth={1}
          />
        </svg>
      </div>

      {/**
       * The tooltip, as an HTML panel rather than SVG text: it inherits the
       * theme's surface and border, wraps, and cannot be clipped by the
       * viewBox. Positioned above the plot rather than following the pointer,
       * so it never covers the bars it is describing and never needs to flip at
       * an edge. `aria-hidden` because every figure in it is already in the
       * table view -- see the note at the top of this file.
       */}
      {hovered ? (
        <div
          aria-hidden
          className="pointer-events-none absolute right-2 top-0 animate-fade-in rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs shadow-raised backdrop-blur"
        >
          <p className="font-semibold">{monthParts(hovered.month).long}</p>
          <dl className="mt-1 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5">
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: SERIES_INVOICED }}
              />
              Invoiced
            </dt>
            <dd className="text-right font-medium tnum">{formatGBP(hovered.invoicedPence)}</dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: SERIES_RECEIVED }}
              />
              Received
            </dt>
            <dd className="text-right font-medium tnum">{formatGBP(hovered.paidPence)}</dd>
            <dt className="text-muted-foreground">Issued</dt>
            <dd className="text-right font-medium tnum">
              {hovered.count} invoice{hovered.count === 1 ? '' : 's'}
            </dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}

export interface DonutSlice {
  label: string;
  count: number;
  /** A CSS colour, normally a themed token. */
  colour: string;
}

/**
 * Invoice status as a ring, with the total in the middle.
 *
 * Drawn with one circle per slice and a dash offset, which avoids arc-path
 * arithmetic and degrades gracefully: a single 100% slice is a plain ring
 * rather than a zero-length arc.
 *
 * The slices are separated by a small gap so two adjacent colours do not run
 * into each other -- a 2% slice beside a 98% one is otherwise invisible. The
 * gap is taken off the end of each arc, never off its start, so the arcs still
 * begin exactly where the preceding one ended and the proportions stay true.
 */
export function StatusDonut({
  slices,
  centreLabel,
  centreValue,
}: {
  slices: DonutSlice[];
  centreLabel: string;
  /** Overrides the headline number. Defaults to the sum of the slices. */
  centreValue?: string;
}) {
  const total = slices.reduce((sum, s) => sum + s.count, 0);
  const R = 56;
  const STROKE = 16;
  const C = 2 * Math.PI * R;
  const drawn = slices.filter((s) => s.count > 0);
  /* No gap when there is only one slice: a ring with a notch in it looks like
     a rendering fault rather than a boundary. */
  const GAP = drawn.length > 1 ? 3 : 0;

  let offset = 0;
  const arcs = drawn.map((s) => {
    const length = (s.count / total) * C;
    const arc = { ...s, length: Math.max(1, length - GAP), offset };
    offset += length;
    return arc;
  });

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[184px]">
      <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90" aria-hidden>
        <circle
          cx={70}
          cy={70}
          r={R}
          fill="none"
          stroke="hsl(var(--chart-track))"
          strokeWidth={STROKE}
        />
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
            strokeLinecap="round"
          />
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[26px] font-semibold leading-none tabular-nums text-foreground">
          {centreValue ?? total}
        </span>
        <span className="mt-1 text-[11px] text-muted-foreground">{centreLabel}</span>
      </div>
    </div>
  );
}
