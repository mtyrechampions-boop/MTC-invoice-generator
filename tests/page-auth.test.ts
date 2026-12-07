import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const redirectMock = vi.fn((url: string): never => {
  const err = new Error(`NEXT_REDIRECT:${url}`);
  (err as Error & { digest?: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));

import { withPageAuth } from '@/lib/page-auth';
import { AuthError } from '@/lib/permissions';

function walkPages(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkPages(full, out);
    else if (entry === 'page.tsx') out.push(full);
  }
  return out;
}

describe('withPageAuth', () => {
  beforeEach(() => {
    redirectMock.mockClear();
  });

  it('returns the user when the guard succeeds', async () => {
    const user = { id: 'u1', name: 'A', email: 'a@example.com', role: 'superadmin' as const };
    await expect(withPageAuth(async () => user)).resolves.toEqual(user);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('redirects to /login on AuthError 401', async () => {
    await expect(
      withPageAuth(async () => {
        throw new AuthError('You must sign in to continue.', 401);
      }),
    ).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(redirectMock).toHaveBeenCalledWith('/login');
  });

  it('rethrows AuthError 403 without redirecting to /login', async () => {
    await expect(
      withPageAuth(async () => {
        throw new AuthError('You do not have permission to perform this action.', 403);
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('rethrows genuine unexpected errors without hiding them', async () => {
    await expect(
      withPageAuth(async () => {
        throw new Error('Unexpected database failure');
      }),
    ).rejects.toThrow('Unexpected database failure');
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('wraps every dashboard page guard in withPageAuth', () => {
    const pages = walkPages('src/app/dashboard');
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) {
      const source = readFileSync(page, 'utf8');
      expect(source, page).toContain('withPageAuth(');
      expect(source, page).toMatch(/requireUser|requirePermission/);
    }
  });
});
