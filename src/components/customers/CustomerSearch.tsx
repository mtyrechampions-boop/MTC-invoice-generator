'use client';

import * as React from 'react';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Search, X, UserPlus } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { CustomerFormDialog } from './CustomerFormDialog';

/**
 * The directory's search box and its "new customer" action.
 *
 * Like the invoice filters, it drives the URL and the server reads it: the
 * matching happens in the database against the whole collection, a search is
 * bookmarkable and shareable, and the browser never holds more than the page it
 * is showing. Searching by fetching everything and filtering in the client works
 * until the day it quietly stops working, which is the day there are enough
 * customers for it to matter.
 */
export function CustomerSearch({ canCreate }: { canCreate: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const active = params.get('search') ?? '';
  const [term, setTerm] = React.useState(active);
  const [creating, setCreating] = React.useState(false);

  // Keep the box in step when the URL changes underneath it (back button).
  React.useEffect(() => setTerm(active), [active]);

  function apply(value: string) {
    const next = new URLSearchParams(params.toString());
    if (value.trim() === '') next.delete('search');
    else next.set('search', value.trim());
    next.delete('page');
    router.push(`${pathname}?${next.toString()}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3 sm:px-5 sm:py-4">
      <form
        className="flex min-w-0 flex-1 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          apply(term);
        }}
      >
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Search by name, phone number or registration"
            aria-label="Search customers"
            className="pl-8"
          />
          {active ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setTerm('');
                apply('');
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>

      {canCreate ? (
        <Button type="button" onClick={() => setCreating(true)}>
          <UserPlus className="mr-1.5 h-4 w-4" />
          Add customer
        </Button>
      ) : null}

      <CustomerFormDialog
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(id) => {
          setCreating(false);
          router.push(`/dashboard/customers/${id}`);
        }}
      />
    </div>
  );
}
