import { Suspense } from 'react';
import Link from 'next/link';
import { requirePermission } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { emailQuerySchema } from '@/lib/validation';
import { listEmailDeliveries, emailStats } from '@/features/email/queries';
import { isEmailConfigured } from '@/lib/email/transport';
import { getCompanySettings, toCompanyDetails } from '@/features/invoice/service';
import { renderInvoiceEmail } from '@/lib/email/invoice-template';
import { brandLogoDataUri } from '@/lib/email/logo';
import { sampleEmailModel, sampleFigureSummary } from '@/features/email/sample';
import {
  Card, CardHeader, CardTitle, CardDescription, Alert, Spinner,
} from '@/components/ui';
// Imported from the variants module rather than the kit: every export of
// '@/components/ui' is a client reference, and this is a Server Component.
import { buttonVariants } from '@/components/ui/variants';
import { cn } from '@/lib/utils';
import { EmailStatsCards } from '@/components/email/EmailStatsCards';
import { Pagination } from '@/components/invoices/InvoiceFilters';
import { EmailFilters } from '@/components/email/EmailFilters';
import { EmailCenterTable } from '@/components/email/EmailCenterTable';
import { EmailTemplatePreview } from '@/components/email/EmailTemplatePreview';
import { TestEmailForm } from '@/components/email/TestEmailForm';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Email Center' };

/**
 * The Email Center: history, template preview and test email.
 *
 * EVERY NUMBER AND EVERY ROW IS A REAL RECORD
 * ===========================================
 *
 * There is no sample data in the history or the figures and nothing is
 * inferred. The figures are counts of rows in the delivery collection and the
 * table is those same rows, filtered and paged by the database in the same
 * request, so the cards and the table can never disagree.
 *
 * In particular: an invoice with no customer e-mail address has no delivery
 * record and is counted nowhere here -- not as failed, not as pending, not as
 * anything. It was never meant to be e-mailed. Most of this business's invoices
 * are handed over at the roadside, so counting those as failures would put a
 * large permanent red number on this page and the page would stop being read.
 *
 * The ONLY fictional content on the page is the template preview and the test
 * e-mail, both of which are labelled as such and both of which are rendered
 * from the same sample figures by the same template that sends real invoices.
 *
 * FAILED AND BOUNCED ARE SEPARATE FIGURES
 *
 * They are separate problems with separate fixes. Failed means we could not
 * hand the message over -- the provider refused it, or the network did. Bounced
 * means we handed it over and the address does not exist, which is a job for
 * whoever typed the address. Adding them together would also mean this page
 * showed the same attempt in two cards.
 *
 * ADMIN TESTS ARE NEVER PART OF THE CUSTOMER FIGURES
 *
 * They are counted in their own row of cards, under their own heading. A test
 * says nothing about whether customers are receiving their invoices, so letting
 * it move those numbers would make the page lie in the one direction that
 * matters.
 */

