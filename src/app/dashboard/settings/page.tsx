import Link from 'next/link';
import { KeyRound } from 'lucide-react';
import { requirePermission, userHas } from '@/lib/permissions';
import { getCompanySettings } from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { SettingsForm } from '@/components/settings/SettingsForm';
import { buttonVariants } from '@/components/ui/variants';
import { formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Settings' };

export default async function SettingsPage() {
  const user = await requirePermission('settings:read');
  const s = await getCompanySettings();

  return (
    <div className="mx-auto max-w-[900px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">
            Company details and the invoice calculation rule.
          </p>
        </div>
        <Link href="/dashboard/settings/password" className={buttonVariants({ variant: 'outline' })}>
          <KeyRound className="h-4 w-4" />
          Change my password
        </Link>
      </div>

      <SettingsForm
        canEdit={userHas(user, 'settings:update')}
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
    </div>
  );
}
