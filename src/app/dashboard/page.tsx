import Link from 'next/link';
import { FilePlus2 } from 'lucide-react';
import { requireUser, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import {
  dashboardStats,
  listInvoices,
  recentActivity,
  DEFAULT_DASHBOARD_RANGE,
} from '@/features/invoice/queries';
import { peekNextInvoiceNumber, getCalculationConfig } from '@/features/invoice/service';
import { Alert } from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { DashboardLive, type DashboardData } from '@/components/dashboard/DashboardLive';

export const dynamic = 'force-dynamic';

/**
 * Time of day in the business's own time zone, not the server's. On a UK
 * business's dashboard "good morning" should follow London, whatever region the
 * application happens to be running in.
 */
function greeting(): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      hour: 'numeric',
      hour12: false,
      timeZone: 'Europe/London',
    }).format(new Date()),
  );
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export default async function DashboardPage() {
  const user = await withPageAuth(() => requireUser());
  const canViewActivity = userHas(user, 'invoice:view-audit');

  // Read straight from the database rather than calling our own API over HTTP:
  // fewer moving parts, and no risk of a self-request losing the session cookie.
  // The same figures are then kept up to date by /api/dashboard, which runs the
  // same queries behind the same permission check.
  const [stats, recent, nextNumber, calc, activity] = await Promise.all([
    dashboardStats(DEFAULT_DASHBOARD_RANGE),
    listInvoices(
      { status: 'all', payment: 'all', page: 1, pageSize: 8, mine: false },
      user.id,
      user,
    ),
    peekNextInvoiceNumber(),
    getCalculationConfig(),
    canViewActivity ? recentActivity(8) : Promise.resolve([]),
  ]);

  const initial: DashboardData = {
    stats,
    recent: recent.rows,
    activity,
    canViewActivity,
    nextInvoiceNumber: nextNumber,
  };

  return (
    <div className="mx-auto w-full max-w-[1600px]">
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            {greeting()}, {user.name.split(' ')[0]}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Dashboard overview · the next invoice number will be{' '}
            <span className="font-medium tnum">#{nextNumber}</span>.
          </p>
        </div>
        <Link
          href="/dashboard/invoices/new"
          className={buttonVariants({ className: 'w-full shrink-0 sm:w-auto' })}
        >
          <FilePlus2 className="h-4 w-4" />
          Create Invoice
        </Link>
      </div>

      {!calc.ruleConfirmed ? (
        <Alert tone="warning" title="Finalisation is paused" className="mb-5">
          The relationship between the <strong>VALUE</strong> and <strong>Gross</strong> columns has
          not been confirmed with the business yet, so invoices can be drafted but not issued.{' '}
          {user.role === 'superadmin' ? (
            <Link href="/dashboard/settings" className="font-medium underline">
              Review and confirm the calculation rule in Settings
            </Link>
          ) : (
            'An administrator needs to confirm the calculation rule in Settings.'
          )}
          .
        </Alert>
      ) : null}

      <DashboardLive initial={initial} />
    </div>
  );
}
