'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Save, Lock } from 'lucide-react';
import {
  Button, Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter,
  Input, Label, FieldError, Alert, Select, Badge,
} from '@/components/ui';
import type { CalculationRule } from '@/features/calculations/engine';
import { appPath } from '@/lib/base-path';

export interface CompanyFormValues {
  companyName: string;
  companyRegistration: string;
  accountName: string;
  sortCode: string;
  accountNumber: string;
  phoneNumber: string;
  website: string;
  email: string;
  footerSafetyNotice: string;
  footerPromoLine: string;
  footerAddressLine: string;
}

export interface CalculationFormValues {
  calculationRuleId: string;
  vatRatePercent: string;
  calculationRuleConfirmed: boolean;
}

const COMPANY_FIELDS: Array<{ name: keyof CompanyFormValues; label: string; hint?: string }> = [
  { name: 'companyName', label: 'Company display name' },
  { name: 'companyRegistration', label: 'Company registration number' },
  { name: 'accountName', label: 'Bank account name' },
  { name: 'sortCode', label: 'Sort code' },
  { name: 'accountNumber', label: 'Account number' },
  { name: 'phoneNumber', label: 'Phone number' },
  { name: 'website', label: 'Website' },
  { name: 'email', label: 'E-mail address' },
];

/**
 * One settings group, or both.
 *
 * The page groups settings under headings, and these two are the editable
 * groups, so each is rendered on its own rather than as a fixed pair. They were
 * always independent -- separate values, separate endpoints, separate save
 * buttons -- so splitting them costs nothing and lets each group's save banner
 * appear next to the fields it refers to, instead of at the top of the page
 * where it may be off screen by the time you press Save.
 */
