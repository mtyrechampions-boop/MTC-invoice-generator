'use client';

import {
  Send,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Undo2,
  FlaskConical,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The Email Center's figures.
 *
 * EVERY NUMBER HERE IS A COUNT OF ROWS
 * ====================================
 *
 * This component is given numbers and renders them. It does not add, derive or
 * reconcile anything -- `emailStats()` counts the delivery collection in one
 * pass and hands the result straight through, so a card can never disagree
 * with the table underneath it or with another card.
 *
 * Nothing here has a placeholder or a sample value. A figure of zero is drawn
 * as zero.
 *
 * WHY THE TEST FIGURES LOOK DIFFERENT, NOT JUST SEPARATE
 *
 * An administrator's test says nothing about whether customers are receiving
 * their invoices, so a test must never move a customer figure. Keeping the two
 * sets apart in the data is the half of that which matters; the other half is
 * making them impossible to confuse at a glance. The test strip is quieter --
 * smaller, flat, one muted panel rather than five cards -- so nobody reads a
 * test delivery as a customer delivery.
 *
 * A LIVE SERVICE IS MOSTLY ZEROES, AND THAT IS THE POINT
 *
 * Most of this business's invoices are handed over at the roadside and carry no
 * e-mail address at all. Those invoices have no delivery record and are counted
 * in none of these cards -- not as failed, not as pending, not as anything.
 * They were never meant to be e-mailed.
 */

type Tone = 'neutral' | 'good' | 'warn' | 'bad';

const TONES: Record<Tone, { chip: string; value: string }> = {
  neutral: { chip: 'bg-primary/10 text-primary', value: 'text-foreground' },
  good: { chip: 'bg-status-paid-soft text-status-paid-ink', value: 'text-status-paid-ink' },
  warn: { chip: 'bg-status-part-soft text-status-part-ink', value: 'text-foreground' },
  bad: { chip: 'bg-status-unpaid-soft text-status-unpaid-ink', value: 'text-status-unpaid-ink' },
};

function Figure({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: number;
  hint: string;
  tone: Tone;
}) {
  const t = TONES[tone];
  // A tone that means trouble only colours the number when there IS trouble.
  // A red 0 trains the reader to ignore red.
  const coloured = (tone === 'bad' || tone === 'good') && value > 0;
  return (
    <div className="rounded-lg border border-border bg-card p-4 shadow-card transition-colors hover:border-border-strong">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
        <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-md', t.chip)}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>
      <p
        className={cn(
          'mt-2 text-[26px] font-semibold leading-none tabular-nums',
          coloured ? t.value : 'text-foreground',
        )}
      >
        {value}
      </p>
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">{hint}</p>
    </div>
  );
}

export interface EmailStatsShape {
  submitted: number;
  delivered: number;
  pending: number;
  failed: number;
  bounced: number;
  test: { submitted: number; delivered: number; failed: number; total: number };
}

export function EmailStatsCards({ stats }: { stats: EmailStatsShape }) {
  return (
    <section aria-labelledby="customer-email-figures" className="mb-5">
      <h2
        id="customer-email-figures"
        className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
      >
        Customer invoice emails
      </h2>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Figure
          icon={Send}
          label="Submitted"
          value={stats.submitted}
          hint="Accepted by the email provider."
          tone="neutral"
        />
        <Figure
          icon={CheckCircle2}
          label="Delivered"
          value={stats.delivered}
          hint="Confirmed by a provider delivery event."
          tone="good"
        />
        <Figure
          icon={Clock}
          label="Pending"
          value={stats.pending}
          hint="Written, not yet submitted."
          tone="warn"
        />
        <Figure
          icon={AlertTriangle}
          label="Failed"
          value={stats.failed}
          hint="Could not be handed to the provider."
          tone="bad"
        />
        <Figure
          icon={Undo2}
          label="Bounced"
          value={stats.bounced}
          hint="Sent, then rejected by the address."
          tone="bad"
        />
      </div>

      <div className="mt-3 rounded-lg border border-dashed border-border bg-surface-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
              <FlaskConical className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Admin test emails
              </p>
              <p className="text-[11px] leading-snug text-muted-foreground">
                Counted separately. Never added to the figures above.
              </p>
            </div>
          </div>

          <dl className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {[
              { label: 'Submitted', value: stats.test.submitted },
              { label: 'Delivered', value: stats.test.delivered },
              { label: 'Failed', value: stats.test.failed },
            ].map((item) => (
              <div key={item.label} className="flex items-baseline gap-2">
                <dt className="text-xs text-muted-foreground">{item.label}</dt>
                <dd className="text-lg font-semibold tabular-nums text-foreground">{item.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
