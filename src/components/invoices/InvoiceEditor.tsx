'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Plus, Trash2, ChevronUp, ChevronDown, Save, Eye, CheckCircle2, Pencil, AlertTriangle,
} from 'lucide-react';
import {
  Button, Card, CardHeader, CardTitle, CardDescription, CardContent, Input, Textarea,
  Label, FieldError, Alert, Dialog, Badge,
} from '@/components/ui';
import { InvoicePreview } from './InvoicePreview';
import { formatGBP } from '@/lib/money';
import type { CompanyDetails, InvoiceRenderModel } from '@/features/invoice/types';
import type { CalculationRule } from '@/features/calculations/engine';

export interface EditorItem {
  key: string;
  partNumber: string;
  description: string;
  quantity: string;
  price: string;
  grossOverride: string;
}

export interface EditorInitial {
  invoiceId: string | null;
  invoiceNumber: number | null;
  nextInvoiceNumber: number;
  status: 'draft' | 'finalised' | 'void';
  invoiceDate: string;
  vehicle: { registrationNumber: string; vehicleModel: string; colour: string };
  customer: { name: string; address: string };
  items: EditorItem[];
  amountPaid: string;
  company: CompanyDetails;
  rule: CalculationRule;
  /** False while the VALUE/Gross rule is unconfirmed, which blocks issuing. */
  ruleConfirmed: boolean;
}

interface Totals {
  items: Array<{ valuePence: number; grossPence: number; pricePence: number; quantity: string }>;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  totalValuePence: number;
  totalTaxPence: number;
}

let keyCounter = 0;
const newKey = () => `row-${Date.now()}-${keyCounter++}`;

export function emptyItem(): EditorItem {
  return { key: newKey(), partNumber: '', description: '', quantity: '', price: '', grossOverride: '' };
}

