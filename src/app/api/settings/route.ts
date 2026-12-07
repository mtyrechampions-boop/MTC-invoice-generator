import { route, parseBody, ok } from '@/lib/api';
import {
  companySettingsSchema,
  calculationSettingsSchema,
  vatSettingsSchema,
} from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { getCompanySettings } from '@/features/invoice/service';
import { CALCULATION_RULES } from '@/features/calculations/engine';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';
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
      vatNumber: s.vatNumber ?? '',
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
    vat: {
      vatNumber: s.vatNumber ?? '',
      defaultVatRatePercent: s.vatRateBasisPoints / 100,
      vatRatesPercent: (s.vatRatesBasisPoints ?? []).map((bp) => bp / 100),
    },
    availableRules: Object.values(CALCULATION_RULES),
  });
});

const updateSchema = z.object({
  company: companySettingsSchema.optional(),
  calculation: calculationSettingsSchema.optional(),
  vat: vatSettingsSchema.optional(),
});

export const PUT = route(async (request) => {
  const user = await requirePermission('settings:update');
  assertProductionWritesAllowed('settings:update');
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

  if (body.vat) {
    /**
     * VAT configuration.
     *
     * Only ever changes what a NEW invoice starts from. No invoice is
     * recalculated, no line is re-rated and no stored figure is touched: each
     * invoice carries the rate it was issued with on every one of its lines.
     * The audit entry records the change, because the rate a business charges
     * is the kind of setting someone later needs to be able to date.
     */
    settings.set({
      vatNumber: body.vat.vatNumber,
      vatRateBasisPoints: body.vat.defaultVatRateBasisPoints,
      vatRatesBasisPoints: body.vat.vatRatesBasisPoints,
      updatedBy: user.id,
    });
    await recordAudit({
      action: 'settings.update',
      user,
      metadata: {
        fields: ['vatNumber', 'vatRateBasisPoints', 'vatRatesBasisPoints'],
        defaultVatRateBasisPoints: body.vat.defaultVatRateBasisPoints,
        vatRatesBasisPoints: body.vat.vatRatesBasisPoints,
      },
    });
  }

  await settings.save();
  return ok({ ok: true });
});
