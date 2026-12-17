'use client';

import * as React from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Button, Input, Select, Label } from '@/components/ui';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * The filter bar drives the URL, and the server component reads the URL. That
 * keeps every result set bookmarkable and shareable, and means the filtering
 * itself happens in the database rather than in the browser.
 */
export function InvoiceFilters({ years }: { years: number[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [search, setSearch] = React.useState(params.get('search') ?? '');

  const apply = React.useCallback(
    (changes: Record<string, string>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(changes)) {
        if (value === '' || value === 'all') next.delete(key);
        else next.set(key, value);
      }
      // Any filter change invalidates the current page offset.
      next.delete('page');
      router.push(`${pathname}?${next.toString()}`);
    },
    [params, pathname, router],
  );

  const hasFilters = ['search', 'status', 'payment', 'source', 'from', 'to', 'month', 'year', 'mine'].some(
    (k) => params.get(k),
  );

  return (
    <form
      className="grid gap-3 border-b border-border px-5 py-4 md:grid-cols-2 lg:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        apply({ search });
      }}
    >
      <div className="lg:col-span-2">
        <Label htmlFor="search">Search</Label>
        <div className="flex gap-2">
          <Input
            id="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Invoice number, customer name or registration"
          />
          <Button type="submit" variant="outline" size="icon" aria-label="Search">
            <Search className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div>
        <Label htmlFor="status">Status</Label>
        <Select
          id="status"
          value={params.get('status') ?? 'all'}
          onChange={(e) => apply({ status: e.target.value })}
        >
          <option value="all">All statuses</option>
          <option value="finalised">Finalised</option>
          <option value="draft">Draft</option>
          <option value="void">Void</option>
        </Select>
      </div>

      <div>
        <Label htmlFor="payment">Payment</Label>
        <Select
          id="payment"
          value={params.get('payment') ?? 'all'}
          onChange={(e) => apply({ payment: e.target.value })}
        >
          <option value="all">Any payment state</option>
          <option value="paid">Paid in full</option>
          <option value="partially-paid">Partly paid</option>
          <option value="outstanding">Outstanding</option>
        </Select>
      </div>

      <div>
        <Label htmlFor="from">From date</Label>
        <Input
          id="from"
          type="date"
          value={params.get('from') ?? ''}
          onChange={(e) => apply({ from: e.target.value })}
        />
      </div>

      <div>
        <Label htmlFor="to">To date</Label>
        <Input
          id="to"
          type="date"
          value={params.get('to') ?? ''}
          onChange={(e) => apply({ to: e.target.value })}
        />
      </div>

      <div>
        <Label htmlFor="month">Month</Label>
        <Select
          id="month"
          value={params.get('month') ?? ''}
          onChange={(e) => apply({ month: e.target.value })}
        >
          <option value="">Any month</option>
          {MONTHS.map((m, i) => (
            <option key={m} value={String(i + 1)}>
              {m}
            </option>
          ))}
        </Select>
      </div>

      <div>
        <Label htmlFor="year">Year</Label>
        <Select
          id="year"
          value={params.get('year') ?? ''}
          onChange={(e) => apply({ year: e.target.value })}
        >
          <option value="">Any year</option>
          {years.map((y) => (
            <option key={y} value={String(y)}>
              {y}
            </option>
          ))}
        </Select>
      </div>

      <div>
        <Label htmlFor="source">Source</Label>
        <Select
          id="source"
          value={params.get('source') ?? 'all'}
          onChange={(e) => apply({ source: e.target.value })}
        >
          <option value="all">All invoices</option>
          <option value="generated">Generated only</option>
          <option value="historical">Historical only</option>
        </Select>
      </div>

      {hasFilters ? (
        <div className="flex items-end lg:col-span-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch('');
              router.push(pathname);
            }}
          >
            <X className="h-4 w-4" />
            Clear all filters
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function Pagination({
  page,
  pageCount,
  total,
  pageSize,
}: {
  page: number;
  pageCount: number;
  total: number;
  pageSize: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const go = (to: number) => {
    const next = new URLSearchParams(params.toString());
    next.set('page', String(to));
    router.push(`${pathname}?${next.toString()}`);
  };

  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
      <p className="text-xs text-muted-foreground">
        Showing <span className="tnum">{first}</span>–<span className="tnum">{last}</span> of{' '}
        <span className="tnum">{total}</span>
      </p>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => go(page - 1)}>
          Previous
        </Button>
        <span className="text-xs text-muted-foreground tnum">
          Page {page} of {pageCount}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= pageCount}
          onClick={() => go(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
