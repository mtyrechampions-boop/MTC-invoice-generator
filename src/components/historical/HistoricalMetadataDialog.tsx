'use client';

import * as React from 'react';
import { Eye, Download } from 'lucide-react';
import {
  Dialog,
  Button,
  Input,
  Textarea,
  Label,
  FieldError,
  Alert,
  Badge,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/variants';
import { appPath } from '@/lib/base-path';
import { formatGBP } from '@/lib/money';
import { formatBytes, formatDateTime, formatInvoiceDate } from '@/lib/utils';
import type { HistoricalInvoiceDto } from '@/features/historical-invoice/types';

function toDateValue(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

function toMoneyInput(val: number | null): string {
  if (val === null || val === undefined) return '';
  return val.toFixed(2);
}

function currencySymbol(code: string | null | undefined): string {
  const c = (code ?? 'GBP').trim().toUpperCase();
  if (!c || c === 'GBP') return '£';
  if (c === 'USD') return '$';
  if (c === 'EUR') return '€';
  return c;
}

export function HistoricalMetadataDialog({
  record,
  mode,
  onClose,
  onSaved,
}: {
  record: HistoricalInvoiceDto | null;
  mode: 'view' | 'edit';
  onClose: () => void;
  onSaved: (updated: HistoricalInvoiceDto) => void;
}) {
  const [invoiceNumber, setInvoiceNumber] = React.useState('');
  const [invoiceDate, setInvoiceDate] = React.useState('');
  const [customerName, setCustomerName] = React.useState('');
  const [customerEmail, setCustomerEmail] = React.useState('');
  const [customerAddress, setCustomerAddress] = React.useState('');
  const [vehicleRegistration, setVehicleRegistration] = React.useState('');
  const [vehicleModel, setVehicleModel] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [totalAmount, setTotalAmount] = React.useState('');
  const [amountPaid, setAmountPaid] = React.useState('');
  const [balanceDue, setBalanceDue] = React.useState('');
  const [currency, setCurrency] = React.useState('GBP');
  const [notes, setNotes] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fields, setFields] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    if (!record) return;
    setInvoiceNumber(record.invoiceNumber ?? '');
    setInvoiceDate(toDateValue(record.invoiceDate));
    setCustomerName(record.customerName ?? '');
    setCustomerEmail(record.customerEmail ?? '');
    setCustomerAddress(record.customerAddress ?? '');
    setVehicleRegistration(record.vehicleRegistration ?? '');
    setVehicleModel(record.vehicleModel ?? '');
    setDescription(record.description ?? '');
    setTotalAmount(toMoneyInput(record.totalAmount));
    setAmountPaid(toMoneyInput(record.amountPaid));
    setBalanceDue(toMoneyInput(record.balanceDue));
    setCurrency(record.currency || 'GBP');
    setNotes(record.notes ?? '');
    setError(null);
    setFields({});
  }, [record]);

  if (!record) return null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!record) return;
    setSaving(true);
    setError(null);
    setFields({});

    try {
      const res = await fetch(appPath(`/api/historical-invoices/${record.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invoiceNumber: invoiceNumber.trim() || null,
          invoiceDate: invoiceDate || null,
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
          customerAddress: customerAddress.trim(),
          vehicleRegistration: vehicleRegistration.trim().toUpperCase(),
          vehicleModel: vehicleModel.trim(),
          description: description.trim(),
          totalAmount: totalAmount.trim() === '' ? null : totalAmount.trim(),
          amountPaid: amountPaid.trim() === '' ? null : amountPaid.trim(),
          balanceDue: balanceDue.trim() === '' ? null : balanceDue.trim(),
          currency: currency.trim().toUpperCase() || 'GBP',
          notes: notes.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        record?: HistoricalInvoiceDto;
        error?: string;
        fields?: Record<string, string>;
      };
      if (!res.ok || !data.record) {
        setError(data.error ?? 'Could not save metadata changes.');
        if (data.fields) setFields(data.fields);
        return;
      }
      onSaved(data.record);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setSaving(false);
    }
  }

  function autoBalance() {
    const t = Number(totalAmount);
    const p = Number(amountPaid || '0');
    if (Number.isFinite(t) && Number.isFinite(p)) {
      setBalanceDue(Math.max(0, t - p).toFixed(2));
    }
  }

  const downloadHref = appPath(`/api/historical-invoices/${record.id}/download`);
  const previewHref = appPath(`/api/historical-invoices/${record.id}/download?inline=1`);

  if (mode === 'view') {
    return (
      <Dialog
        open
        onClose={onClose}
        title={record.invoiceNumber ? `Historical Invoice ${record.invoiceNumber}` : 'Historical Invoice Details'}
        description={`${record.originalFilename} (${formatBytes(record.fileSize)})`}
        width="max-w-2xl"
        footer={
          <>
            <a
              href={previewHref}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline' })}
            >
              <Eye className="h-4 w-4" />
              Preview Original PDF
            </a>
            <a href={downloadHref} className={buttonVariants()}>
              <Download className="h-4 w-4" />
              Download PDF
            </a>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          </>
        }
      >
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Invoice Number</p>
            <p className="mt-1 font-medium">{record.invoiceNumber ?? 'Not extracted'}</p>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Invoice Date</p>
            <p className="mt-1">{record.invoiceDate ? formatInvoiceDate(record.invoiceDate) : '—'}</p>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Customer</p>
            <p className="mt-1 font-medium">{record.customerName || '—'}</p>
            {record.customerEmail ? (
              <p className="text-xs text-muted-foreground">{record.customerEmail}</p>
            ) : null}
            {record.customerAddress ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{record.customerAddress}</p>
            ) : null}
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Vehicle</p>
            <p className="mt-1 font-medium">{record.vehicleRegistration || '—'}</p>
            <p className="text-xs text-muted-foreground">{record.vehicleModel || 'No vehicle model'}</p>
          </div>
          <div className="sm:col-span-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Description of Work</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{record.description || '—'}</p>
          </div>
          <div className="grid grid-cols-3 gap-3 rounded-md border border-border bg-surface-2 p-3 sm:col-span-2">
            <div>
              <p className="text-xs text-muted-foreground">Total ({currencySymbol(record.currency)})</p>
              <p className="mt-0.5 font-semibold tnum">
                {record.totalAmountPence !== null ? formatGBP(record.totalAmountPence) : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Amount Paid ({currencySymbol(record.currency)})</p>
              <p className="mt-0.5 font-semibold tnum">
                {record.amountPaidPence !== null ? formatGBP(record.amountPaidPence) : '—'}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Balance Due ({currencySymbol(record.currency)})</p>
              <p className="mt-0.5 font-semibold tnum">
                {record.balanceDuePence !== null ? formatGBP(record.balanceDuePence) : '—'}
              </p>
            </div>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Uploaded By</p>
            <p className="mt-1 text-xs">{record.uploadedByName} on {formatDateTime(record.uploadedAt)}</p>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Extraction & Status</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <Badge tone={record.extractionStatus === 'extracted' ? 'success' : 'warning'}>
                {record.extractionStatus}
              </Badge>
              <Badge tone={record.reviewStatus === 'imported' ? 'success' : 'info'}>
                {record.reviewStatus}
              </Badge>
            </div>
          </div>
          {record.notes ? (
            <div className="sm:col-span-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Notes</p>
              <p className="mt-1 text-xs text-muted-foreground">{record.notes}</p>
            </div>
          ) : null}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit Historical Invoice Metadata"
      description={
        <span>
          Reviewing or correcting extracted metadata for <strong>{record.originalFilename}</strong>. The
          stored PDF file itself is never modified.
        </span>
      }
      width="max-w-2xl"
      footer={
        <>
          <a
            href={previewHref}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'outline' })}
          >
            <Eye className="h-4 w-4" />
            Preview PDF
          </a>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="historical-edit-form" loading={saving}>
            Save metadata
          </Button>
        </>
      }
    >
      <form id="historical-edit-form" onSubmit={save} className="space-y-4">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        {record.duplicateConflict.hasDuplicateInvoiceNumber && record.duplicateConflict.reason ? (
          <Alert tone="warning">{record.duplicateConflict.reason}</Alert>
        ) : null}
        {record.suspiciousReasons.length > 0 ? (
          <Alert tone="warning">
            <ul className="list-disc pl-4 text-xs">
              {record.suspiciousReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </Alert>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="hist-inv-num">Invoice Number</Label>
            <Input
              id="hist-inv-num"
              value={invoiceNumber}
              onChange={(e) => setInvoiceNumber(e.target.value)}
              placeholder="#1036 or 26-10-26-1036"
              aria-invalid={record.missingFields.includes('invoiceNumber') || Boolean(fields.invoiceNumber)}
            />
            <FieldError>{fields.invoiceNumber}</FieldError>
          </div>
          <div>
            <Label htmlFor="hist-inv-date">Invoice Date</Label>
            <Input
              id="hist-inv-date"
              type="date"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              aria-invalid={record.missingFields.includes('invoiceDate') || Boolean(fields.invoiceDate)}
            />
            <FieldError>{fields.invoiceDate}</FieldError>
          </div>
          <div>
            <Label htmlFor="hist-cust-name">Customer Name</Label>
            <Input
              id="hist-cust-name"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Customer or company name"
              aria-invalid={record.missingFields.includes('customerName') || Boolean(fields.customerName)}
            />
            <FieldError>{fields.customerName}</FieldError>
          </div>
          <div>
            <Label htmlFor="hist-cust-email">Customer Email</Label>
            <Input
              id="hist-cust-email"
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              placeholder="Optional customer email"
              aria-invalid={Boolean(fields.customerEmail)}
            />
            <FieldError>{fields.customerEmail}</FieldError>
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="hist-cust-addr">Customer Address</Label>
            <Input
              id="hist-cust-addr"
              value={customerAddress}
              onChange={(e) => setCustomerAddress(e.target.value)}
              placeholder="Optional address"
            />
          </div>
          <div>
            <Label htmlFor="hist-veh-reg">Vehicle Registration</Label>
            <Input
              id="hist-veh-reg"
              value={vehicleRegistration}
              onChange={(e) => setVehicleRegistration(e.target.value.toUpperCase())}
              placeholder="GF26UGR"
              aria-invalid={record.missingFields.includes('vehicleRegistration')}
            />
          </div>
          <div>
            <Label htmlFor="hist-veh-model">Vehicle Make / Model</Label>
            <Input
              id="hist-veh-model"
              value={vehicleModel}
              onChange={(e) => setVehicleModel(e.target.value)}
              placeholder="PEUGEOT"
            />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="hist-desc">Description of Work</Label>
            <Textarea
              id="hist-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Tyre replacement, callout, repair..."
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <Label htmlFor="hist-total">Total ({currencySymbol(currency)})</Label>
            <Input
              id="hist-total"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              placeholder="400.00"
              aria-invalid={record.missingFields.includes('totalAmount') || Boolean(fields.totalAmount)}
            />
            <FieldError>{fields.totalAmount}</FieldError>
          </div>
          <div>
            <Label htmlFor="hist-paid">Amount Paid ({currencySymbol(currency)})</Label>
            <Input
              id="hist-paid"
              value={amountPaid}
              onChange={(e) => setAmountPaid(e.target.value)}
              placeholder="400.00"
            />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <Label htmlFor="hist-due">Balance Due ({currencySymbol(currency)})</Label>
              <button
                type="button"
                onClick={autoBalance}
                className="text-[11px] font-medium text-primary hover:underline"
              >
                Auto
              </button>
            </div>
            <Input
              id="hist-due"
              value={balanceDue}
              onChange={(e) => setBalanceDue(e.target.value)}
              placeholder="0.00"
            />
          </div>
          <div>
            <Label htmlFor="hist-curr">Currency</Label>
            <Input
              id="hist-curr"
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              maxLength={8}
            />
          </div>
        </div>

        <div>
          <Label htmlFor="hist-notes">Internal Notes</Label>
          <Input
            id="hist-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional review or archival notes"
          />
        </div>
      </form>
    </Dialog>
  );
}
