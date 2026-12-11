'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Car, Pencil, Plus, FilePlus2, Archive, ArchiveRestore } from 'lucide-react';
import {
  Button,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Table,
  THead,
  TBody,
  TR,
  TH,
  TD,
  Badge,
  Dialog,
  Input,
  Label,
  Alert,
  EmptyState,
} from '@/components/ui';
import { formatGBP } from '@/lib/money';
import { CustomerFormDialog, type CustomerFormValues } from './CustomerFormDialog';
import { appPath } from '@/lib/base-path';

export interface ProfileCustomer extends CustomerFormValues {
  id: string;
  isActive: boolean;
}

export interface ProfileVehicle {
  id: string;
  registrationNumber: string;
  vehicleModel: string;
  colour: string;
  archivedAt: string | Date | null;
  invoiceCount: number;
}

export interface ProfileInvoice {
  id: string;
  invoiceNumber: number | null;
  invoiceDate: string | Date;
  status: string;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  registrationNumber: string;
}

export interface ProfileFinancials {
  invoiceCount: number;
  totalInvoicedPence: number;
  totalReceivedPence: number;
  totalOutstandingPence: number;
  latestInvoiceDate: string | Date | null;
}

/**
 * A customer's profile: who they are, what they drive, and what they owe.
 *
 * ON THE FIGURES
 *
 * The three summary cards come from their own aggregation over finalised,
 * undeleted invoices -- the dashboard's rule exactly. They are not summed from
 * the table below, which deliberately shows drafts and voided invoices too so
 * the history is honest about what happened. Summing a list that contains
 * voids would overstate what the business is owed, and computing the same
 * number two ways is how two parts of a screen come to disagree.
 *
 * WHAT IS NOT HERE
 *
 * There is no payment ledger in this application: an invoice records the total
 * received against it and nothing more. So this shows amounts received per
 * invoice, and does not invent payment dates, methods or instalments it has no
 * record of. The note under the table says so, because a blank column invites
 * the reader to assume the data is missing rather than absent by design.
 */