const TABS = [
  { id: 'history', label: 'Email history' },
  { id: 'preview', label: 'Template preview' },
  { id: 'test', label: 'Test email' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export default async function EmailCenterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  /**
   * The same permission the send routes and the invoice panel require, so the
   * navbar item, this page and the actions behind it cannot disagree. Both roles
   * hold `invoice:email`; an employee sees the page and can resend, which is
   * the point of it being in the navbar rather than behind an admin gate.
   */
  await withPageAuth(() => requirePermission('invoice:email'));
  const raw = await searchParams;

  // Flatten repeated params and validate: an invalid value falls back to the
  // schema default rather than reaching a database query.
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const v = Array.isArray(value) ? value[0] : value;
    if (typeof v === 'string' && v !== '') flat[key] = v;
  }

  const tab: TabId = TABS.some((t) => t.id === flat.tab) ? (flat.tab as TabId) : 'history';
  const parsed = emailQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : emailQuerySchema.parse({});

  /**
   * The figures are fetched for every tab, because they are the page's heading
   * and a heading that disappears when you open another tab reads as a page
   * that lost its data. The list is fetched only for the tab that shows it.
   */
  const [stats, page] = await Promise.all([
    emailStats(),
    tab === 'history' ? listEmailDeliveries(query) : Promise.resolve(null),
  ]);
  const configured = isEmailConfigured();

  // The preview is rendered on the server by the real template, from the same
  // fictional sample the test e-mail uses. Only built for the tab that shows it.
  let preview: { html: string; text: string; subject: string } | null = null;
  if (tab === 'preview') {
    const company = toCompanyDetails(await getCompanySettings());
    const model = sampleEmailModel({
      company,
      publicOrigin: process.env.APP_URL?.startsWith('https://') ? process.env.APP_URL : null,
      // The same logo file the sent message carries, reached the only way a
      // browser can reach it. A sent message says cid:mtc-logo; everything
      // else about the header is the same code.
      logoSrc: await brandLogoDataUri(),
      testNotice: null,
    });
    preview = renderInvoiceEmail(model);
  }

  const query_ = new URLSearchParams();
  for (const [k, v] of Object.entries(flat)) if (k !== 'tab') query_.set(k, v);
  const tabHref = (id: TabId) => {
    const next = new URLSearchParams(id === 'history' ? query_ : undefined);
    if (id !== 'history') next.set('tab', id);
    else next.delete('tab');
    const qs = next.toString();
    return qs ? `/dashboard/email-center?${qs}` : '/dashboard/email-center';
  };

  return (
    <div className="mx-auto max-w-[1200px]">
      <header className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Email Center</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Manage invoice emails, preview templates and track delivery activity.
          </p>
        </div>
        {/*
          The page's one prominent action. A link rather than a button because
          it goes to a tab of this same page, so it works without JavaScript,
          can be opened in a new tab and keeps the browser's back button
          meaningful.
        */}
        <Link
          href={tabHref('test')}
          prefetch={false}
          className={cn(buttonVariants({ size: 'sm' }), 'shrink-0 self-start')}
        >
          Send test email
        </Link>
      </header>

      {!configured ? (
        <Alert tone="warning" className="mb-4">
          Email sending is not configured on this server. Existing records are shown, but nothing
          can be sent until it is set up.
        </Alert>
      ) : null}

      {!parsed.success ? (
        <Alert tone="warning" className="mb-4">
          Some of the filters in the link were not valid, so they have been ignored.
        </Alert>
      ) : null}

      <EmailStatsCards stats={stats} />

      <Card>
        {/*
          A segmented control rather than folder tabs: at 320px the folder
          shape wraps into two rows of stubs attached to nothing, and the
          segmented one simply wraps.
        */}
        <div
          role="tablist"
          aria-label="Email Center sections"
          className="flex flex-wrap items-center gap-1 border-b border-border bg-surface-2 px-2 py-2 sm:px-3"
        >
          {TABS.map((t) => {
            const active = t.id === tab;
            return (
              <Link
                key={t.id}
                href={tabHref(t.id)}
                /*
                  No prefetch. This route is force-dynamic, so prefetching it on
                  hover re-counts the collection and, for the preview tab,
                  renders a whole e-mail -- for a click that may never come. The
                  route's loading.tsx is what makes the click feel immediate.
                */
                prefetch={false}
                role="tab"
                aria-selected={active}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-border bg-card text-foreground shadow-card'
                    : 'border-transparent text-muted-foreground hover:bg-hover hover:text-foreground',
                )}
              >
                {t.label}
              </Link>
            );
          })}
        </div>

        {tab === 'history' && page ? (
          <>
            <Suspense fallback={<div className="px-5 py-4"><Spinner /></div>}>
              <EmailFilters />
            </Suspense>
            <EmailCenterTable rows={page.rows} emailConfigured={configured} />
            {page.rows.length > 0 ? (
              <Suspense fallback={null}>
                <Pagination
                  page={page.page}
                  pageCount={page.pageCount}
                  total={page.total}
                  pageSize={page.pageSize}
                />
              </Suspense>
            ) : null}
          </>
        ) : null}

        {tab === 'preview' && preview ? (
          <EmailTemplatePreview
            html={preview.html}
            text={preview.text}
            subject={preview.subject}
            figureSummary={sampleFigureSummary()}
          />
        ) : null}

        {tab === 'test' ? (
          <>
            <CardHeader>
              <CardTitle>Send a test email</CardTitle>
              <CardDescription>
                Sends the real invoice email template, with fictional sample details and a sample
                PDF, to an address you choose. No customer is contacted and no invoice is changed.
              </CardDescription>
            </CardHeader>
            <TestEmailForm emailConfigured={configured} />
          </>
        ) : null}
      </Card>
    </div>
  );
}
