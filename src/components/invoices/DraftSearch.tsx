'use client';

import * as React from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Button, Input, Label } from '@/components/ui';

/**
 * Search the draft list.
 *
 * Deliberately just a search box, not the full history filter bar: a draft has
 * no invoice number, no issue date worth filtering on and only one status, so
 * the date, status and payment filters would all be either empty or meaningless
 * here. Offering controls that cannot change the result is worse than not
 * offering them.
 *
 * Like the history filters, it drives the URL and the server reads it, so a
 * search is bookmarkable and the matching happens in the database.
 */
export function DraftSearch() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [search, setSearch] = React.useState(params.get('search') ?? '');
  const active = params.get('search') ?? '';

  function apply(value: string) {
    const next = new URLSearchParams(params.toString());
    if (value.trim() === '') next.delete('search');
    else next.set('search', value.trim());
    next.delete('page');
    router.push(`${pathname}?${next.toString()}`);
  }

  return (
    <form
      className="border-b border-border px-3 py-3 sm:px-5 sm:py-4"
      onSubmit={(e) => {
        e.preventDefault();
        apply(search);
      }}
    >
      <Label htmlFor="draftSearch">Search drafts</Label>
      <div className="flex gap-2">
        <Input
          id="draftSearch"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Customer name or vehicle registration"
        />
        <Button type="submit" variant="outline" size="icon" aria-label="Search drafts">
          <Search className="h-4 w-4" />
        </Button>
        {active ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Clear search"
            onClick={() => {
              setSearch('');
              apply('');
            }}
          >
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    </form>
  );
}
