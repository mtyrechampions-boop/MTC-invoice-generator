import Link from 'next/link';
import { requireUser, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import {
  dashboardStats,
  listInvoices,
  recentActivity,
  DEFAULT_DASHBOARD_RANGE,
} from '@/features/invoice/queries';
import { peekNextInvoiceNumber, getCalculationConfig } from '@/features/invoice/service';
import {
  BUSINESS_TIME_ZONE,
  provisionalInvoiceNumber,
} from '@/features/invoice/invoice-number';
import { Alert } from '@/components/ui';
import { DashboardLive, type DashboardData } from '@/components/dashboard/DashboardLive';
import { EmailActivityCard } from '@/components/dashboard/EmailActivityCard';
import { emailStats, recentEmailActivity } from '@/features/email/queries';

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
      timeZone: BUSINESS_TIME_ZONE,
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
  const [stats, recent, nextNumber, calc, activity, mail, mailActivity] = await Promise.all([
    dashboardStats(DEFAULT_DASHBOARD_RANGE),
    listInvoices(
      { status: 'all', payment: 'all', page: 1, pageSize: 8, mine: false },
      user.id,
      user,
    ),
    peekNextInvoiceNumber(),
    getCalculationConfig(),
    canViewActivity ? recentActivity(8) : Promise.resolve([]),
    /**
     * Two small reads, alongside the ones already here rather than after
     * them, so the e-mail panel costs the page no extra wall-clock time. One
     * is a grouped count, the other is six documents off an indexed sort.
     */
    emailStats(),
    recentEmailActivity(6),
  ]);

  const initial: DashboardData = {
    stats,
    recent: recent.rows,
    activity,
    canViewActivity,
    nextInvoiceNumber: nextNumber,
    nextInvoiceNumberLabel: provisionalInvoiceNumber(nextNumber),
  };

  return (
    <div className="mx-auto w-full max-w-[1600px]">
      {!calc.ruleConfirmed ? (
        <Alert tone="warning" title="Finalisation is paused" className="mb-4">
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

      {/**
       * The greeting is computed here, on the server, and passed down: the
       * time of day in Europe/London is the server's business to know, and
       * deriving it in the browser would make the heading depend on the
       * reader's own clock and time zone.
       */}
      <DashboardLive
        initial={initial}
        greeting={greeting()}
        firstName={user.name.split(' ')[0] ?? user.name}
      />

      {/**
        * Below the live dashboard, not inside it. The figures above move
        * with every invoice and are refreshed; delivery statuses change a
        * handful of times a day and are written by a webhook whether or not
        * anyone is watching, so polling for them would be a query a minute
        * per open tab to show the same four numbers.
        */}
      <div className="mt-4">
        <EmailActivityCard stats={mail} activity={mailActivity} />
      </div>
    </div>
  );
}
