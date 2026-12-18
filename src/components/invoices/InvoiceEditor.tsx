'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Plus, Trash2, ChevronUp, ChevronDown, Save, Eye, CheckCircle2, Pencil, AlertTriangle, ArrowLeft,
} from 'lucide-react';
import {
  Button, Card, CardHeader, CardTitle, CardDescription, CardContent, Input, Textarea,
  Label, FieldError, Alert, Dialog, Badge, Select,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { InvoicePreview } from './InvoicePreview';
import {
  CustomerPicker,
  type PickedCustomer,
  type PickedVehicle,
  type PickerValue,
} from './CustomerPicker';
import { formatGBP } from '@/lib/money';
import type { CompanyDetails, InvoiceRenderModel } from '@/features/invoice/types';
import type { CalculationRule } from '@/features/calculations/engine';
import { appPath } from '@/lib/base-path';
import { describeFieldErrors } from './field-labels';
import { isOptionalEmailValid } from '@/lib/validation';

export interface EditorItem {
  key: string;
  partNumber: string;
  description: string;
  quantity: string;
  price: string;
  grossOverride: string;
  /**
   * This line's VAT rate as a percentage string, e.g. "20" or "0".
   *
   * A string, not a number, because it is what a <select> holds and what the
   * user sees; it is converted to integer basis points once, at the API edge.
   * Empty means "use the invoice default".
   */
  vatRatePercent: string;
}

export interface EditorInitial {
  invoiceId: string | null;
  invoiceNumber: number | null;
  nextInvoiceNumber: number;
  /**
   * The number this draft would be issued as if it were finalised now, e.g.
   * '15-12-26-1035'.
   *
   * A preview, computed on the server and shown as one. The sequence is not
   * reserved by looking at it, and the date part is fixed at the moment of
   * finalisation -- so a draft left open overnight is issued under the new
   * day, which is why nothing here is stored or relied upon.
   */
  nextInvoiceNumberLabel: string;
  /** What a reopened draft's own number prints as. Null for every draft. */
  invoiceNumberLabel: string | null;
  status: 'draft' | 'finalised' | 'void';
  invoiceDate: string;
  vehicle: { registrationNumber: string; vehicleModel: string; colour: string };
  customer: { name: string; address: string; email: string };
  /**
   * The saved customer and vehicle this invoice was prepared from, when one was
   * chosen. Restored when a draft is reopened, so the selection survives a save
   * rather than silently reverting to freehand.
   */
  link?: PickerValue;
  items: EditorItem[];
  amountPaid: string;
  company: CompanyDetails;
  rule: CalculationRule;
  /** False while the VALUE/Gross rule is unconfirmed, which blocks issuing. */
  ruleConfirmed: boolean;
  /**
   * The VAT rates offered on each line, and which one a new line starts with,
   * both as percentage strings. Supplied by the server from Settings, so the
   * dropdown can never offer a rate the business has not configured.
   */
  vatRatesPercent: string[];
  defaultVatRatePercent: string;
  /** Safe internal path to navigate back to on Save & Return (e.g. /dashboard/history). */
  returnTo?: string;
}

interface Totals {
  items: Array<{
    valuePence: number;
    grossPence: number;
    pricePence: number;
    quantity: string;
    vatRateBasisPoints: number;
    vatPence: number;
  }>;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  totalValuePence: number;
  totalTaxPence: number;
  totalVatPence: number;
  vatRateBasisPoints: number;
}

let keyCounter = 0;
const newKey = () => `row-${Date.now()}-${keyCounter++}`;

export function emptyItem(defaultVatRatePercent?: string): EditorItem {
  return {
    key: newKey(),
    partNumber: '',
    description: '',
    quantity: '',
    price: '',
    grossOverride: '',
    // Pre-filled with the configured default, so the common case needs no
    // thought and the uncommon one is a visible change rather than a blank.
    vatRatePercent: defaultVatRatePercent ?? '',
  };
}

/**
 * One line of the Totals box: a label, an optional qualifier, and a figure.
 *
 * `value` may be undefined while the first server response is outstanding, and
 * that shows as an em dash rather than as £0.00 -- a zero the server has not
 * said yet is a figure the user can act on, and this one has not been said.
 */
/**
 * The header height shared by the three cards in the first row.
 *
 * Their descriptions are not all one line -- "Section A" is, "Optional. Reuse a
 * saved customer and vehicle instead of retyping them." is not -- so without
 * this the first input of one card sat a line lower than the first input of the
 * one beside it. 5.5rem is the two-line header measured: a 20px title, a 4px
 * gap, two 16px lines and the 16px padding above and below.
 *
 * Only from md, which is where the cards are first side by side; stacked, the
 * extra height would be nothing but a gap.
 */
const ROW_HEADER = 'md:min-h-[5.5rem]';

function Figure({
  label,
  hint,
  value,
  strong,
  muted,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={muted ? 'text-xs text-muted-foreground' : 'text-muted-foreground'}>
        {strong ? <span className="font-medium text-foreground">{label}</span> : label}
        {hint ? <span className="ml-1 text-xs text-muted-foreground">({hint})</span> : null}
      </dt>
      <dd
        className={
          strong
            ? 'shrink-0 font-semibold tnum'
            : muted
              ? 'shrink-0 text-xs text-muted-foreground tnum'
              : 'shrink-0 tnum'
        }
      >
        {value === undefined ? '—' : formatGBP(value)}
      </dd>
    </div>
  );
}

export function InvoiceEditor({ initial }: { initial: EditorInitial }) {
  const router = useRouter();

  const [invoiceId, setInvoiceId] = React.useState(initial.invoiceId);
  const [invoiceDate, setInvoiceDate] = React.useState(initial.invoiceDate);
  const [vehicle, setVehicle] = React.useState(initial.vehicle);
  const [customer, setCustomer] = React.useState(initial.customer);
  const [link, setLink] = React.useState<PickerValue>(
    initial.link ?? { customerId: null, vehicleId: null, customerName: '' },
  );
  const [items, setItems] = React.useState<EditorItem[]>(
    /**
     * The first row gets the configured VAT rate, exactly like every row added
     * after it.
     *
     * It used to be `emptyItem()` with no argument, so on a new invoice under a
     * per-line VAT rule the first line started blank while rows 2, 3 and 4 came
     * pre-filled at the configured rate. A blank rate is not merely untidy: it
     * is a finalisation blocker ("Every line needs a VAT rate between 0 and
     * 100"), so the Finalise Invoice button stayed disabled on a
     * single-line invoice until the user noticed the one empty cell. On a
     * non-VAT rule there is no VAT column and the value is unused either way.
     */
    initial.items.length ? initial.items : [emptyItem(initial.defaultVatRatePercent)],
  );
  /**
   * The payment received, as typed. VAT-inclusive already: it is the money the
   * customer handed over, so nothing here applies a rate to it or derives one
   * from it. It is sent to the server and subtracted from the total, and that
   * is the whole of its part in the arithmetic.
   */
  const [amountPaid, setAmountPaid] = React.useState(initial.amountPaid);

  const [totals, setTotals] = React.useState<Totals | null>(null);
  const [calcError, setCalcError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [banner, setBanner] = React.useState<{ tone: 'danger' | 'success'; text: string } | null>(null);

  /**
   * Whether the employee has left the e-mail box at least once.
   *
   * The inline error waits for that. Complaining from the first keystroke means
   * telling somebody their address is wrong while they are still typing it,
   * which is noise; complaining once they have moved on is help.
   */
  const [emailBlurred, setEmailBlurred] = React.useState(false);

  const [mode, setMode] = React.useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = React.useState(false);
  const [finalising, setFinalising] = React.useState(false);
  const submitLockRef = React.useRef(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [allowOverpayment, setAllowOverpayment] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);

  const grossIsManual = initial.rule.grossIsManual;

  /**
   * Whether this invoice charges VAT, from the rule in force for it. The editor
   * shows a VAT column exactly when the issued PDF will have one, and sends a
   * per-line rate only when the rule reads it.
   */
  const showsVat = initial.rule.usesVatRate;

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
        // Only sent for a rule that uses it. Under a non-VAT rule the field
        // would be ignored by the engine anyway, and leaving it out keeps the
        // request an honest description of what the invoice is.
        ...(showsVat ? { vatRateBasisPoints: i.vatRatePercent } : {}),
      })),
      // Sent as typed, with no rate beside it. The server subtracts it from
      // the total; it is never an input to a VAT calculation.
      amountPaid,
      // Where the details above were copied from, if anywhere. Sent beside
      // them, never instead of them.
      customerId: link.customerId,
      vehicleId: link.vehicleId,
    }),
    [invoiceDate, vehicle, customer, items, amountPaid, grossIsManual, showsVat, link],
  );

  /**
   * Is the e-mail box holding something that is not an address?
   *
   * Empty is fine -- an invoice may be issued with no e-mail, and then nothing
   * is sent. This is only about a non-empty value that is not an address yet,
   * which is what every address looks like while it is being typed.
   */
  const emailIncomplete = !isOptionalEmailValid(customer.email);

  /**
   * What to say beside the field, and when.
   *
   * Shown once the box has been left, or as soon as the server has named the
   * field -- so a draft save that is refused highlights it immediately rather
   * than waiting for another blur. It disappears the moment the value becomes
   * an address, or is cleared.
   */
  const emailMessage = emailIncomplete
    ? 'Enter a valid email address, for example name@example.com.'
    : null;
  const showEmailError = Boolean(emailMessage) && (emailBlurred || Boolean(fields['customer.email']));

  /**
   * The payload used for the live total, which is NOT the one that gets saved.
   *
   * The figures are calculated on the server, so the editor posts the form
   * after every keystroke. `invoiceDraftSchema` validates the whole draft,
   * e-mail included -- and `computeInvoiceFigures` reads only `items` and
   * `amountPaid`. Nothing about the customer's e-mail can move a single penny.
   *
   * So a half-typed address used to stop the totals dead. Typing
   * "someone@example.com" posts "s", "so", "som" ... and every one of those is
   * correctly refused as an invalid e-mail, with a 422, until the domain is
   * finished. The employee sees the invoice refuse to add up while they type a
   * field that has nothing to do with the arithmetic, and the browser console
   * fills with failures. That is the production fault, and it is a fault in
   * WHAT IS ASKED, not in the answer.
   *
   * The fix is to stop asking. While the box holds something that is not yet an
   * address, the calculation is asked without it, so the totals stay live and
   * correct. The value the employee typed is untouched: `payload` above still
   * carries it verbatim, so saving or finalising sends the real thing and the
   * server validates it in full, exactly as strictly as before. Meanwhile the
   * editor says what is wrong next to the field itself.
   */
  const calcPayload = React.useMemo(
    () => (emailIncomplete ? { ...payload, customer: { ...payload.customer, email: '' } } : payload),
    [payload, emailIncomplete],
  );

  // --- Live figures -------------------------------------------------------
  // Calculated on the server so the preview can only ever show numbers the
  // issuing engine would produce.
  React.useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(appPath('/api/invoices/calculate'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(calcPayload),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          /**
           * Say WHICH field the server rejected.
           *
           * A 422 from this endpoint answers 'Please correct the highlighted
           * fields.' with a `fields` map naming each one -- and this handler
           * used to show only that sentence while discarding the map, so a
           * rejected value looked like an unexplained failure to calculate and
           * the only way to find the cause was the Network tab. The field
           * messages are not highlighted per-input here, because this runs on
           * every keystroke and a half-typed number would flash errors
           * underneath the fields; they are named in the one banner instead,
           * by the labels the user can actually see on screen rather than by
           * their path in the payload.
           */
          const detail = describeFieldErrors(data.fields as Record<string, string> | undefined);
          setCalcError(detail || data.error || 'Could not calculate the invoice totals.');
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
  }, [calcPayload]);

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

  /**
   * Picking a saved customer copies their details onto this invoice.
   *
   * It copies and does not bind: every field stays editable afterwards, and a
   * correction made here never travels back to the saved record. The address is
   * only written when the record actually has one, so choosing a customer whose
   * address was never filled in cannot wipe an address already typed on the
   * invoice.
   *
   * Any vehicle already chosen is dropped, because it belonged to the previous
   * customer. The registration, model and colour already typed are deliberately
   * left alone -- they describe the van the work was done on, and the user may
   * well have typed them before reaching for the customer list.
   */
  function pickCustomer(picked: PickedCustomer) {
    setCustomer({
      name: picked.name || customer.name,
      address: picked.address || customer.address,
      // Same rule as the address: only written when the record actually has
      // one, so picking a customer with no e-mail cannot wipe an address
      // already typed on this invoice -- and, because the presence of an
      // e-mail is what triggers automatic delivery, cannot silently stop an
      // invoice being sent either.
      email: picked.email || customer.email,
    });
    setLink({ customerId: picked.id, vehicleId: null, customerName: picked.name });
    touch();
  }

  function pickVehicle(picked: PickedVehicle) {
    setVehicle({
      registrationNumber: picked.registrationNumber || vehicle.registrationNumber,
      vehicleModel: picked.vehicleModel || vehicle.vehicleModel,
      colour: picked.colour || vehicle.colour,
    });
    setLink((prev) => ({ ...prev, vehicleId: picked.id }));
    touch();
  }

  /**
   * Unlink, without erasing anything.
   *
   * The details stay on the invoice exactly as they are; only the record they
   * came from is forgotten. Clearing the fields as well would destroy typing
   * the user may have done since, to undo a link they may only have wanted to
   * detach.
   */
  function clearLink() {
    setLink({ customerId: null, vehicleId: null, customerName: '' });
    touch();
  }

  // --- Item operations ----------------------------------------------------

  const updateItem = (key: string, patch: Partial<EditorItem>) => {
    setItems((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    touch();
  };
  const addItem = () => {
    setItems((rows) => [...rows, emptyItem(initial.defaultVatRatePercent)]);
    touch();
  };
  const removeItem = (key: string) => {
    setItems((rows) =>
      rows.length === 1
        ? [emptyItem(initial.defaultVatRatePercent)]
        : rows.filter((r) => r.key !== key),
    );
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
      invoiceNumberLabel: initial.invoiceNumberLabel,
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
        vatRateBasisPoints: calculated.vatRateBasisPoints,
        vatPence: calculated.vatPence,
      })),
      totalAmountPence: totals?.totalAmountPence ?? 0,
      totalValuePence: totals?.totalValuePence ?? 0,
      totalVatPence: totals?.totalVatPence ?? 0,
      amountPaidPence: totals?.amountPaidPence ?? 0,
      balanceDuePence: totals?.balanceDuePence ?? 0,
      status: initial.status,
      calculationRuleId: initial.rule.id,
      // From the rule in force for this draft, so the preview shows the VAT
      // column exactly when the issued PDF will.
      showsVat: initial.rule.usesVatRate,
    }),
    [initial, invoiceDate, vehicle, customer, items, totals],
  );

  // --- Persistence --------------------------------------------------------

  async function persistDraft(refresh = true): Promise<string | null> {
    setBanner(null);
    setFields({});
    try {
      const url = appPath(invoiceId ? `/api/invoices/${invoiceId}` : '/api/invoices');
      const res = await fetch(url, {
        method: invoiceId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        /**
         * The fields are highlighted individually here, because a save is a
         * deliberate act rather than a keystroke -- but the banner names them
         * too, so a rejected field that has scrolled out of view, or that has
         * no input of its own (a linked customer, the lines as a whole), is
         * still reported instead of leaving "Could not save the draft." as the
         * only thing on screen.
         */
        const detail = describeFieldErrors(data.fields as Record<string, string> | undefined);
        setBanner({
          tone: 'danger',
          text: detail || data.error || 'Could not save the draft.',
        });
        setFields(data.fields ?? {});
        return null;
      }
      const id = data.id as string;
      setInvoiceId(id);
      setDirty(false);
      setBanner({ tone: 'success', text: 'Draft saved.' });
      if (!invoiceId) window.history.replaceState(null, '', appPath(`/dashboard/invoices/${id}/edit`));
      if (refresh) router.refresh();
      return id;
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
      return null;
    }
  }

  async function saveDraft(options?: { returnAfterSave?: boolean }): Promise<string | null> {
    if (submitLockRef.current) return null;
    submitLockRef.current = true;
    setSaving(true);
    try {
      const returnAfterSave = Boolean(options?.returnAfterSave);
      const id = await persistDraft(!returnAfterSave);
      if (id && returnAfterSave) {
        const destination = initial.returnTo ?? `/dashboard/invoices/${id}`;
        router.push(destination);
      }
      return id;
    } finally {
      setSaving(false);
      submitLockRef.current = false;
    }
  }

  async function finalise() {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setFinalising(true);
    setBanner(null);
    setFields({});
    try {
      // Always persist first, so the invoice that gets issued is exactly the
      // one on screen -- never a stale copy from an earlier save.
      const id = await persistDraft(false);
      if (!id) return;

      const res = await fetch(appPath(`/api/invoices/${id}/finalise`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, confirmed: true, allowOverpayment }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setConfirmOpen(false);
        // Same reasoning as the save banner: name the field the server named,
        // rather than reporting a generic failure for a specific problem.
        const detail = describeFieldErrors(data.fields as Record<string, string> | undefined);
        setBanner({
          tone: 'danger',
          text: detail || data.error || 'Could not finalise the invoice.',
        });
        setFields(data.fields ?? {});
        return;
      }
      setDirty(false);
      router.push(`/dashboard/invoices/${id}?finalised=1`);
    } catch {
      setBanner({ tone: 'danger', text: 'Could not reach the server.' });
    } finally {
      setFinalising(false);
      submitLockRef.current = false;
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
    /**
     * Nothing about the vehicle or the customer blocks issuing.
     *
     * Registration number, vehicle model, colour, customer name and customer
     * address are all optional, in the editor and in invoiceFinaliseSchema
     * alike, so an invoice can be issued for work with no vehicle to quote and
     * no address to deliver to. They are saved and printed whenever they are
     * filled in; they are simply not conditions.
     */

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

    /**
     * The VAT box is free text, so it can hold anything a keyboard can produce.
     * This refuses the cases the engine would refuse anyway -- empty, negative,
     * not a number, over 100% -- before the invoice is issued, because the
     * server's rejection arrives after the user has pressed Finalise and is a
     * worse place to find out. The server still validates; this only explains.
     */
    if (showsVat) {
      const badVat = items.some((i) => {
        if (!i.partNumber.trim() && !i.description.trim()) return false;
        const raw = i.vatRatePercent.trim();
        if (raw === '') return true;
        const n = Number(raw);
        return Number.isNaN(n) || n < 0 || n > 100;
      });
      if (badVat) {
        reasons.push('Every line needs a VAT rate between 0 and 100 — check the VAT rate column.');
      }
    }

    if (amountPaid.trim() !== '' && (Number.isNaN(Number(amountPaid)) || Number(amountPaid) < 0)) {
      reasons.push('Amount paid must be zero or more.');
    }

    /**
     * A half-typed e-mail blocks issuing, and says so here rather than at the
     * server.
     *
     * The totals no longer wait for this field, which is right -- it cannot
     * change them. But the invoice must not be ISSUED with a value the API will
     * refuse: finalisation sends the address as typed, and a rejection arriving
     * after the button is pressed is the worst place to learn about it. Blank
     * is not a blocker; an invoice with no e-mail is issued and simply not
     * sent.
     */
    if (emailIncomplete) {
      reasons.push('Enter a valid customer email address, or clear the field to issue without sending.');
    }

    return reasons;
  }, [
    initial.ruleConfirmed,
    calcError,
    emailIncomplete,
    invoiceDate,
    items,
    amountPaid,
    showsVat,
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
            <span className="font-medium tnum">{initial.nextInvoiceNumberLabel}</span> when
            finalised.
            Numbers are allocated at finalisation, never before.
          </p>
        </div>
        {/* Switching between the editor and the preview belongs with the
            heading: it changes what you are looking at, not the invoice. The
            two actions that change the invoice are in the bar at the foot of
            the page, where they stay reachable on a long one. */}
        <div className="flex flex-wrap items-center gap-2">
          {invoiceId ? (
            <Link
              href={initial.returnTo ?? `/dashboard/invoices/${invoiceId}`}
              className={buttonVariants({ variant: 'outline' })}
            >
              <ArrowLeft className="h-4 w-4" />
              {initial.returnTo === '/dashboard/history' ? 'Back to History' : 'View Invoice'}
            </Link>
          ) : null}
          <Button
            variant={mode === 'preview' ? 'default' : 'outline'}
            onClick={() => setMode(mode === 'preview' ? 'edit' : 'preview')}
          >
            {mode === 'preview' ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            {mode === 'preview' ? 'Back to editor' : 'Preview Invoice'}
          </Button>
        </div>
      </div>

      {banner ? (
        <Alert tone={banner.tone} className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{banner.text}</span>
            {banner.tone === 'success' && invoiceId ? (
              <div className="flex items-center gap-3 text-xs font-medium underline underline-offset-4">
                <Link href="/dashboard/history">Return to Invoice History</Link>
                <Link href={`/dashboard/invoices/${invoiceId}`}>View Draft Details</Link>
              </div>
            ) : null}
          </div>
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
          {/*
            SECTIONS A, B and C -- three cards, one row.

            Three columns from lg. Two from md, with the third card spanning
            both so the row never ends in a half-empty cell. One below that.
          */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            <Card>
              <CardHeader className={ROW_HEADER}>
                <CardTitle>Invoice information</CardTitle>
                <CardDescription>Section A</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div>
                  <Label htmlFor="invoiceNumber">Invoice number</Label>
                  <Input
                    id="invoiceNumber"
                    value={
                      initial.invoiceNumberLabel ??
                      `${initial.nextInvoiceNumberLabel} (on finalising)`
                    }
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
              <CardHeader className={ROW_HEADER}>
                <CardTitle>Customer record</CardTitle>
                <CardDescription>
                  Optional. Reuse a saved customer and vehicle instead of retyping them.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <CustomerPicker
                  value={link}
                  disabled={initial.status !== 'draft'}
                  onPickCustomer={pickCustomer}
                  onPickVehicle={pickVehicle}
                  onClear={clearLink}
                />
              </CardContent>
            </Card>

            <Card className="md:col-span-2 lg:col-span-1">
              <CardHeader className={ROW_HEADER}>
                <CardTitle>Vehicle information</CardTitle>
                <CardDescription>Section C</CardDescription>
              </CardHeader>
              {/*
                Three across while the card spans the tablet row, stacked again
                at lg where it is back to a third of the width.
              */}
              <CardContent className="grid gap-3 md:grid-cols-3 lg:grid-cols-1">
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
                  <p className="hint">
                    Kept on the record of the job. The 3 December template has no COLOR line, so
                    it is no longer printed; an invoice issued before that still shows it.
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>

          {/*
            SECTION D -- full width, and not a fourth cell in the row above.

            It used to be the fourth child of a three-column grid, so it was
            laid out in the first column of a second implicit row and left two
            thirds of that row empty. It is a sibling of the row now, which is
            what makes it span the content width.
          */}
          <Card>
            <CardHeader>
              <CardTitle>Deliver to</CardTitle>
              <CardDescription>Section D</CardDescription>
            </CardHeader>
            {/*
              Two columns of equal height rather than three stacked fields and
              a wide empty margin: the two single-line inputs share the first,
              and the address -- the one field that wants the room -- takes the
              second. Stacked below md, in the order the fields are read.
            */}
            <CardContent className="grid gap-3 md:grid-cols-2 md:gap-x-5">
              <div className="grid content-start gap-3">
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
                  <Label htmlFor="custEmail">Customer email address</Label>
                  <Input
                    id="custEmail"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    placeholder="customer@example.com"
                    value={customer.email}
                    onChange={(e) => {
                      setCustomer({ ...customer, email: e.target.value });
                      touch();
                    }}
                    onBlur={() => setEmailBlurred(true)}
                    aria-invalid={showEmailError || Boolean(fields['customer.email'])}
                  />
                  <p className="hint">
                    Optional. If an address is entered, the invoice PDF is emailed here
                    automatically once the invoice is issued. Leave it blank and nothing is
                    sent.
                  </p>
                  <FieldError>
                    {showEmailError ? emailMessage : fields['customer.email']}
                  </FieldError>
                </div>
              </div>

              {/*
                A column, so the box grows to the height the two inputs beside
                it set. rows={4} stays the floor, for the stacked layout.
              */}
              <div className="flex flex-col">
                <Label htmlFor="custAddr">Customer address</Label>
                <Textarea
                  id="custAddr"
                  rows={4}
                  className="flex-1"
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
              {/*
                Suggestions for the VAT boxes, not a restriction on them. Both
                the card and the table input carry list="mtc-vat-rates", so the
                configured rates are one click away while any other valid rate
                can still be typed. Rendered once, outside the rows, because a
                datalist per row would be the same options repeated N times.
              */}
              {showsVat ? (
                <datalist id="mtc-vat-rates">
                  {initial.vatRatesPercent.map((rate) => (
                    <option key={rate} value={rate} />
                  ))}
                </datalist>
              ) : null}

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
                        {showsVat ? (
                          <div>
                            <Label htmlFor={`m-vat-${item.key}`} className="text-xs">
                              VAT rate (%)
                            </Label>
                            <Input
                              id={`m-vat-${item.key}`}
                              value={item.vatRatePercent}
                              onChange={(e) => updateItem(item.key, { vatRatePercent: e.target.value })}
                              inputMode="decimal"
                              list="mtc-vat-rates"
                              className="text-right tnum"
                              placeholder="20"
                              aria-invalid={Boolean(fields[`items.${index}.vatRateBasisPoints`])}
                            />
                            <FieldError>{fields[`items.${index}.vatRateBasisPoints`]}</FieldError>
                          </div>
                        ) : null}
                      </div>

                      <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs sm:grid-cols-3">
                        <div>
                          <dt className="text-muted-foreground">Value</dt>
                          <dd className="mt-0.5 tnum">{calc ? formatGBP(calc.valuePence) : '—'}</dd>
                        </div>
                        {showsVat ? (
                          <div>
                            <dt className="text-muted-foreground">VAT</dt>
                            <dd className="mt-0.5 tnum">{calc ? formatGBP(calc.vatPence) : '—'}</dd>
                          </div>
                        ) : null}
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
                      <th className="w-[22%] px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">Part number</th>
                      <th className="px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">Description</th>
                      <th className="w-24 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Quantity</th>
                      <th className="w-28 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">Price (£)</th>
                      {showsVat ? (
                        <th className="w-24 px-2 py-2 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">VAT %</th>
                      ) : null}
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
                          {showsVat ? (
                            <td className="px-2 py-2">
                              {/**
                                * A free-text percentage, not a dropdown.
                                *
                                * Any valid rate is allowed -- 0, 5, 12, 17.5,
                                * 20, 100 -- because a tyre business does hit
                                * unusual rates and a closed list would force
                                * someone to pick a wrong one. The rates
                                * configured in Settings are offered as
                                * suggestions through the datalist, so the
                                * common ones are still one click away without
                                * being the only choice.
                                */}
                              <Input
                                value={item.vatRatePercent}
                                onChange={(e) => updateItem(item.key, { vatRatePercent: e.target.value })}
                                inputMode="decimal"
                                list="mtc-vat-rates"
                                className="text-right tnum"
                                placeholder="20"
                                aria-label={`VAT rate percentage for line ${index + 1}`}
                                aria-invalid={Boolean(fields[`items.${index}.vatRateBasisPoints`])}
                              />
                              <FieldError>{fields[`items.${index}.vatRateBasisPoints`]}</FieldError>
                              {/* The VAT in money, under the rate that produced
                                  it, so the line can be checked without
                                  arithmetic. */}
                              <p className="mt-1 text-right text-xs text-muted-foreground tnum">
                                {calc ? formatGBP(calc.vatPence) : '—'}
                              </p>
                            </td>
                          ) : null}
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
          {/* SECTION F -- 5/8 and 3/8 of the row: 62.5% and 37.5%. */}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-8">
            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle>Payment information</CardTitle>
                <CardDescription>Section F</CardDescription>
              </CardHeader>
              {/*
                Amount paid, and nothing beside it.

                There is deliberately no VAT control in this section. The figure
                entered here is the money the customer paid, which already
                includes whatever VAT the invoice charged; a rate next to it
                would invite charging that VAT a second time. VAT is set per
                line, in the items table, where it is printed.
              */}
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

            <Card className="lg:col-span-3">
              <CardHeader>
                <CardTitle>Totals</CardTitle>
                <CardDescription>Calculated on the server</CardDescription>
              </CardHeader>
              <CardContent className="text-sm">
                {/*
                  Two groups, divided: what the invoice charges, then what has
                  been paid against it.

                  The divider is doing real work. Above it the figures are
                  what the invoice charges; below it, what has been paid against
                  it and what is left. The payment is VAT-inclusive and carries
                  no VAT line of its own, because no VAT is charged on it.

                  Every figure comes from the server response. None is added up
                  here, and the browser never decides what anything costs.
                */}
                <dl className="space-y-2">
                  {showsVat ? (
                    <>
                      <Figure label="Total value" hint="excluding VAT" value={totals?.totalValuePence} />
                      <Figure label="VAT on total value" value={totals?.totalVatPence} />
                    </>
                  ) : null}
                  <Figure
                    label="Total invoice amount"
                    hint={showsVat ? 'including VAT' : undefined}
                    value={totals?.totalAmountPence}
                    strong
                  />
                </dl>

                <div className="my-3 border-t border-border" />

                <dl className="space-y-2">
                  <Figure
                    label="Amount paid"
                    hint={showsVat ? 'including VAT' : undefined}
                    value={totals?.amountPaidPence}
                  />
                  <Figure label="Balance due" value={totals?.balanceDuePence} strong />
                </dl>

                {totals && !showsVat && totals.totalTaxPence !== 0 ? (
                  <p className="pt-3 text-xs text-muted-foreground">
                    Includes {formatGBP(totals.totalTaxPence)} VAT on a net value of{' '}
                    {formatGBP(totals.totalValuePence)}.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/**
       * The action bar.
       *
       * `sticky bottom-0`, not `fixed`: it only pins itself while the page is
       * taller than the window, so on a two-line invoice it simply sits at the
       * end, and on a twenty-line one it follows you down. A fixed bar would
       * take a strip of every screen whether it was needed or not.
       *
       * It carries the running total, because the question you ask yourself
       * before pressing Finalise is what the customer is about to be charged,
       * and on a long invoice the totals panel is off screen.
       */}
      <div className="sticky bottom-0 z-20 -mx-3 mt-4 border-t border-border bg-surface/95 px-3 py-3 backdrop-blur sm:-mx-5 sm:px-5 lg:-mx-8 lg:px-8">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              {items.length} line{items.length === 1 ? '' : 's'}
              {totals && totals.balanceDuePence !== totals.totalAmountPence
                ? ` · ${formatGBP(totals.balanceDuePence)} due`
                : ''}
            </p>
            {/* The figures come from the server's calculation, the same one the
                PDF uses. Until it has answered there is no total to show, and
                showing a locally computed one would risk disagreeing with the
                invoice. */}
            <p className="tnum text-base font-semibold tracking-tight">
              {totals ? formatGBP(totals.totalAmountPence) : '—'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              onClick={() => saveDraft()}
              loading={saving}
              disabled={finalising}
            >
              <Save className="h-4 w-4" />
              Save as Draft
            </Button>
            <Button
              variant="outline"
              onClick={() => saveDraft({ returnAfterSave: true })}
              disabled={saving || finalising}
            >
              Save & Return
            </Button>
            <Button
              onClick={() => setConfirmOpen(true)}
              disabled={!canFinalise || saving || finalising}
              title={canFinalise ? undefined : blockers.join(' ')}
            >
              <CheckCircle2 className="h-4 w-4" />
              Finalise Invoice
            </Button>
          </div>
        </div>
      </div>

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
            <dd className="font-medium tnum">{initial.nextInvoiceNumberLabel}</dd>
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
          <label className="mt-4 flex items-start gap-2 rounded-md border border-status-part/30 bg-status-part-soft p-3 text-sm text-status-part-ink">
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
