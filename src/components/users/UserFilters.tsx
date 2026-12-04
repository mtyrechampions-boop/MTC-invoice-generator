'use client';

import * as React from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { Button, Input, Select, Label } from '@/components/ui';

/**
 * The filter bar drives the URL, and the server component reads the URL. That
 * keeps a filtered list shareable and bookmarkable, and means the authoritative
 * filtering happens on the server where the permission check lives -- the client
 * never receives rows it was not allowed to see and then hides them.
 */
export function UserFilters({
  search,
  status,
  role,
}: {
  search: string;
  status: 'all' | 'active' | 'inactive';
  role: 'all' | 'superadmin' | 'employee';
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [term, setTerm] = React.useState(search);

  // Keep the box in step when the URL changes from elsewhere (Clear, back button).
  React.useEffect(() => setTerm(search), [search]);

  const apply = React.useCallback(
    (changes: Record<string, string>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(changes)) {
        if (value === '' || value === 'all') next.delete(key);
        else next.set(key, value);
      }
      // Any change to the filters invalidates the page number.
      next.delete('page');
      const query = next.toString();
      router.push(query ? `${pathname}?${query}` : pathname);
    },
    [params, pathname, router],
  );

  const active = Boolean(search) || status !== 'all' || role !== 'all';

  return (
    <form
      className="flex flex-wrap items-end gap-3 border-b border-border px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        apply({ search: term.trim() });
      }}
      role="search"
    >
      <div className="min-w-[200px] flex-1">
        <Label htmlFor="userSearch">Search</Label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            id="userSearch"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Name or e-mail address"
            className="pl-8"
          />
        </div>
      </div>

      <div className="w-[150px]">
        <Label htmlFor="userStatus">Status</Label>
        <Select
          id="userStatus"
          value={status}
          onChange={(e) => apply({ status: e.target.value })}
        >
          <option value="all">All accounts</option>
          <option value="active">Active only</option>
          <option value="inactive">Inactive only</option>
        </Select>
      </div>

      <div className="w-[170px]">
        <Label htmlFor="userRole">Role</Label>
        <Select id="userRole" value={role} onChange={(e) => apply({ role: e.target.value })}>
          <option value="all">All roles</option>
          <option value="superadmin">Administrators</option>
          <option value="employee">Employees</option>
        </Select>
      </div>

      <Button type="submit" variant="outline">
        Search
      </Button>

      {active ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setTerm('');
            router.push(pathname);
          }}
        >
          <X className="h-4 w-4" />
          Clear
        </Button>
      ) : null}
    </form>
  );
}