export function SettingsForm({
  company,
  calculation,
  rules,
  confirmedAt,
  canEdit,
  section = 'both',
}: {
  company: CompanyFormValues;
  calculation: CalculationFormValues;
  rules: CalculationRule[];
  confirmedAt: string | null;
  canEdit: boolean;
  section?: 'company' | 'calculation' | 'both';
}) {
  const router = useRouter();
  const [values, setValues] = React.useState(company);
  const [calc, setCalc] = React.useState(calculation);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [banner, setBanner] = React.useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );
  const [saving, setSaving] = React.useState<'company' | 'calculation' | null>(null);

  const selectedRule = rules.find((r) => r.id === calc.calculationRuleId);

  async function save(part: 'company' | 'calculation') {
    setSaving(part);
    setBanner(null);
    setFields({});
    try {
      const body =
        part === 'company'
          ? { company: values }
          : {
              calculation: {
                calculationRuleId: calc.calculationRuleId,
                vatRatePercent: Number(calc.vatRatePercent || 0),
                calculationRuleConfirmed: calc.calculationRuleConfirmed,
              },
            };
      const res = await fetch(appPath('/api/settings'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ tone: 'danger', text: data.error ?? 'Could not save the settings.' });
        // Strip the section prefix so the message lands on the right input.
        const raw: Record<string, string> = data.fields ?? {};
        const mapped: Record<string, string> = {};
        for (const [key, message] of Object.entries(raw)) {
          mapped[key.replace(/^(company|calculation)\./, '')] = message;
        }
        setFields(mapped);
        return;
      }
      setBanner({ tone: 'success', text: 'Settings saved.' });
      router.refresh();
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setSaving(null);
    }
  }

  const showCompany = section === 'company' || section === 'both';
  const showCalculation = section === 'calculation' || section === 'both';

  const set = (name: keyof CompanyFormValues) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setValues((v) => ({ ...v, [name]: e.target.value }));

  return (
    <div className="grid gap-4">
      {banner ? <Alert tone={banner.tone}>{banner.text}</Alert> : null}

      {!canEdit ? (
        <Alert tone="info">
          <span className="flex items-center gap-2">
            <Lock className="h-4 w-4" />
            {showCompany
              ? 'These are the details printed on every invoice. Only an administrator can change them.'
              : 'Only an administrator can change how invoices are calculated.'}
          </span>
        </Alert>
      ) : null}

      {/* ---------------------------------------------- Calculation rule */}
      {showCalculation ? (
      <Card>
        <CardHeader>
          <CardTitle>Invoice calculation rule</CardTitle>
          <CardDescription>
            How the Gross column relates to the Value column. Invoices cannot be finalised until
            the selected rule is confirmed with the business, and changing the rule withdraws the
            confirmation.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {calculation.calculationRuleConfirmed ? (
            <div className="flex items-center gap-2">
              <Badge tone="success">Confirmed</Badge>
              {confirmedAt ? (
                <span className="text-xs text-muted-foreground">on {confirmedAt}</span>
              ) : null}
            </div>
          ) : (
            <Alert tone="warning" title="Not yet confirmed">
              The supplied Word template leaves every VALUE and Gross cell blank, so the
              application cannot infer the rule. Confirming an incorrect rule would mis-bill real
              customers, which is why finalisation is blocked rather than guessed. Mobile Tyre
              Champions Ltd. confirmed on 3 December 2026 that Gross = Value with no VAT applied;
              select that rule and confirm it unless the business has since said otherwise.
            </Alert>
          )}

          <div>
            <Label htmlFor="rule">Rule</Label>
            <Select
              id="rule"
              value={calc.calculationRuleId}
              disabled={!canEdit}
              onChange={(e) =>
                setCalc((c) => ({
                  ...c,
                  calculationRuleId: e.target.value,
                  // Changing the rule withdraws the confirmation: the new rule has
                  // not been agreed with anyone yet.
                  calculationRuleConfirmed: false,
                }))
              }
            >
              {rules.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.label}
                </option>
              ))}
            </Select>
            {selectedRule ? <p className="hint">{selectedRule.description}</p> : null}
            <FieldError>{fields.calculationRuleId}</FieldError>
          </div>

          {selectedRule?.usesVatRate ? (
            <div className="max-w-[200px]">
              <Label htmlFor="vat">VAT rate (%)</Label>
              <Input
                id="vat"
                value={calc.vatRatePercent}
                disabled={!canEdit}
                inputMode="decimal"
                className="text-right tnum"
                onChange={(e) => setCalc((c) => ({ ...c, vatRatePercent: e.target.value }))}
                aria-invalid={Boolean(fields.vatRatePercent)}
              />
              <FieldError>{fields.vatRatePercent}</FieldError>
            </div>
          ) : null}

          <label className="flex items-start gap-2 rounded-md border border-border bg-muted/30 p-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={calc.calculationRuleConfirmed}
              disabled={!canEdit}
              onChange={(e) =>
                setCalc((c) => ({ ...c, calculationRuleConfirmed: e.target.checked }))
              }
            />
            <span>
              I have confirmed this rule with Mobile Tyre Champions and it matches how their
              invoices have always been calculated. Finalisation will be enabled.
            </span>
          </label>
        </CardContent>
        {canEdit ? (
          <CardFooter className="justify-end">
            <Button onClick={() => save('calculation')} loading={saving === 'calculation'}>
              <Save className="h-4 w-4" />
              Save calculation rule
            </Button>
          </CardFooter>
        ) : null}
      </Card>
      ) : null}

      {/* ------------------------------------------------ Company details */}
      {showCompany ? (
      <Card>
        <CardHeader>
          <CardTitle>Company information</CardTitle>
          <CardDescription>
            Pre-filled on every new invoice. A finalised invoice keeps its own copy, so changes
            here never alter an invoice that has already been issued.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {COMPANY_FIELDS.map((field) => (
            <div key={field.name}>
              <Label htmlFor={field.name}>{field.label}</Label>
              <Input
                id={field.name}
                value={values[field.name]}
                onChange={set(field.name)}
                disabled={!canEdit}
                aria-invalid={Boolean(fields[field.name])}
              />
              <FieldError>{fields[field.name]}</FieldError>
            </div>
          ))}
        </CardContent>

        <CardHeader className="pt-0">
          <CardTitle>Footer text</CardTitle>
          <CardDescription>Printed at the foot of every page.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div>
            <Label htmlFor="footerSafetyNotice">Safety notice</Label>
            <Input
              id="footerSafetyNotice"
              value={values.footerSafetyNotice}
              onChange={set('footerSafetyNotice')}
              disabled={!canEdit}
              aria-invalid={Boolean(fields.footerSafetyNotice)}
            />
            <FieldError>{fields.footerSafetyNotice}</FieldError>
          </div>
          <div>
            <Label htmlFor="footerPromoLine">Promotional line</Label>
            <Input
              id="footerPromoLine"
              value={values.footerPromoLine}
              onChange={set('footerPromoLine')}
              disabled={!canEdit}
              aria-invalid={Boolean(fields.footerPromoLine)}
            />
            <FieldError>{fields.footerPromoLine}</FieldError>
          </div>
          <div>
            <Label htmlFor="footerAddressLine">Address line</Label>
            <Input
              id="footerAddressLine"
              value={values.footerAddressLine}
              onChange={set('footerAddressLine')}
              disabled={!canEdit}
              aria-invalid={Boolean(fields.footerAddressLine)}
            />
            <p className="hint">
              Reproduced from the template exactly as supplied, including &ldquo;Hempshire&rdquo;.
              If that should read &ldquo;Hampshire&rdquo;, correct it here — see
              docs/OPEN-QUESTIONS.md.
            </p>
            <FieldError>{fields.footerAddressLine}</FieldError>
          </div>
        </CardContent>
        {canEdit ? (
          <CardFooter className="justify-end">
            <Button onClick={() => save('company')} loading={saving === 'company'}>
              <Save className="h-4 w-4" />
              Save company information
            </Button>
          </CardFooter>
        ) : null}
      </Card>
      ) : null}
    </div>
  );
}
