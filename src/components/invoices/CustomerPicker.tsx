'use client';

import * as React from 'react';
import { Search, UserPlus, Car, X, Check, Loader2 } from 'lucide-react';
import { Button, Input, Label, Dialog, Alert, FieldError } from '@/components/ui';
import { cn } from '@/lib/utils';
import { appPath } from '@/lib/base-path';

/**
 * Choosing a saved customer, and one of their vehicles, while preparing an
 * invoice.
 *
 * WHAT SELECTING DOES, AND WHAT IT DOES NOT
 *
 * It copies. Picking a customer writes their name and address into the invoice
 * fields below and remembers which record they came from; picking a vehicle does
 * the same for the registration, model and colour. From that moment the invoice
 * fields are ordinary editable text, and correcting one of them on this invoice
 * does not touch the saved record -- nor does editing the saved record later
 * touch this invoice. That separation is the whole reason the module can be
 * added to a system full of issued invoices.
 *
 * It is also entirely optional. Every field below can still be typed in
 * freehand, and an invoice with no customer selected is as valid as it ever was.
 * Nothing here may become a step the user has to complete.
 *
 * CHANGING THE CUSTOMER CLEARS THE VEHICLE
 *
 * Deliberately, and immediately. A vehicle left selected from the previous
 * customer would pair one person's name with another person's van -- the kind of
 * error nobody notices until the invoice has been sent. The server refuses that
 * pairing as well, because a form that tidies up after itself is a convenience
 * and not a control.
 */

export interface PickedCustomer {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
}

export interface PickedVehicle {
  id: string;
  registrationNumber: string;
  vehicleModel: string;
  colour: string;
}

interface CustomerResult extends PickedCustomer {
  vehicleCount: number;
  invoiceCount: number;
}

export interface PickerValue {
  customerId: string | null;
  vehicleId: string | null;
  customerName: string;
}

