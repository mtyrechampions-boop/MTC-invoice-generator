import Link from 'next/link';
import {
  KeyRound, Building2, Calculator, Hash, FileText, ShieldCheck, Users, Check, Minus, Percent,
} from 'lucide-react';
import { requirePermission, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { getCompanySettings, peekNextInvoiceNumber } from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { MAX_PDF_BYTES } from '@/features/invoice/pdf-compress';
import { isCloudinaryConfigured, CLOUDINARY_FOLDER } from '@/lib/cloudinary';
import { INVOICE_NUMBER_SEED } from '@/models/InvoiceCounter';
import { provisionalInvoiceNumber } from '@/features/invoice/invoice-number';
import { SettingsForm } from '@/components/settings/SettingsForm';
import { VatSettingsForm } from '@/components/settings/VatSettingsForm';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, Badge } from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Settings' };

/**
 * One group of settings, with its heading outside the card.
 *
 * The page used to be a stack of cards of equal weight, which gave no way to
 * tell "the bank details printed on the invoice" apart from "how the Gross
 * column is calculated" without reading both. The headings carry that, and they
 * are real headings so the page can be navigated by heading as well as read.
 */
function Group({
  id,
  icon: Icon,
  title,
  description,
  children,
}: {
  id: string;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="min-w-0 scroll-mt-20">
      <div className="mb-3 flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 text-muted-foreground">
          <Icon className="h-4 w-4" />
        </span>
        {/* min-w-0, or the text block refuses to shrink below its longest word
            and pushes the heading past a 320px viewport. */}
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  );
}

/** A label and a value, for the groups that are a statement of fact. */
function Fact({
  label,
  value,
  note,
}: {
  label: string;
  value: React.ReactNode;
  note?: string;
}) {
  return (
    <div className="grid gap-0.5 border-b border-border py-2.5 last:border-0 sm:grid-cols-[minmax(0,13rem)_1fr] sm:items-baseline sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">
        {value}
        {note ? <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{note}</span> : null}
      </dd>
    </div>
  );
}

