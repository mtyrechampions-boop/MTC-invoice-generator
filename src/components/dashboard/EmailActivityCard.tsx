'use client';

import Link from 'next/link';
import { Mail, ArrowRight } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui';
import { EmailStatusBadge } from '@/components/invoices/EmailStatusBadge';
import type { EmailStats, EmailActivityRow } from '@/features/email/queries';

/**
 * Invoice e-mail, on the dashboard.
 *
 * NOT LIVE, DELIBERATELY
 * ======================
 *
 * The rest of the dashboard refreshes itself because its figures move with
 * every invoice issued and every payment taken. E-mail delivery does not: a
 * status changes at most a handful of times a day, and a webhook writes it
 * whether or not anybody is looking. Polling for it would add a query a minute
 * to every open tab in the workshop and show the same four numbers almost every
 * time. So this is rendered once with the page and is not live, which is also
 * why it adds no load to the existing refresh.
 *
 * EVERY FIGURE IS COUNTED FROM REAL RECORDS
 *
 * There is no sample data here and no number is inferred. In particular,
 * invoices with no e-mail address are not counted anywhere on this card --
 * neither as failures nor as pending. They were never meant to be sent, and
 * counting them would permanently misreport a business that mostly hands
 * invoices over at the roadside. An administrator's test e-mails are counted on
 * their own line and are never added into the customer figures.
 */

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function EmailActivityCard({
  stats,
  activity,
}: {
  stats: EmailStats;
  activity: EmailActivityRow[];
}) {
  const problems = stats.failed + stats.bounced;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Mail className="h-4 w-4" />
              Recent email activity
            </CardTitle>
            <CardDescription>
              Invoices with a customer email address are sent automatically when they are issued.
            </CardDescription>
          </div>
          {/*
            The dashboard shows the last few attempts and a one-line count. Searching,
            filtering and the full record live on the Email Center, which this links to
            rather than reproducing here -- the summary is meant to be glanced at.
          */}
          <Link
            href="/dashboard/email-center"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View all
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {/*
          One line instead of four boxes. The Email Center breaks failures and
          bounces apart, because they are different problems; here they are added
          together, since a card with no bounce figure of its own would otherwise
          report fewer problems than there are.
        */}
        <p className="text-xs text-muted-foreground">
          <span className="font-semibold tabular-nums text-foreground">{stats.submitted}</span>{' '}
          submitted
          <span aria-hidden="true"> · </span>
          <span className="font-semibold tabular-nums text-foreground">{stats.delivered}</span>{' '}
          delivered
          <span aria-hidden="true"> · </span>
          <span
            className={`font-semibold tabular-nums ${
              problems > 0 ? 'text-status-unpaid-ink' : 'text-foreground'
            }`}
          >
            {problems}
          </span>{' '}
          not delivered
          <span aria-hidden="true"> · </span>
          <span className="font-semibold tabular-nums text-foreground">{stats.pending}</span>{' '}
          pending
        </p>

        {/*
          The administrator's own tests, on their own line and never added into
          the figures above. A test says nothing about whether customers are
          getting their invoices. The line is drawn only when there are tests,
          so an installation that has never run one sees nothing about them.
        */}
        {stats.test.total > 0 ? (
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold tabular-nums text-foreground">
              {stats.test.submitted}
            </span>{' '}
            admin test {stats.test.submitted === 1 ? 'email' : 'emails'} submitted
            {stats.test.delivered > 0 ? `, ${stats.test.delivered} delivered` : ''}
            {stats.test.failed > 0 ? `, ${stats.test.failed} failed` : ''} · counted separately
          </p>
        ) : null}

        {activity.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No invoice emails yet. An invoice is emailed only when an address was entered on it;
            invoices without one are not counted here.
          </p>
        ) : (
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Recent activity
            </p>
            <ul className="divide-y divide-border">
              {activity.slice(0, 4).map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    {row.invoiceId ? (
                      <Link
                        href={`/dashboard/invoices/${row.invoiceId}`}
                        className="text-sm font-medium tabular-nums underline-offset-2 hover:underline"
                      >
                        {row.invoiceNumber ? `#${row.invoiceNumber}` : 'Invoice'}
                      </Link>
                    ) : (
                      <span className="text-sm font-medium text-muted-foreground">Test email</span>
                    )}
                    <span className="ml-2 truncate text-xs text-muted-foreground">
                      {row.recipient}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">
                      {when(row.atISO)} · {row.kindLabel}
                    </span>
                  </div>
                  <EmailStatusBadge status={row.status} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