export function CustomerPicker({
  value,
  onPickCustomer,
  onPickVehicle,
  onClear,
  disabled = false,
}: {
  value: PickerValue;
  onPickCustomer: (customer: PickedCustomer) => void;
  onPickVehicle: (vehicle: PickedVehicle) => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  const [term, setTerm] = React.useState('');
  const [results, setResults] = React.useState<CustomerResult[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [vehicles, setVehicles] = React.useState<PickedVehicle[] | null>(null);
  const [newCustomer, setNewCustomer] = React.useState(false);
  const [newVehicle, setNewVehicle] = React.useState(false);

  /**
   * Search in the database, not in the browser.
   *
   * Debounced, and every reply is checked against the request that is current
   * when it lands: a slow response for "ab" must not overwrite the results for
   * "ab12" typed while it was in flight.
   */
  React.useEffect(() => {
    const q = term.trim();
    if (q.length < 2) {
      setResults(null);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(appPath(`/api/customers?search=${encodeURIComponent(q)}&pageSize=8`));
        if (!res.ok) throw new Error('Search failed.');
        const body = (await res.json()) as { rows: CustomerResult[] };
        if (live) setResults(body.rows ?? []);
      } catch {
        if (live) setError('Could not search customers. You can still type the details in below.');
      } finally {
        if (live) setSearching(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);

  const loadVehicles = React.useCallback(async (customerId: string) => {
    try {
      const res = await fetch(appPath(`/api/customers/${customerId}/vehicles`));
      if (!res.ok) throw new Error('failed');
      const body = (await res.json()) as { vehicles: PickedVehicle[] };
      setVehicles(body.vehicles ?? []);
    } catch {
      setVehicles([]);
    }
  }, []);

  React.useEffect(() => {
    if (value.customerId) void loadVehicles(value.customerId);
    else setVehicles(null);
  }, [value.customerId, loadVehicles]);

  function choose(customer: CustomerResult) {
    onPickCustomer(customer);
    setTerm('');
    setResults(null);
  }

  // ---------------------------------------------------------------- selected
  if (value.customerId) {
    return (
      <div className="rounded-lg border border-border bg-muted/40 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Saved customer
            </p>
            <p className="truncate text-sm font-semibold">{value.customerName || 'Customer'}</p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={appPath(`/dashboard/customers/${value.customerId}`)}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              Open profile
            </a>
            <Button type="button" variant="ghost" size="sm" onClick={onClear} disabled={disabled}>
              <X className="mr-1 h-3.5 w-3.5" />
              Unlink
            </Button>
          </div>
        </div>

        <div className="mt-3">
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Vehicle
          </p>
          {vehicles === null ? (
            <p className="text-xs text-muted-foreground">Loading vehicles…</p>
          ) : vehicles.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No vehicles saved for this customer yet.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {vehicles.map((v) => {
                const active = v.id === value.vehicleId;
                return (
                  <button
                    key={v.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => onPickVehicle(v)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-surface hover:bg-muted',
                    )}
                  >
                    {active ? <Check className="h-3.5 w-3.5" /> : <Car className="h-3.5 w-3.5" />}
                    <span className="font-medium uppercase">
                      {v.registrationNumber || 'No registration'}
                    </span>
                    {v.vehicleModel ? (
                      <span className={active ? 'opacity-80' : 'text-muted-foreground'}>
                        {v.vehicleModel}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-2"
            disabled={disabled}
            onClick={() => setNewVehicle(true)}
          >
            <Car className="mr-1 h-3.5 w-3.5" />
            Add a vehicle
          </Button>
        </div>

        <NewVehicleDialog
          open={newVehicle}
          customerId={value.customerId}
          onClose={() => setNewVehicle(false)}
          onCreated={(v) => {
            setNewVehicle(false);
            setVehicles((prev) => [...(prev ?? []), v]);
            onPickVehicle(v);
          }}
        />
      </div>
    );
  }

  // ------------------------------------------------------------------ search
  return (
    <div className="rounded-lg border border-dashed border-border p-3 sm:p-4">
      {/*
        basis-[15rem] rather than flex-1 alone. The row already wrapped, but a
        flex item that is allowed to shrink to nothing never reaches the point
        of wrapping: inside a third-width card the field was squeezed to about
        a hundred pixels and the placeholder was clipped to "Name, phor". With
        a basis, the button drops to the next line instead and the field keeps
        its width.
      */}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-[15rem]">
          <Label htmlFor="customer-search">Find a saved customer</Label>
          <div className="relative mt-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="customer-search"
              value={term}
              disabled={disabled}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="Name, phone number or registration"
              className="pl-8"
              autoComplete="off"
            />
            {searching ? (
              <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
            ) : null}
          </div>
        </div>
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => setNewCustomer(true)}>
          <UserPlus className="mr-1.5 h-4 w-4" />
          New customer
        </Button>
      </div>

      <p className="mt-1.5 text-xs text-muted-foreground">
        Optional. Leave this alone and type the details in below exactly as before.
      </p>

      {error ? (
        <Alert tone="warning" className="mt-3">
          {error}
        </Alert>
      ) : null}

      {results !== null ? (
        results.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            No customer matches “{term.trim()}”.{' '}
            <button
              type="button"
              className="font-medium text-primary underline-offset-2 hover:underline"
              onClick={() => setNewCustomer(true)}
            >
              Create one
            </button>
            .
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border overflow-hidden rounded-md border border-border">
            {results.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => choose(c)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-muted"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{c.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details'}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {c.vehicleCount} vehicle{c.vehicleCount === 1 ? '' : 's'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}

      <NewCustomerDialog
        open={newCustomer}
        initialName={term.trim()}
        onClose={() => setNewCustomer(false)}
        onCreated={(c) => {
          setNewCustomer(false);
          onPickCustomer(c);
        }}
      />
    </div>
  );
}

// --------------------------------------------------------------------------
// Creating records without leaving the invoice
// --------------------------------------------------------------------------

function NewCustomerDialog({
  open,
  initialName,
  onClose,
  onCreated,
}: {
  open: boolean;
  initialName: string;
  onClose: () => void;
  onCreated: (customer: PickedCustomer) => void;
}) {
  const [form, setForm] = React.useState({ name: '', phone: '', email: '', address: '' });
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setForm({ name: initialName, phone: '', email: '', address: '' });
      setFields({});
      setError(null);
    }
  }, [open, initialName]);

  async function save() {
    setSaving(true);
    setError(null);
    setFields({});
    try {
      const res = await fetch(appPath('/api/customers'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const body = (await res.json()) as { id?: string; error?: string; fields?: Record<string, string> };
      if (!res.ok) {
        setFields(body.fields ?? {});
        setError(body.error ?? 'Could not save this customer.');
        return;
      }
      onCreated({ id: String(body.id), ...form });
    } catch {
      setError('Could not save this customer.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New customer"
      description="Saved for future invoices. The details are copied onto this invoice, where you can still change them."
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save customer'}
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
        <div className="sm:col-span-2">
          <Label htmlFor="nc-name">Customer name</Label>
          <Input
            id="nc-name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            aria-invalid={Boolean(fields.name)}
          />
          <FieldError>{fields.name}</FieldError>
        </div>
        <div>
          <Label htmlFor="nc-phone">Phone</Label>
          <Input
            id="nc-phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            aria-invalid={Boolean(fields.phone)}
          />
          <FieldError>{fields.phone}</FieldError>
        </div>
        <div>
          <Label htmlFor="nc-email">E-mail</Label>
          <Input
            id="nc-email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            aria-invalid={Boolean(fields.email)}
          />
          <FieldError>{fields.email}</FieldError>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="nc-address">Address</Label>
          <Input
            id="nc-address"
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
      </div>
    </Dialog>
  );
}

function NewVehicleDialog({
  open,
  customerId,
  onClose,
  onCreated,
}: {
  open: boolean;
  customerId: string;
  onClose: () => void;
  onCreated: (vehicle: PickedVehicle) => void;
}) {
  const [form, setForm] = React.useState({ registrationNumber: '', vehicleModel: '', colour: '' });
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setForm({ registrationNumber: '', vehicleModel: '', colour: '' });
      setError(null);
    }
  }, [open]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(appPath('/api/vehicles'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerId, ...form }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Could not save this vehicle.');
        return;
      }
      onCreated({ id: String(body.id), ...form });
    } catch {
      setError('Could not save this vehicle.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a vehicle"
      description="Saved against this customer for future invoices."
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save vehicle'}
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
          <Label htmlFor="nv-reg">Registration number</Label>
          <Input
            id="nv-reg"
            value={form.registrationNumber}
            onChange={(e) =>
              setForm({ ...form, registrationNumber: e.target.value.toUpperCase() })
            }
            className="uppercase"
          />
        </div>
        <div>
          <Label htmlFor="nv-model">Vehicle model</Label>
          <Input
            id="nv-model"
            value={form.vehicleModel}
            onChange={(e) => setForm({ ...form, vehicleModel: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="nv-colour">Colour</Label>
          <Input
            id="nv-colour"
            value={form.colour}
            onChange={(e) => setForm({ ...form, colour: e.target.value })}
          />
        </div>
      </div>
    </Dialog>
  );
}
