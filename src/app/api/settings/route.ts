import { route, parseBody, ok } from '@/lib/api';
import { companySettingsSchema, calculationSettingsSchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { getCompanySettings } from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { recordAudit } from '@/lib/audit';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route(async () => {
  await requirePermission('settings:read');
  const s = await getCompanySettings();
  return ok({
    company: {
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
      logoPath: s.logoPath,
      watermarkPath: s.watermarkPath,
    },
    calculation: {
      calculationRuleId: s.calculationRuleId,
      vatRatePercent: s.vatRateBasisPoints / 100,
      calculationRuleConfirmed: s.calculationRuleConfirmed,
      confirmedAt: s.calculationRuleConfirmedAt,
    },
    availableRules: Object.values(CALCULATION_RULES),
  });
});

const updateSchema = z.object({
  company: companySettingsSchema.optional(),
  calculation: calculationSettingsSchema.optional(),
});

export const PUT = route(async (request) => {
  const user = await requirePermission('settings:update');
  const body = await parseBody(request, updateSchema);
  const settings = await getCompanySettings();

  if (body.company) {
    settings.set({ ...body.company, updatedBy: user.id });
    await recordAudit({
      action: 'settings.update',
      user,
      metadata: { fields: Object.keys(body.company) },
    });
  }

  if (body.calculation) {
    const wasConfirmed = settings.calculationRuleConfirmed;
    const ruleChanged = settings.calculationRuleId !== body.calculation.calculationRuleId;

    settings.set({
      calculationRuleId: body.calculation.calculationRuleId,
      vatRateBasisPoints: Math.round(body.calculation.vatRatePercent * 100),
      calculationRuleConfirmed: body.calculation.calculationRuleConfirmed,
      updatedBy: user.id,
    });

    if (body.calculation.calculationRuleConfirmed && (!wasConfirmed || ruleChanged)) {
      settings.set({
        calculationRuleConfirmedBy: user.id,
        calculationRuleConfirmedAt: new Date(),
      });
      await recordAudit({
        action: 'settings.calculation-rule-confirm',
        user,
        metadata: {
          ruleId: body.calculation.calculationRuleId,
          vatRatePercent: body.calculation.vatRatePercent,
        },
      });
    }
  }

  await settings.save();
  return ok({ ok: true });
});
