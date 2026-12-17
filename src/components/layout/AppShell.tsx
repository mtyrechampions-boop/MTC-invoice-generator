'use client';

import * as React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  FilePlus2,
  History,
  Archive,
  FileClock,
  Settings,
  Users,
  Users2,
  Mail,
  LogOut,
  Menu,
  X,
  KeyRound,
  ChevronUp,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import type { SessionUser } from '@/lib/auth';
import { appPath } from '@/lib/base-path';

const NAV = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, adminOnly: false },
  { href: '/dashboard/invoices/new', label: 'Create Invoice', icon: FilePlus2, adminOnly: false },
  { href: '/dashboard/history', label: 'Invoice History', icon: History, adminOnly: false },
  {
    href: '/dashboard/historical-invoices',
    label: 'Historical Invoices',
    icon: Archive,
    adminOnly: false,
  },
  { href: '/dashboard/customers', label: 'Customers', icon: Users2, adminOnly: false },
  { href: '/dashboard/drafts', label: 'Draft Invoices', icon: FileClock, adminOnly: false },
  /**
   * Beside the invoice items, because that is what it is about: every row in
   * it is an invoice that was sent to somebody. Open to both roles, like
   * downloading an invoice, since the permission it needs is the one that
   * governs sending -- see invoice:email.
   */
  { href: '/dashboard/email-center', label: 'Email Center', icon: Mail, adminOnly: false },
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
 * The sidebar keeps its deep navy in BOTH themes. It is the brand surface, and
 * a sidebar that goes pale in light mode and dark in dark mode stops being the
 * brand and becomes just another panel; the dark theme deepens it instead, so
 * it still reads as the darkest thing on the screen.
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

  const isActive = React.useCallback(
    (href: string) =>
      // '/dashboard' is the parent of every other item, so it only lights up on
      // an exact match -- otherwise every page would show it as current.
      href === '/dashboard'
        ? pathname === '/dashboard'
        : pathname === href || pathname.startsWith(`${href}/`),
    [pathname],
  );

  /** The current page's name, for the mobile header. */
  const current =
    [...items].sort((a, b) => b.href.length - a.href.length).find((i) => isActive(i.href))?.label ??
    'Invoices';

  async function signOut() {
    setSigningOut(true);
    await fetch(appPath('/api/auth/logout'), { method: 'POST' });
    router.replace('/login');
    router.refresh();
  }

  const sidebar = (
    <div className="relative flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      {/* Brand glow. Decorative, drawn rather than loaded, and inert. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-64 opacity-70"
        style={{
          background:
            'radial-gradient(130% 70% at 18% 0%, hsl(var(--sidebar-active) / 0.28) 0%, transparent 72%)',
        }}
      />

      <div className="relative flex items-center gap-3 px-5 pb-5 pt-5">
        {/*
          The brand mark is served as a plain static file, not through the Next
          image optimiser.

          It is a fixed 128px asset shown at 24-28px, so the optimiser saves a
          few kilobytes at the cost of a dynamic round trip to
          /_next/image?url=... on every cold load. That request is one more
          thing that can fail, and when it does the mark simply vanishes: the
          image is decorative (alt=""), because the company name sits next to
          it, so a failed load leaves a blank white tile with nothing to
          explain it. A static path has no such failure mode, and the browser
          caches it like any other asset.
        */}
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-white/20">
          <Image src={appPath('/assets/mtc-logo-128.png')} alt="" width={28} height={28} unoptimized />
        </span>
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-semibold tracking-tight text-white">
            Mobile Tyre Champions
          </p>
          <p className="truncate text-[11px] text-sidebar-muted">Invoice Generator</p>
        </div>
      </div>

      <nav
        className="scrollbar-slim relative flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-2"
        aria-label="Main"
      >
        <p className="px-3 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-sidebar-muted">
          Workspace
        </p>
        {items.map((item) => {
          const active = isActive(item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                active
                  ? 'bg-sidebar-active text-white shadow-sm'
                  : 'text-sidebar-foreground/75 hover:bg-sidebar-hover hover:text-white',
              )}
            >
              {/* The active marker: a short bar off the left edge. Readable
                  without relying on the fill colour alone. */}
              <span
                aria-hidden
                className={cn(
                  'absolute -left-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-white transition-opacity',
                  active ? 'opacity-90' : 'opacity-0',
                )}
              />
              <Icon
                className={cn(
                  'h-[18px] w-[18px] shrink-0 transition-colors',
                  active ? 'text-white' : 'text-sidebar-muted group-hover:text-white',
                )}
                aria-hidden
              />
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
              className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-hover hover:text-white"
            >
              <KeyRound className="h-[18px] w-[18px]" aria-hidden />
              Change password
            </Link>
            <button
              type="button"
              onClick={signOut}
              disabled={signingOut}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-hover hover:text-white disabled:opacity-60"
            >
              <LogOut className="h-[18px] w-[18px]" aria-hidden />
              {signingOut ? 'Signing out...' : 'Logout'}
            </button>
          </div>
        ) : null}

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAccountOpen((open) => !open)}
            aria-expanded={accountOpen}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-sidebar-hover"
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
          {/* Reachable from every page, since the sidebar is on every page. */}
          <ThemeToggle tone="sidebar" />
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-background">
      {/**
       * Fixed column from lg up.
       *
       * The column itself carries `bg-sidebar`, not just the sticky panel
       * inside it. The panel is one viewport tall; on a page that scrolls
       * further than that, a column with no background of its own shows the
       * page behind it and the navy stops part way down.
       */}
      <aside className="hidden w-[260px] shrink-0 bg-sidebar lg:block xl:w-[272px]">
        <div className="sticky top-0 h-screen">{sidebar}</div>
      </aside>

      {/* Slide-over below lg. Rendered only when open, so it cannot be reached
          by keyboard while hidden. */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
        >
          <div
            className="absolute inset-0 animate-fade-in bg-overlay/60 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
            aria-hidden
          />
          <div className="absolute inset-y-0 left-0 flex w-[278px] max-w-[85vw] animate-slide-in-left flex-col shadow-raised">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
              className="absolute right-3 top-4 z-10 rounded-md p-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebar}
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center gap-2 border-b border-border bg-surface/90 px-3 py-2.5 backdrop-blur sm:px-4 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            className="-ml-1 rounded-md p-2 text-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
          >
            <Menu className="h-5 w-5" />
          </button>
          <Image
            src={appPath('/assets/mtc-logo-128.png')}
            alt=""
            width={24}
            height={24}
            className="shrink-0"
            unoptimized
          />
          <p className="min-w-0 truncate text-sm font-semibold">{current}</p>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <ThemeToggle />
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
              {initials(user.name)}
            </span>
          </div>
        </header>

        <main className="min-w-0 flex-1 px-3 py-5 sm:px-5 sm:py-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