export default async function SettingsPage() {
  const user = await withPageAuth(() => requirePermission('settings:read'));
  const s = await getCompanySettings();

  /**
   * The next invoice number, from the same counter that allocates it.
   *
   * Not a guess and not a stored copy: `peekNextInvoiceNumber` reads the
   * document that findOneAndUpdate($inc) increments when an invoice is
   * finalised, so this is the number the next finalisation will actually get.
   * It is the same function the invoice editor uses to show the number in
   * advance, which is how the two stay in step.
   */
  const nextNumber = await peekNextInvoiceNumber();
  const lastAllocated = nextNumber - 1 > INVOICE_NUMBER_SEED ? nextNumber - 1 : null;
  /**
   * The same number in the form it will be issued as. A preview: the date
   * part is fixed when the number is allocated, so an invoice finalised
   * tomorrow carries tomorrow.
   */
  const nextNumberLabel = provisionalInvoiceNumber(nextNumber);

  /**
   * The configured rates, as percentage strings, with the default guaranteed to
   * be among them -- a default that is not in the list would apply a rate the
   * administrator cannot see or re-select.
   */
  const vatRatesPercent = [
    ...new Set([...(s.vatRatesBasisPoints ?? []), s.vatRateBasisPoints]),
  ]
    .sort((x, y) => x - y)
    .map((bp) => String(bp / 100));

  const cloudinary = isCloudinaryConfigured();
  const canEdit = userHas(user, 'settings:update');

  return (
    <div className="mx-auto max-w-[900px]">
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Company details, how invoices are calculated and numbered, and where their PDFs are kept.
        </p>
      </div>

      <div className="grid gap-8">
        <Group
          id="company"
          icon={Building2}
          title="Company information"
          description="Printed at the top and foot of every invoice."
        >
          <SettingsForm
            section="company"
            canEdit={canEdit}
            rules={Object.values(CALCULATION_RULES)}
            confirmedAt={
              s.calculationRuleConfirmedAt ? formatDateTime(s.calculationRuleConfirmedAt) : null
            }
            company={{
              companyName: s.companyName,
              companyRegistration: s.companyRegistration,
              accountName: s.accountName,
              sortCode: s.sortCode,
              accountNumber: s.accountNumber,
              phoneNumber: s.phoneNumber,
              website: s.website,
              email: s.email,
              footerSafetyNotice: s.footerSafetyNotice,
              footerPromoLine: s.footerPromoLine,
              footerAddressLine: s.footerAddressLine,
            }}
            calculation={{
              calculationRuleId: s.calculationRuleId,
              vatRatePercent: String(s.vatRateBasisPoints / 100),
              calculationRuleConfirmed: s.calculationRuleConfirmed,
            }}
          />
        </Group>

        <Group
          id="calculation"
          icon={Calculator}
          title="Invoice configuration"
          description="How the Gross column relates to the Value column."
        >
          <SettingsForm
            section="calculation"
            canEdit={canEdit}
            rules={Object.values(CALCULATION_RULES)}
            confirmedAt={
              s.calculationRuleConfirmedAt ? formatDateTime(s.calculationRuleConfirmedAt) : null
            }
            company={{
              companyName: s.companyName,
              companyRegistration: s.companyRegistration,
              accountName: s.accountName,
              sortCode: s.sortCode,
              accountNumber: s.accountNumber,
              phoneNumber: s.phoneNumber,
              website: s.website,
              email: s.email,
              footerSafetyNotice: s.footerSafetyNotice,
              footerPromoLine: s.footerPromoLine,
              footerAddressLine: s.footerAddressLine,
            }}
            calculation={{
              calculationRuleId: s.calculationRuleId,
              vatRatePercent: String(s.vatRateBasisPoints / 100),
              calculationRuleConfirmed: s.calculationRuleConfirmed,
            }}
          />
        </Group>

        <Group
          id="vat"
          icon={Percent}
          title="VAT configuration"
          description="The registration number, the rates on offer, and the default for a new line."
        >
          <VatSettingsForm
            canEdit={canEdit}
            initial={{
              vatNumber: s.vatNumber ?? '',
              defaultVatRatePercent: String(s.vatRateBasisPoints / 100),
              vatRatesPercent: vatRatesPercent,
            }}
          />
        </Group>

        <Group
          id="numbering"
          icon={Hash}
          title="Invoice numbering"
          description="Allocated when an invoice is finalised, never before."
        >
          <Card>
            <CardHeader>
              <CardTitle>Sequence</CardTitle>
              <CardDescription>
                There is nothing to configure here. The sequence is deliberately not editable:
                an invoice number is a financial reference, and being able to set it by hand is
                how duplicates and gaps get created.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid">
                <Fact
                  label="Next invoice number"
                  value={<span className="tnum">{nextNumberLabel}</span>}
                  note={`Day, month, year and sequence. The next invoice to be finalised takes sequence ${nextNumber}; its date is set when it is issued.`}
                />
                <Fact
                  label="Last number allocated"
                  value={
                    lastAllocated === null ? (
                      <span className="text-muted-foreground">None yet</span>
                    ) : (
                      <span className="tnum">#{lastAllocated}</span>
                    )
                  }
                  note={
                    lastAllocated === null
                      ? `The sequence starts after #${INVOICE_NUMBER_SEED}, to follow on from the last paper invoice.`
                      : undefined
                  }
                />
                <Fact
                  label="Allocation"
                  value="One at a time, atomically"
                  note="Two people finalising at the same moment cannot receive the same number."
                />
                <Fact
                  label="Reuse"
                  value={
                    <span className="inline-flex items-center gap-1.5">
                      <Minus className="h-3.5 w-3.5 text-muted-foreground" />
                      Never
                    </span>
                  }
                  note="Voiding or deleting an invoice does not return its number to the sequence."
                />
              </dl>
            </CardContent>
          </Card>
        </Group>

        <Group
          id="pdf"
          icon={FileText}
          title="PDF settings"
          description="How issued invoice documents are produced and stored."
        >
          <Card>
            <CardHeader>
              <CardTitle>Storage and compression</CardTitle>
              <CardDescription>
                Set by the server environment, not in the application, because they involve
                credentials that must never reach a browser.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid">
                <Fact
                  label="Primary storage"
                  value={
                    cloudinary ? (
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <Badge tone="success">
                          <Check className="h-3 w-3" />
                          Cloudinary
                        </Badge>
                        {/* break-all, because a folder path has no space to
                            break at and 320px is narrower than this one. */}
                        <span className="break-all font-mono text-xs text-muted-foreground">
                          {CLOUDINARY_FOLDER}
                        </span>
                      </span>
                    ) : (
                      <Badge tone="neutral">Not configured</Badge>
                    )
                  }
                  note={
                    cloudinary
                      ? 'Uploaded privately. The document is never served from a public Cloudinary URL.'
                      : 'Invoice PDFs are kept in the database instead. Nothing is lost; set the Cloudinary variables to enable it.'
                  }
                />
                <Fact
                  label="Second copy"
                  value="Always in the database"
                  note="Every issued invoice keeps a copy here, which is what makes a deletion recoverable."
                />
                <Fact
                  label="Compression"
                  value="Lossless, structural only"
                  note="Object streams and cross-reference compaction. Text, tables, fonts and the logo are untouched, and the page count never changes."
                />
                <Fact
                  label="Size limit"
                  value={<span className="tnum">{Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB</span>}
                  note="A generated invoice is a fraction of this; the limit is there to refuse anything that is not one."
                />
                <Fact
                  label="Download filename"
                  value={
                    <span className="break-all font-mono text-xs">
                      MTC-Invoice-{nextNumberLabel}.pdf
                    </span>
                  }
                  note="The application names the file from the invoice number, whatever the storage provider calls it."
                />
              </dl>
            </CardContent>
          </Card>
        </Group>

        <Group
          id="account"
          icon={ShieldCheck}
          title="Account and security"
          description="Your own sign-in, and who else can use this application."
        >
          <Card>
            <CardContent className="grid gap-3 pt-5 sm:grid-cols-2">
              <div className="rounded-md border border-border p-4">
                <p className="text-sm font-medium">{user.name}</p>
                <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Signed in as {user.role === 'superadmin' ? 'an administrator' : 'an employee'}.
                </p>
                <Link
                  href="/dashboard/settings/password"
                  className={buttonVariants({ variant: 'outline', size: 'sm' }) + ' mt-3'}
                >
                  <KeyRound className="h-4 w-4" />
                  Change my password
                </Link>
              </div>

              {userHas(user, 'user:manage') ? (
                <div className="rounded-md border border-border p-4">
                  <p className="text-sm font-medium">People</p>
                  <p className="text-xs text-muted-foreground">
                    Add an employee, deactivate someone who has left, or reset a password.
                  </p>
                  <Link
                    href="/dashboard/users"
                    className={buttonVariants({ variant: 'outline', size: 'sm' }) + ' mt-3'}
                  >
                    <Users className="h-4 w-4" />
                    Manage users
                  </Link>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </Group>
      </div>
    </div>
  );
}
