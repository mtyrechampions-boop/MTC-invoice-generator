'use client';

import * as React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  FilePlus2,
  History,
  FileClock,
  Settings,
  Users,
  LogOut,
  Menu,
  X,
  KeyRound,
  ChevronUp,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SessionUser } from '@/lib/auth';

const NAV = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, adminOnly: false },
  { href: '/dashboard/invoices/new', label: 'Create Invoice', icon: FilePlus2, adminOnly: false },
  { href: '/dashboard/history', label: 'Invoice History', icon: History, adminOnly: false },
  { href: '/dashboard/drafts', label: 'Draft Invoices', icon: FileClock, adminOnly: false },
  { href: '/dashboard/settings', label: 'Settings', icon: Settings, adminOnly: false },
  { href: '/dashboard/users', label: 'Users', icon: Users, adminOnly: true },
];

/** Initials for the avatar: at most two, from the first and last word. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0]![0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1]![0] ?? '') : '';
  return (first + last).toUpperCase();
}

/**
 * The frame every signed-in page renders inside.
 *
 * Responsive by layout rather than by duplication: one sidebar component is
 * rendered in a fixed column from `lg` up and inside a slide-over drawer below
 * it, so the navigation cannot drift apart between the two. The drawer traps
 * nothing and does not lock the page -- it closes on Escape, on an outside
 * click, and on navigation.
 *
 * Nothing here is an access control. Hiding the Users link from an employee is
 * tidiness; the page itself and its API refuse the request independently.
 */
export function AppShell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [accountOpen, setAccountOpen] = React.useState(false);
  const [signingOut, setSigningOut] = React.useState(false);

  React.useEffect(() => {
    setMobileOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  // Escape closes the drawer. Bound only while it is open.
  React.useEffect(() => {
    if (!mobileOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setMobileOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const items = NAV.filter((i) => !i.adminOnly || user.role === 'superadmin');

  /** The current page's name, for the mobile header. */
  const current =
    [...items]
      .sort((a, b) => b.href.length - a.href.length)
      .find((i) =>
        i.href === '/dashboard'
          ? pathname === '/dashboard'
          : pathname === i.href || pathname.startsWith(`${i.href}/`),
      )?.label ?? 'Invoices';

  async function signOut() {
    setSigningOut(true);
    await fetch('/api/auth/logout', { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  const sidebar = (
    <div className="relative flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      {/* Brand glow. Decorative, drawn rather than loaded, and inert. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-56 opacity-60"
        style={{
          background:
            'radial-gradient(120% 70% at 20% 0%, hsl(217 83% 53% / 0.35) 0%, transparent 70%)',
        }}
      />

      <div className="relative flex items-center gap-3 px-5 py-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/95 shadow-sm">
          <Image src="/assets/mtc-logo.png" alt="" width={28} height={28} />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-semibold text-white">Mobile Tyre Champions</p>
          <p className="truncate text-[11px] text-sidebar-muted">Invoice Generator</p>
        </div>
      </div>

      <nav
        className="scrollbar-slim relative flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 py-2"
        aria-label="Main"
      >
        {items.map((item) => {
          // '/dashboard' is the parent of every other item, so it only lights up
          // on an exact match -- otherwise every page would show it as current.
          const active =
            item.href === '/dashboard'
              ? pathname === '/dashboard'
              : pathname === item.href || pathname.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60',
                active
                  ? 'bg-sidebar-active text-white shadow-sm'
                  : 'text-sidebar-foreground/80 hover:bg-white/10 hover:text-white',
              )}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="relative border-t border-sidebar-border p-3">
        {accountOpen ? (
          <div className="mb-1 space-y-0.5">
            <Link
              href="/dashboard/settings/password"
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/80 hover:bg-white/10 hover:text-white"
            >
              <KeyRound className="h-[18px] w-[18px]" aria-hidden />
              Change password
            </Link>
            <button
              type="button"
              onClick={signOut}
              disabled={signingOut}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/80 hover:bg-white/10 hover:text-white disabled:opacity-60"
            >
              <LogOut className="h-[18px] w-[18px]" aria-hidden />
              {signingOut ? 'Signing out...' : 'Logout'}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => setAccountOpen((open) => !open)}
          aria-expanded={accountOpen}
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-white/10"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sidebar-active text-xs font-semibold text-white">
            {initials(user.name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-white">{user.name}</span>
            <span className="block truncate text-[11px] text-sidebar-muted">
              {user.role === 'superadmin' ? 'Superadmin' : 'Employee'}
            </span>
          </span>
          <ChevronUp
            className={cn(
              'h-4 w-4 shrink-0 text-sidebar-muted transition-transform',
              accountOpen ? '' : 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-background">
      {/* Fixed column from lg up. */}
      <aside className="hidden w-[260px] shrink-0 lg:block xl:w-[272px]">
        <div className="sticky top-0 h-screen">{sidebar}</div>
      </aside>

      {/* Slide-over below lg. Rendered only when open, so it cannot be reached
          by keyboard while hidden. */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div
            className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
            aria-hidden
          />
          <div className="absolute inset-y-0 left-0 flex w-[278px] max-w-[85vw] flex-col shadow-2xl">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
              className="absolute right-3 top-4 z-10 rounded-md p-1.5 text-white/70 hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-border bg-surface/95 px-3 py-2.5 backdrop-blur sm:px-4 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            className="rounded-md p-2 text-foreground/70 hover:bg-muted hover:text-foreground"
          >
            <Menu className="h-5 w-5" />
          </button>
          <Image src="/assets/mtc-logo.png" alt="" width={24} height={24} className="shrink-0" />
          <p className="min-w-0 truncate text-sm font-semibold">{current}</p>
          <span className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
            {initials(user.name)}
          </span>
        </header>

        <main className="min-w-0 flex-1 px-3 py-5 sm:px-5 sm:py-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
