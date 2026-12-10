'use client';

import * as React from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Button, Input, Select, Label } from '@/components/ui';
import {
  EMAIL_DELIVERY_STATUSES,
  EMAIL_STATUS_LABELS,
  EMAIL_DELIVERY_KINDS,
  EMAIL_KIND_LABELS,
} from '@/lib/email/status';

/**
 * The Email Center's filter bar.
 *
 * Exactly the device the invoice history uses: the bar writes the URL, the
 * server component reads the URL, and the database does the filtering. Nothing
 * is filtered in the browser, so a result set is bookmarkable, shareable, and
 * no larger than the page being shown -- which matters here because every row
 * carries a customer's e-mail address.
 *
 * The status and type options are generated from the vocabulary in
 * src/lib/email/status.ts, so a status or kind added there cannot become one
 * you are unable to filter by -- which is how admin tests would otherwise have
 * ended up invisible in a page that lists them.
 */
export function EmailFilters() {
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

  const hasFilters = ['search', 'status', 'kind', 'from', 'to'].some((k) => params.get(k));

  return (
    <form
      className="grid grid-cols-12 gap-x-3 gap-y-3 border-b border-border bg-surface-2/50 px-4 py-3 sm:px-5"
      onSubmit={(e) => {
        e.preventDefault();
        apply({ search });
      }}
    >
      <div className="col-span-12 lg:col-span-4">
        <Label htmlFor="email-search">Search</Label>
        <div className="flex gap-2">
          <Input
            id="email-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Invoice number, customer name or email address"
          />
          <Button type="submit" variant="outline" size="icon" aria-label="Search">
            <Search className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="col-span-6 lg:col-span-2">
        <Label htmlFor="email-status">Delivery status</Label>
        <Select
          id="email-status"
          value={params.get('status') ?? 'all'}
          onChange={(e) => apply({ status: e.target.value })}
        >
          <option value="all">All statuses</option>
          {EMAIL_DELIVERY_STATUSES.map((s) => (
            <option key={s} value={s}>
              {EMAIL_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </div>

      <div className="col-span-6 lg:col-span-2">
        <Label htmlFor="email-kind">Type</Label>
        <Select
          id="email-kind"
          value={params.get('kind') ?? 'all'}
          onChange={(e) => apply({ kind: e.target.value })}
        >
          <option value="all">Every type</option>
          {EMAIL_DELIVERY_KINDS.map((k) => (
            <option key={k} value={k}>
              {EMAIL_KIND_LABELS[k]}
            </option>
          ))}
        </Select>
      </div>

      <div className="col-span-6 lg:col-span-2">
        <Label htmlFor="email-from">Sent from</Label>
        <Input
          id="email-from"
          type="date"
          value={params.get('from') ?? ''}
          onChange={(e) => apply({ from: e.target.value })}
        />
      </div>

      <div className="col-span-6 lg:col-span-2">
        <Label htmlFor="email-to">Sent to</Label>
        <Input
          id="email-to"
          type="date"
          value={params.get('to') ?? ''}
          onChange={(e) => apply({ to: e.target.value })}
        />
      </div>

      {hasFilters ? (
        <div className="col-span-12 -mt-1">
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