export function InvoiceEditor({ initial }: { initial: EditorInitial }) {
  const router = useRouter();

  const [invoiceId, setInvoiceId] = React.useState(initial.invoiceId);
  const [invoiceDate, setInvoiceDate] = React.useState(initial.invoiceDate);
  const [vehicle, setVehicle] = React.useState(initial.vehicle);
  const [customer, setCustomer] = React.useState(initial.customer);
  const [items, setItems] = React.useState<EditorItem[]>(
    initial.items.length ? initial.items : [emptyItem()],
  );
  const [amountPaid, setAmountPaid] = React.useState(initial.amountPaid);

  const [totals, setTotals] = React.useState<Totals | null>(null);
  const [calcError, setCalcError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [banner, setBanner] = React.useState<{ tone: 'danger' | 'success'; text: string } | null>(null);

  const [mode, setMode] = React.useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = React.useState(false);
  const [finalising, setFinalising] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [allowOverpayment, setAllowOverpayment] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);

  const grossIsManual = initial.rule.grossIsManual;

  const payload = React.useMemo(
    () => ({
      invoiceDate,
      vehicle,
      customer,
      items: items.map((i) => ({
        partNumber: i.partNumber,
        description: i.description,
        quantity: i.quantity,
        price: i.price,
        ...(grossIsManual ? { grossOverride: i.grossOverride } : {}),
      })),
      amountPaid,
    }),
    [invoiceDate, vehicle, customer, items, amountPaid, grossIsManual],
  );

  // --- Live figures -------------------------------------------------------
  // Calculated on the server so the preview can only ever show numbers the
  // issuing engine would produce.
  React.useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/invoices/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setCalcError(data.error ?? 'Could not calculate the invoice totals.');
          return;
        }
        setCalcError(null);
        setTotals(data);
      } catch {
        if (!cancelled) setCalcError('Could not reach the server to calculate totals.');
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [payload]);

  // Warn before losing unsaved work.
  React.useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const touch = () => setDirty(true);

  // --- Item operations ----------------------------------------------------

  const updateItem = (key: string, patch: Partial<EditorItem>) => {
    setItems((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    touch();
  };
  const addItem = () => {
    setItems((rows) => [...rows, emptyItem()]);
    touch();
  };
  const removeItem = (key: string) => {
    setItems((rows) => (rows.length === 1 ? [emptyItem()] : rows.filter((r) => r.key !== key)));
    touch();
  };
  const moveItem = (index: number, direction: -1 | 1) => {
    setItems((rows) => {
      const target = index + direction;
      if (target < 0 || target >= rows.length) return rows;
      const next = [...rows];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
    touch();
  };

  // --- Render model for the preview --------------------------------------

  const previewModel: InvoiceRenderModel = React.useMemo(
    () => ({
      invoiceNumber: initial.invoiceNumber,
      invoiceDateISO: `${invoiceDate}T00:00:00.000Z`,
      company: initial.company,
      vehicle,
      customer,
      items: (totals?.items ?? []).map((calculated, i) => ({
        partNumber: items[i]?.partNumber ?? '',
        description: items[i]?.description ?? '',
        quantity: calculated.quantity,
        pricePence: calculated.pricePence,
        valuePence: calculated.valuePence,
        grossPence: calculated.grossPence,
      })),
      totalAmountPence: totals?.totalAmountPence ?? 0,
      amountPaidPence: totals?.amountPaidPence ?? 0,
      balanceDuePence: totals?.balanceDuePence ?? 0,
      status: initial.status,
      calculationRuleId: initial.rule.id,
    }),
    [initial, invoiceDate, vehicle, customer, items, totals],
  );

  // --- Persistence --------------------------------------------------------

  async function saveDraft(): Promise<string | null> {
    setSaving(true);
    setBanner(null);
    setFields({});
    try {
      const url = invoiceId ? `/api/invoices/${invoiceId}` : '/api/invoices';
      const res = await fetch(url, {
        method: invoiceId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBanner({ tone: 'danger', text: data.error ?? 'Could not save the draft.' });
        setFields(data.fields ?? {});
        return null;
      }
      const id = data.id as string;
      setInvoiceId(id);
      setDirty(false);
      setBanner({ tone: 'success', text: 'Draft saved.' });
      if (!invoiceId) window.history.replaceState(null, '', `/dashboard/invoices/${id}/edit`);
      router.refresh();
      return id;
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function finalise() {
    setFinalising(true);
    setBanner(null);
    setFields({});
    try {
      // Always persist first, so the invoice that gets issued is exactly the
      // one on screen -- never a stale copy from an earlier save.
      const id = await saveDraft();
      if (!id) return;

      const res = await fetch(`/api/invoices/${id}/finalise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, confirmed: true, allowOverpayment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setConfirmOpen(false);
        setBanner({ tone: 'danger', text: data.error ?? 'Could not finalise the invoice.' });
        setFields(data.fields ?? {});
        return;
      }
      setDirty(false);
      router.push(`/dashboard/invoices/${id}?finalised=1`);
      router.refresh();
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setFinalising(false);
    }
  }

  const overpaid =
    totals !== null && totals.amountPaidPence > totals.totalAmountPence && totals.totalAmountPence >= 0;

  /**
   * Why finalisation is not available yet, in the user's words.
   *
   * These mirror the rules the server enforces in invoiceFinaliseSchema and
   * finaliseInvoice(). The server stays authoritative -- this list exists so the
   * button can say what is missing instead of being mysteriously grey. If the
   * two ever drift, the server wins and its error appears in the banner.
   */
  const blockers = React.useMemo(() => {
    const reasons: string[] = [];

    if (!initial.ruleConfirmed) {
      reasons.push(
        'The VALUE / Gross calculation rule has not been confirmed with the business.',
      );
    }
    if (calcError) reasons.push('The figures could not be calculated.');
    if (!invoiceDate.trim()) reasons.push('Enter the invoice date.');
    if (!customer.name.trim()) reasons.push('Enter the customer name.');
    if (!customer.address.trim()) reasons.push('Enter the customer address.');
    if (!vehicle.registrationNumber.trim()) reasons.push('Enter the vehicle registration number.');

    const usable = items.filter(
      (i) => i.partNumber.trim() !== '' || i.description.trim() !== '',
    );
    if (usable.length === 0) {
      reasons.push('Add at least one line with a part number or a description.');
    } else if (usable.length !== items.length) {
      reasons.push('Every line needs a part number or a description — remove any blank rows.');
    }

    const badQuantity = items.some(
      (i) =>
        (i.partNumber.trim() || i.description.trim()) &&
        (i.quantity.trim() === '' || Number(i.quantity) < 0 || Number.isNaN(Number(i.quantity))),
    );
    if (badQuantity) reasons.push('Every line needs a quantity of zero or more.');

    const badPrice = items.some(
      (i) =>
        (i.partNumber.trim() || i.description.trim()) &&
        (i.price.trim() === '' || Number(i.price) < 0 || Number.isNaN(Number(i.price))),
    );
    if (badPrice) reasons.push('Every line needs a price of zero or more.');

    if (amountPaid.trim() !== '' && (Number.isNaN(Number(amountPaid)) || Number(amountPaid) < 0)) {
      reasons.push('Amount paid must be zero or more.');
    }

    return reasons;
  }, [
    initial.ruleConfirmed,
    calcError,
    invoiceDate,
    customer,
    vehicle.registrationNumber,
    items,
    amountPaid,
  ]);

  // Overpayment does not block the button: it is allowed, with an explicit tick
  // in the confirmation dialog, because a customer genuinely can pay too much.
  const canFinalise = blockers.length === 0 && totals !== null;

  // --- UI -----------------------------------------------------------------

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            {initial.invoiceId ? 'Edit draft invoice' : 'Create invoice'}
          </h1>
          <p className="text-sm text-muted-foreground">
            This draft will be issued as{' '}
            <span className="font-medium tnum">#{initial.nextInvoiceNumber}</span> when finalised.
            Numbers are allocated at finalisation, never before.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={mode === 'preview' ? 'default' : 'outline'}
            onClick={() => setMode(mode === 'preview' ? 'edit' : 'preview')}
          >
            {mode === 'preview' ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            {mode === 'preview' ? 'Back to editor' : 'Preview Invoice'}
          </Button>
          <Button variant="outline" onClick={saveDraft} loading={saving}>
            <Save className="h-4 w-4" />
            Save as Draft
          </Button>
          <Button
            onClick={() => setConfirmOpen(true)}
            disabled={!canFinalise}
            title={canFinalise ? undefined : blockers.join(' ')}
          >
            <CheckCircle2 className="h-4 w-4" />
            Finalise Invoice
          </Button>
        </div>
      </div>

      {banner ? (
        <Alert tone={banner.tone} className="mb-4">
          {banner.text}
        </Alert>
      ) : null}
      {calcError ? (
        <Alert tone="danger" className="mb-4">
          {calcError}
        </Alert>
      ) : null}
      {blockers.length > 0 ? (
        <Alert
          tone="warning"
          className="mb-4"
          title={
            initial.ruleConfirmed
              ? 'Not ready to issue yet'
              : 'Finalisation is paused'
          }
        >
          {initial.ruleConfirmed
            ? 'This invoice can be saved as a draft now. To issue it:'
            : 'This invoice can be saved as a draft but not issued:'}
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
            {blockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {mode === 'preview' ? (
        <Card className="min-w-0 p-3 sm:p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <CardTitle>Invoice preview</CardTitle>
              <CardDescription>
                Exactly what the PDF will contain — same template, same figures.
              </CardDescription>
            </div>
            <Badge tone="info">A4 portrait</Badge>
          </div>
          <div className="min-w-0 rounded-md bg-muted/40 p-2 sm:p-3">
            <InvoicePreview model={previewModel} />
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {/* SECTION A + C + D */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>Invoice information</CardTitle>
                <CardDescription>Section A</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div>
                  <Label htmlFor="invoiceNumber">Invoice number</Label>
                  <Input
                    id="invoiceNumber"
                    value={initial.invoiceNumber ? `#${initial.invoiceNumber}` : `#${initial.nextInvoiceNumber} (on finalising)`}
                    readOnly
                    disabled
                    className="tnum"
                  />
                  <p className="hint">Allocated automatically and sequentially.</p>
                </div>
                <div>
                  <Label htmlFor="invoiceDate">Invoice date</Label>
                  <Input
                    id="invoiceDate"
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => {
                      setInvoiceDate(e.target.value);
                      touch();
                    }}
                    aria-invalid={Boolean(fields.invoiceDate)}
                  />
                  <FieldError>{fields.invoiceDate}</FieldError>
                </div>
                <div>
                  <Label>Status</Label>
                  <div className="pt-1">
                    <Badge tone={initial.status === 'draft' ? 'neutral' : 'success'}>
                      {initial.status === 'draft' ? 'Draft' : 'Finalised'}
                    </Badge>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Vehicle information</CardTitle>
                <CardDescription>Section C</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div>
                  <Label htmlFor="reg">Registration number</Label>
                  <Input
                    id="reg"
                    value={vehicle.registrationNumber}
                    onChange={(e) => {
                      setVehicle({ ...vehicle, registrationNumber: e.target.value.toUpperCase() });
                      touch();
                    }}
                    className="uppercase"
                    aria-invalid={Boolean(fields['vehicle.registrationNumber'])}
                  />
                  <FieldError>{fields['vehicle.registrationNumber']}</FieldError>
                </div>
                <div>
                  <Label htmlFor="model">Vehicle model</Label>
                  <Input
                    id="model"
                    value={vehicle.vehicleModel}
                    onChange={(e) => {
                      setVehicle({ ...vehicle, vehicleModel: e.target.value });
                      touch();
                    }}
                  />
                </div>
                <div>
                  <Label htmlFor="colour">Colour</Label>
                  <Input
                    id="colour"
                    value={vehicle.colour}
                    onChange={(e) => {
                      setVehicle({ ...vehicle, colour: e.target.value });
                      touch();
                    }}
                  />
                  <p className="hint">Printed under the template&apos;s &ldquo;COLOR&rdquo; label.</p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Deliver to</CardTitle>
                <CardDescription>Section D</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div>
                  <Label htmlFor="custName">Customer name</Label>
                  <Input
                    id="custName"
                    value={customer.name}
                    onChange={(e) => {
                      setCustomer({ ...customer, name: e.target.value });
                      touch();
                    }}
                    aria-invalid={Boolean(fields['customer.name'])}
                  />
                  <FieldError>{fields['customer.name']}</FieldError>
                </div>
                <div>
                  <Label htmlFor="custAddr">Customer address</Label>
                  <Textarea
                    id="custAddr"
                    rows={4}
                    value={customer.address}
                    onChange={(e) => {
                      setCustomer({ ...customer, address: e.target.value });
                      touch();
                    }}
                    aria-invalid={Boolean(fields['customer.address'])}
                  />
                  <p className="hint">Multiple lines are kept as typed.</p>
                  <FieldError>{fields['customer.address']}</FieldError>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* SECTION E — items */}
          <Card>
            <CardHeader className="flex-row items-start justify-between">
              <div>
                <CardTitle>Invoice items</CardTitle>
                <CardDescription>
                  Section E — VALUE is quantity x price. {initial.rule.label}.
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={addItem}>
                <Plus className="h-4 w-4" />
                Add row
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {/* Cards: below md. Same state, same handlers, usable one-handed. */}
              <ul className="divide-y divide-border border-y border-border md:hidden">
                {items.map((item, index) => {
                  const calc = totals?.items?.[index];
                  return (
                    <li key={item.key} className="px-3 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          Line {index + 1}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => moveItem(index, -1)}
                            disabled={index === 0}
                            className="rounded p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-30"
                            aria-label={`Move line ${index + 1} up`}
                          >
                            <ChevronUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveItem(index, 1)}
                            disabled={index === items.length - 1}
                            className="rounded p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-30"
                            aria-label={`Move line ${index + 1} down`}
                          >
                            <ChevronDown className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeItem(item.key)}
                            className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                            aria-label={`Remove line ${index + 1}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-2 grid gap-2">
                        <div>
                          <Label htmlFor={`m-part-${item.key}`} className="text-xs">
                            Part number
                          </Label>
                          <Input
                            id={`m-part-${item.key}`}
                            value={item.partNumber}
                            onChange={(e) => updateItem(item.key, { partNumber: e.target.value })}
                          />
                        </div>
                        <div>
                          <Label htmlFor={`m-desc-${item.key}`} className="text-xs">
                            Description
                          </Label>
                          <Input
                            id={`m-desc-${item.key}`}
                            value={item.description}
                            onChange={(e) => updateItem(item.key, { description: e.target.value })}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <Label htmlFor={`m-qty-${item.key}`} className="text-xs">
                              Quantity
                            </Label>
                            <Input
                              id={`m-qty-${item.key}`}
                              value={item.quantity}
                              onChange={(e) => updateItem(item.key, { quantity: e.target.value })}
                              inputMode="decimal"
                              className="text-right tnum"
                              placeholder="0"
                              aria-invalid={Boolean(fields[`items.${index}.quantity`])}
                            />
                            <FieldError>{fields[`items.${index}.quantity`]}</FieldError>
                          </div>
                          <div>
                            <Label htmlFor={`m-price-${item.key}`} className="text-xs">
                              Price (£)
                            </Label>
                            <Input
                              id={`m-price-${item.key}`}
                              value={item.price}
                              onChange={(e) => updateItem(item.key, { price: e.target.value })}
                              inputMode="decimal"
                              className="text-right tnum"
                              placeholder="0.00"
                              aria-invalid={Boolean(fields[`items.${index}.price`])}
                            />
                            <FieldError>{fields[`items.${index}.price`]}</FieldError>
                          </div>
                        </div>
                      </div>

                      <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
                        <div>
                          <dt className="text-muted-foreground">Value</dt>
                          <dd className="mt-0.5 tnum">{calc ? formatGBP(calc.valuePence) : '—'}</dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">Gross</dt>
                          <dd className="mt-0.5 font-medium tnum">
                            {grossIsManual ? (
                              <Input
                                value={item.grossOverride}
                                onChange={(e) =>
                                  updateItem(item.key, { grossOverride: e.target.value })
                                }
                                inputMode="decimal"
                                className="mt-0.5 text-right tnum"
                                placeholder="0.00"
                                aria-label={`Gross for line ${index + 1}`}
                              />
                            ) : calc ? (
                              formatGBP(calc.grossPence)
                            ) : (
                              '—'
                            )}
                          </dd>
                        </div>
                      </dl>
                    </li>
                  );
                })}
              </ul>

              {/* Table: md and up. */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[840px] text-sm">
                  <thead className="border-y border-border bg-muted/50">
                    <tr>
                      <th className="w-10 px-2 py-2" />
                      <th className="px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">Part number</th>
                      <th className="px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">Description</th>
                      <th className="w-24 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Quantity</th>
                      <th className="w-28 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Price</th>
                      <th className="w-28 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Value</th>
                      <th className="w-28 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Gross</th>
                      <th className="w-20 px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {items.map((item, index) => {
                      const calc = totals?.items?.[index];
                      return (
                        <tr key={item.key} className="align-top">
                          <td className="px-2 py-2 text-xs text-muted-foreground tnum">{index + 1}</td>
                          <td className="px-2 py-2">
                            <Input
                              value={item.partNumber}
                              onChange={(e) => updateItem(item.key, { partNumber: e.target.value })}
                              aria-label={`Part number for line ${index + 1}`}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <Input
                              value={item.description}
                              onChange={(e) => updateItem(item.key, { description: e.target.value })}
                              aria-label={`Description for line ${index + 1}`}
                            />
                          </td>
                          <td className="px-2 py-2">
                            <Input
                              value={item.quantity}
                              onChange={(e) => updateItem(item.key, { quantity: e.target.value })}
                              inputMode="decimal"
                              className="text-right tnum"
                              placeholder="0"
                              aria-label={`Quantity for line ${index + 1}`}
                              aria-invalid={Boolean(fields[`items.${index}.quantity`])}
                            />
                            <FieldError>{fields[`items.${index}.quantity`]}</FieldError>
                          </td>
                          <td className="px-2 py-2">
                            <Input
                              value={item.price}
                              onChange={(e) => updateItem(item.key, { price: e.target.value })}
                              inputMode="decimal"
                              className="text-right tnum"
                              placeholder="0.00"
                              aria-label={`Price for line ${index + 1}`}
                              aria-invalid={Boolean(fields[`items.${index}.price`])}
                            />
                            <FieldError>{fields[`items.${index}.price`]}</FieldError>
                          </td>
                          <td className="px-2 py-3 text-right tnum text-muted-foreground">
                            {calc ? formatGBP(calc.valuePence) : '—'}
                          </td>
                          <td className="px-2 py-2 text-right tnum">
                            {grossIsManual ? (
                              <Input
                                value={item.grossOverride}
                                onChange={(e) => updateItem(item.key, { grossOverride: e.target.value })}
                                inputMode="decimal"
                                className="text-right tnum"
                                placeholder="0.00"
                                aria-label={`Gross for line ${index + 1}`}
                              />
                            ) : (
                              <span className="inline-block py-1.5 font-medium">
                                {calc ? formatGBP(calc.grossPence) : '—'}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2">
                            <div className="flex items-center justify-end gap-0.5">
                              <button type="button" onClick={() => moveItem(index, -1)} disabled={index === 0}
                                className="rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-30"
                                aria-label={`Move line ${index + 1} up`}>
                                <ChevronUp className="h-4 w-4" />
                              </button>
                              <button type="button" onClick={() => moveItem(index, 1)} disabled={index === items.length - 1}
                                className="rounded p-1 text-muted-foreground hover:bg-muted disabled:opacity-30"
                                aria-label={`Move line ${index + 1} down`}>
                                <ChevronDown className="h-4 w-4" />
                              </button>
                              <button type="button" onClick={() => removeItem(item.key)}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                                aria-label={`Remove line ${index + 1}`}>
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {fields.items ? (
                <div className="px-4 py-3">
                  <FieldError>{fields.items}</FieldError>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* SECTION F — payment */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Payment information</CardTitle>
                <CardDescription>Section F</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="amountPaid">Amount paid (£)</Label>
                  <Input
                    id="amountPaid"
                    value={amountPaid}
                    onChange={(e) => {
                      setAmountPaid(e.target.value);
                      touch();
                    }}
                    inputMode="decimal"
                    className="text-right tnum"
                    placeholder="0.00"
                    aria-invalid={Boolean(fields.amountPaid)}
                  />
                  <FieldError>{fields.amountPaid}</FieldError>
                  {overpaid ? (
                    <Alert tone="warning" className="mt-2">
                      <span className="flex items-start gap-2">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        Amount paid is more than the total. You will be asked to confirm the
                        overpayment when finalising.
                      </span>
                    </Alert>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Totals</CardTitle>
                <CardDescription>Calculated on the server</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Total amount</span>
                  <span className="font-semibold tnum">{formatGBP(totals?.totalAmountPence ?? 0)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Amount paid</span>
                  <span className="tnum">{formatGBP(totals?.amountPaidPence ?? 0)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-border pt-2">
                  <span className="font-medium">Balance due</span>
                  <span className="font-semibold tnum">{formatGBP(totals?.balanceDuePence ?? 0)}</span>
                </div>
                {totals && totals.totalTaxPence !== 0 ? (
                  <p className="pt-1 text-xs text-muted-foreground">
                    Includes {formatGBP(totals.totalTaxPence)} VAT on a net value of{' '}
                    {formatGBP(totals.totalValuePence)}.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Finalise this invoice?"
        description="Finalising allocates a permanent invoice number, generates the PDF and stores it. A finalised invoice cannot be edited — it can only be voided and reissued."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={finalising}>
              Cancel
            </Button>
            <Button onClick={finalise} loading={finalising} disabled={overpaid && !allowOverpayment}>
              Finalise and generate PDF
            </Button>
          </>
        }
      >
        <dl className="space-y-1.5 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Invoice number</dt>
            <dd className="font-medium tnum">#{initial.nextInvoiceNumber}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Customer</dt>
            <dd className="font-medium">{customer.name || '—'}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Registration</dt>
            <dd className="font-medium uppercase">{vehicle.registrationNumber || '—'}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Lines</dt>
            <dd className="font-medium tnum">{items.length}</dd>
          </div>
          <div className="flex justify-between border-t border-border pt-1.5">
            <dt className="text-muted-foreground">Total amount</dt>
            <dd className="font-semibold tnum">{formatGBP(totals?.totalAmountPence ?? 0)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Amount paid</dt>
            <dd className="tnum">{formatGBP(totals?.amountPaidPence ?? 0)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Balance due</dt>
            <dd className="font-semibold tnum">{formatGBP(totals?.balanceDuePence ?? 0)}</dd>
          </div>
        </dl>

        {overpaid ? (
          <label className="mt-4 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <input
              type="checkbox"
              checked={allowOverpayment}
              onChange={(e) => setAllowOverpayment(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I confirm the customer has paid more than the invoice total, and this overpayment is
              intentional.
            </span>
          </label>
        ) : null}
      </Dialog>
    </div>
  );
}
