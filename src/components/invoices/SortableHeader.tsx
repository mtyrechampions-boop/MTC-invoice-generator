'use client';

import * as React from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { TH } from '@/components/ui';

export type SortKey =
  | 'date' | 'number' | 'customer' | 'total' | 'balance' | 'status' | 'created' | 'updated';

/**
 * A column heading that sorts the list.
 *
 * The sort lives in the URL, not in component state, which is what makes a
 * sorted view something you can bookmark, reload or send to a colleague and get
 * the same rows back. It also means the server does the sorting, over the whole
 * result set rather than the current page — sorting 25 visible rows while 400
 * sit unsorted behind them would be worse than not offering it.
 *
 * Clicking the active column flips the direction; clicking a new one starts at
 * the sensible end for that kind of value (largest first for money, newest first
 * for dates, A–Z for names). Changing the sort returns to page 1, because page 7
 * of a different order is a different set of rows.
 */
export function SortableHeader({
  column,
  children,
  className,
  defaultDir = 'desc',
}: {
  column: SortKey;
  children: React.ReactNode;
  className?: string;
  defaultDir?: 'asc' | 'desc';
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const activeSort = params.get('sort') ?? 'date';
  const activeDir = params.get('dir') === 'asc' ? 'asc' : 'desc';
  const isActive = activeSort === column;

  function apply() {
    const next = new URLSearchParams(params.toString());
    next.set('sort', column);
    next.set('dir', isActive ? (activeDir === 'asc' ? 'desc' : 'asc') : defaultDir);
    next.delete('page');
    router.push(`${pathname}?${next.toString()}`);
  }

  return (
    <TH className={className}>
      <button
        type="button"
        onClick={apply}
        className="group inline-flex min-h-6 items-center gap-1 rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        // Announced to a screen reader the way a sortable column should be.
        aria-sort={isActive ? (activeDir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        {children}
        {isActive ? (
          activeDir === 'asc' ? (
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
          ) : (
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          )
        ) : (
          <ChevronsUpDown
            className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-50"
            aria-hidden
          />
        )}
      </button>
    </TH>
  );
}