export function CustomerProfile({
  customer,
  financials,
  vehicles,
  invoices,
  canEdit,
  canArchive,
}: {
  customer: ProfileCustomer;
  financials: ProfileFinancials;
  vehicles: ProfileVehicle[];
  invoices: ProfileInvoice[];
  canEdit: boolean;
  canArchive: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = React.useState(false);
  const [vehicleDialog, setVehicleDialog] = React.useState<ProfileVehicle | 'new' | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function toggleArchive() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(appPath(`/api/customers/${customer.id}/archive`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: customer.isActive }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? 'Could not change this customer.');
        return;
      }
      router.refresh();
    } catch {
      setError('Could not change this customer.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1200px]">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{customer.name}</h1>
            {!customer.isActive ? <Badge tone="neutral">Archived</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            <Link href="/dashboard/customers" className="underline-offset-2 hover:underline">
              Customers
            </Link>{' '}
            · {financials.invoiceCount} issued invoice
            {financials.invoiceCount === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/invoices/new"
            className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-card transition-colors hover:bg-primary/90"
          >
            <FilePlus2 className="mr-1.5 h-4 w-4" />
            New invoice
          </Link>
          {canEdit ? (
            <Button type="button" variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="mr-1.5 h-4 w-4" />
              Edit
            </Button>
          ) : null}
          {canArchive ? (
            <Button type="button" variant="ghost" onClick={toggleArchive} disabled={busy}>
              {customer.isActive ? (
                <>
                  <Archive className="mr-1.5 h-4 w-4" />
                  Archive
                </>
              ) : (
                <>
                  <ArchiveRestore className="mr-1.5 h-4 w-4" />
                  Restore
                </>
              )}
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      ) : null}

      {/* -------------------------------------------------- financial summary */}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <SummaryCard label="Total invoiced" value={formatGBP(financials.totalInvoicedPence)} />
        <SummaryCard label="Total received" value={formatGBP(financials.totalReceivedPence)} />
        <SummaryCard
          label="Outstanding"
          value={formatGBP(financials.totalOutstandingPence)}
          emphasis={financials.totalOutstandingPence > 0}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* ------------------------------------------------ customer details */}
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer information</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <Detail label="Phone" value={customer.phone} />
              <Detail label="E-mail" value={customer.email} />
              <Detail label="Address" value={customer.address} multiline />
              <Detail label="Notes" value={customer.notes} multiline />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Vehicles</CardTitle>
                <CardDescription>{vehicles.length} recorded</CardDescription>
              </div>
              {canEdit ? (
                <Button type="button" variant="outline" size="sm" onClick={() => setVehicleDialog('new')}>
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add
                </Button>
              ) : null}
            </CardHeader>
            <CardContent>
              {vehicles.length === 0 ? (
                <EmptyState
                  compact
                  icon={Car}
                  title="No vehicles"
                  description="Add the customer's vehicle so it can be reused on invoices."
                />
              ) : (
                <ul className="space-y-2">
                  {vehicles.map((v) => (
                    <li
                      key={v.id}
                      className="flex items-start justify-between gap-2 rounded-md border border-border px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold uppercase">
                          {v.registrationNumber || 'No registration'}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[v.vehicleModel, v.colour].filter(Boolean).join(' · ') || '—'}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {v.invoiceCount} invoice{v.invoiceCount === 1 ? '' : 's'}
                          {v.archivedAt ? ' · archived' : ''}
                        </p>
                      </div>
                      {canEdit && !v.archivedAt ? (
                        <button
                          type="button"
                          aria-label={`Edit ${v.registrationNumber || 'vehicle'}`}
                          onClick={() => setVehicleDialog(v)}
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        {/* -------------------------------------------------- invoice history */}
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Invoice history</CardTitle>
            <CardDescription>
              Every invoice linked to this customer, newest first.
            </CardDescription>
          </CardHeader>
          {invoices.length === 0 ? (
            <CardContent>
              <EmptyState
                compact
                title="No invoices linked yet"
                description="Invoices prepared from this customer record will appear here. Invoices typed in freehand are not linked."
              />
            </CardContent>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <THead>
                  <TR>
                    <TH>Invoice</TH>
                    <TH>Date</TH>
                    <TH>Vehicle</TH>
                    <TH>Status</TH>
                    <TH className="text-right">Total</TH>
                    <TH className="text-right">Received</TH>
                    <TH className="text-right">Outstanding</TH>
                  </TR>
                </THead>
                <TBody>
                  {invoices.map((inv) => (
                    <TR key={inv.id}>
                      <TD>
                        <Link
                          href={`/dashboard/invoices/${inv.id}`}
                          className="font-medium underline-offset-2 hover:underline"
                        >
                          {inv.invoiceNumber ? `#${inv.invoiceNumber}` : 'Draft'}
                        </Link>
                      </TD>
                      <TD className="whitespace-nowrap text-xs">
                        {new Date(inv.invoiceDate).toLocaleDateString('en-GB')}
                      </TD>
                      <TD className="whitespace-nowrap text-xs uppercase">
                        {inv.registrationNumber || '—'}
                      </TD>
                      <TD>
                        <StatusBadge status={inv.status} />
                      </TD>
                      <TD className="text-right tabular-nums">
                        {formatGBP(inv.totalAmountPence)}
                      </TD>
                      <TD className="text-right tabular-nums">
                        {formatGBP(inv.amountPaidPence)}
                      </TD>
                      <TD className="text-right tabular-nums">
                        {formatGBP(Math.max(inv.balanceDuePence, 0))}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          )}
          <div className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
            Received is the total recorded against each invoice. This application keeps no
            individual payment records, so there are no payment dates or methods to show.
            Drafts and voided invoices are listed here but are not counted in the totals above.
          </div>
        </Card>
      </div>

      <CustomerFormDialog
        open={editing}
        customerId={customer.id}
        initial={{
          name: customer.name,
          phone: customer.phone,
          email: customer.email,
          address: customer.address,
          notes: customer.notes,
        }}
        onClose={() => setEditing(false)}
      />

      <VehicleDialog
        value={vehicleDialog}
        customerId={customer.id}
        onClose={() => setVehicleDialog(null)}
        onSaved={() => {
          setVehicleDialog(null);
          router.refresh();
        }}
      />
    </div>
  );
}

function SummaryCard({
  label,
  value,
  emphasis = false,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <Card>
      <CardContent className="py-4">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        <p
          className={
            emphasis
              ? 'mt-1 text-2xl font-semibold tabular-nums text-status-unpaid-ink'
              : 'mt-1 text-2xl font-semibold tabular-nums'
          }
        >
          {value}
        </p>
      </CardContent>
    </Card>
  );
}

function Detail({
  label,
  value,
  multiline = false,
}: {
  label: string;
  value: string;
  multiline?: boolean;
}) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      {value ? (
        <p className={multiline ? 'whitespace-pre-line' : ''}>{value}</p>
      ) : (
        <p className="text-muted-foreground">—</p>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'finalised') return <Badge tone="success">Issued</Badge>;
  if (status === 'void') return <Badge tone="danger">Void</Badge>;
  return <Badge tone="neutral">Draft</Badge>;
}

/** Create or edit one vehicle. The owner is fixed and is never sent on an edit. */
function VehicleDialog({
  value,
  customerId,
  onClose,
  onSaved,
}: {
  value: ProfileVehicle | 'new' | null;
  customerId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = value && value !== 'new' ? value : null;
  const [form, setForm] = React.useState({ registrationNumber: '', vehicleModel: '', colour: '' });
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!value) return;
    setError(null);
    setForm(
      editing
        ? {
            registrationNumber: editing.registrationNumber,
            vehicleModel: editing.vehicleModel,
            colour: editing.colour,
          }
        : { registrationNumber: '', vehicleModel: '', colour: '' },
    );
  }, [value, editing]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(appPath(editing ? `/api/vehicles/${editing.id}` : '/api/vehicles'), {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editing ? form : { customerId, ...form }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? 'Could not save this vehicle.');
        return;
      }
      onSaved();
    } catch {
      setError('Could not save this vehicle.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={value !== null}
      onClose={onClose}
      title={editing ? 'Edit vehicle' : 'Add a vehicle'}
      description={
        editing
          ? 'Invoices already issued keep the registration, model and colour they were issued with.'
          : undefined
      }
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      {error ? (
        <Alert tone="danger" className="mb-3">
          {error}
        </Alert>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="vd-reg">Registration number</Label>
          <Input
            id="vd-reg"
            value={form.registrationNumber}
            onChange={(e) =>
              setForm({ ...form, registrationNumber: e.target.value.toUpperCase() })
            }
            className="uppercase"
          />
        </div>
        <div>
          <Label htmlFor="vd-model">Vehicle model</Label>
          <Input
            id="vd-model"
            value={form.vehicleModel}
            onChange={(e) => setForm({ ...form, vehicleModel: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="vd-colour">Colour</Label>
          <Input
            id="vd-colour"
            value={form.colour}
            onChange={(e) => setForm({ ...form, colour: e.target.value })}
          />
        </div>
      </div>
    </Dialog>
  );
}
