'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Save, Lock, Plus, X } from 'lucide-react';
import {
  Button, Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter,
  Input, Label, FieldError, Alert, Badge,
} from '@/components/ui';
import { appPath } from '@/lib/base-path';

/**
 * VAT configuration: the registration number, the rates on offer, and which of
 * them a new invoice line starts with.
 *
 * WHAT CHANGING THIS DOES, AND WHAT IT DOES NOT
 *
 * It changes what the NEXT invoice starts from. It does not recalculate a
 * single existing invoice: every line stores the rate it was issued with, so an
 * invoice already sent to a customer keeps its figures whatever happens here.
 * The panel says so, because an administrator about to change a tax rate needs
 * to know whether they are about to rewrite history.
 *
 * WHAT THE RATE LIST IS, NOW THAT INVOICE LINES TAKE ANY PERCENTAGE
 *
 * Suggestions, not a restriction. The VAT box on an invoice line is free text --
 * 17.5%, 12%, 0% and anything else valid can be typed straight in -- and this
 * list is what that box offers as one-click choices. Keeping the rates the
 * business actually charges in it means the common cases are a click and are
 * spelled the same way every time, without ever standing between a user and an
 * unusual rate they genuinely need.
 */
export function VatSettingsForm({
  canEdit,
  initial,
}: {
  canEdit: boolean;
  initial: {
    vatNumber: string;
    defaultVatRatePercent: string;
    vatRatesPercent: string[];
  };
}) {
  const router = useRouter();
  const [vatNumber, setVatNumber] = React.useState(initial.vatNumber);
  const [rates, setRates] = React.useState<string[]>(initial.vatRatesPercent);
  const [defaultRate, setDefaultRate] = React.useState(initial.defaultVatRatePercent);
  const [custom, setCustom] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [banner, setBanner] = React.useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );

  const sorted = React.useMemo(
    () => [...rates].sort((a, b) => Number(a) - Number(b)),
    [rates],
  );

  function addCustom() {
    const value = custom.trim().replace('%', '');
    if (value === '') return;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      setFields({ custom: 'Enter a rate between 0 and 100.' });
      return;
    }
    // Normalised before comparing, so "20", "20.0" and "20.00" are one rate.
    const normalised = String(Math.round(n * 100) / 100);
    setFields({});
    setCustom('');
    if (!rates.includes(normalised)) setRates((r) => [...r, normalised]);
  }

  function removeRate(rate: string) {
    // The default must stay selectable, and a list with nothing in it would
    // leave the editor with no rate to offer at all.
    if (rate === defaultRate || rates.length === 1) return;
    setRates((r) => r.filter((x) => x !== rate));
  }

  async function save() {
    setSaving(true);
    setBanner(null);
    setFields({});
    try {
      const res = await fetch(appPath('/api/settings'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vat: {
            vatNumber,
            defaultVatRatePercent: Number(defaultRate),
            vatRatesPercent: sorted.map(Number),
          },
        }),
      });
      if (res.ok) {
        setBanner({ tone: 'success', text: 'VAT configuration saved. Existing invoices are unchanged.' });
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        fields?: Record<string, string>;
      };
      if (body.fields) {
        // The schema reports under the nested path; strip it for the inputs.
        const mapped: Record<string, string> = {};
        for (const [key, message] of Object.entries(body.fields)) {
          mapped[key.replace(/^vat\./, '')] = message;
        }
        setFields(mapped);
      }
      setBanner({ tone: 'danger', text: body.error ?? 'The VAT configuration was not saved.' });
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-4">
      {banner ? <Alert tone={banner.tone}>{banner.text}</Alert> : null}

      {!canEdit ? (
        <Alert tone="info">
          <span className="flex items-center gap-2">
            <Lock className="h-4 w-4" />
            Only an administrator can change the VAT configuration.
          </span>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>VAT rates</CardTitle>
          <CardDescription>
The default percentage a new invoice line starts at, and the rates offered as
            quick choices. An invoice line accepts any percentage from 0 to 100, typed in
            directly — these are suggestions, not limits. Changing them affects new invoices
            only: every invoice already issued, and every saved draft, keeps the rate recorded
            on each of its lines, and nothing here recalculates one.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <div>
            <Label htmlFor="vatNumber">VAT registration number</Label>
            <Input
              id="vatNumber"
              value={vatNumber}
              onChange={(e) => setVatNumber(e.target.value)}
              disabled={!canEdit}
              placeholder="534278677"
              aria-invalid={Boolean(fields.vatNumber)}
            />
            <FieldError>{fields.vatNumber}</FieldError>
            <p className="mt-1 text-xs text-muted-foreground">
              Printed on every invoice as <span className="font-mono">VAT NO.</span>. A
              VAT-registered UK business must show it. Leave it empty if the business is not
              registered, and the line is omitted.
            </p>
          </div>

          <div>
            <Label>Suggested rates</Label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {sorted.map((rate) => {
                const isDefault = Number(rate) === Number(defaultRate);
                return (
                  <span
                    key={rate}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card py-1 pl-3 pr-1.5 text-sm"
                  >
                    <span className="tnum font-medium">{rate}%</span>
                    {isDefault ? (
                      <Badge tone="info">Default</Badge>
                    ) : canEdit ? (
                      <button
                        type="button"
                        onClick={() => removeRate(rate)}
                        className="flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-destructive"
                        aria-label={`Remove the ${rate}% rate`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </span>
                );
              })}
            </div>
            <FieldError>{fields.vatRatesPercent}</FieldError>

            {canEdit ? (
              <div className="mt-3 flex max-w-xs items-start gap-2">
                <div className="flex-1">
                  <Input
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustom();
                      }
                    }}
                    inputMode="decimal"
                    placeholder="Add a rate, e.g. 12.5"
                    aria-label="Add a VAT rate"
                    aria-invalid={Boolean(fields.custom)}
                  />
                  <FieldError>{fields.custom}</FieldError>
                </div>
                <Button type="button" variant="outline" onClick={addCustom}>
                  <Plus className="h-4 w-4" />
                  Add
                </Button>
              </div>
            ) : null}
          </div>

          <div>
            <Label htmlFor="defaultRate">Default VAT percentage</Label>
            <div className="mt-1 flex max-w-[11rem] items-center gap-2">
              <Input
                id="defaultRate"
                value={defaultRate}
                onChange={(e) => setDefaultRate(e.target.value.replace('%', ''))}
                disabled={!canEdit}
                inputMode="decimal"
                list="mtc-default-vat-rates"
                placeholder="20"
                className="text-right tnum"
                aria-invalid={Boolean(fields.defaultVatRatePercent)}
              />
              <span className="text-sm text-muted-foreground">%</span>
              <datalist id="mtc-default-vat-rates">
                {sorted.map((rate) => (
                  <option key={rate} value={rate} />
                ))}
              </datalist>
            </div>
            <FieldError>{fields.defaultVatRatePercent}</FieldError>
            <p className="mt-1 text-xs text-muted-foreground">
              Every new invoice line starts at this percentage. Whoever raises the invoice can
              type a different rate on any line, and doing so changes that line only.
            </p>
          </div>
        </CardContent>
        {canEdit ? (
          <CardFooter className="justify-end">
            <Button onClick={save} loading={saving}>
              <Save className="h-4 w-4" />
              Save changes
            </Button>
          </CardFooter>
        ) : null}
      </Card>
    </div>
  );
}
