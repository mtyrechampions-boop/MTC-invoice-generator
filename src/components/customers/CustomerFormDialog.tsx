'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Button, Dialog, Input, Label, Textarea, Alert, FieldError } from '@/components/ui';
import { appPath } from '@/lib/base-path';

export interface CustomerFormValues {
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
}

const EMPTY: CustomerFormValues = { name: '', phone: '', email: '', address: '', notes: '' };

/**
 * Create or edit a customer.
 *
 * One dialog for both, because the fields and the rules are identical and two
 * copies would drift. Which it is depends only on whether an id was handed in.
 *
 * Field-level errors come back from the server's own schema rather than being
 * re-implemented here, so the message a user sees is the rule that actually
 * rejected the value. The client does not pre-validate and then send something
 * the server would judge differently.
 */
export function CustomerFormDialog({
  open,
  customerId,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  customerId?: string;
  initial?: CustomerFormValues;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const router = useRouter();
  const [form, setForm] = React.useState<CustomerFormValues>(initial ?? EMPTY);
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setForm(initial ?? EMPTY);
      setFields({});
      setError(null);
    }
  }, [open, initial]);

  async function save() {
    setSaving(true);
    setError(null);
    setFields({});
    try {
      const res = await fetch(appPath(customerId ? `/api/customers/${customerId}` : '/api/customers'), {
        method: customerId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const body = (await res.json()) as {
        id?: string;
        error?: string;
        fields?: Record<string, string>;
      };
      if (!res.ok) {
        setFields(body.fields ?? {});
        setError(body.error ?? 'Could not save this customer.');
        return;
      }
      const id = String(body.id ?? customerId);
      if (onSaved) onSaved(id);
      else {
        onClose();
        router.refresh();
      }
    } catch {
      setError('Could not save this customer. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={customerId ? 'Edit customer' : 'New customer'}
      description={
        customerId
          ? 'Changes apply to this record only. Invoices already issued keep the details they were issued with.'
          : 'Saved so you can reuse these details on future invoices.'
      }
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : customerId ? 'Save changes' : 'Create customer'}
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
          <Label htmlFor="cf-name">Customer name</Label>
          <Input
            id="cf-name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            aria-invalid={Boolean(fields.name)}
            autoComplete="off"
          />
          <FieldError>{fields.name}</FieldError>
        </div>

        <div>
          <Label htmlFor="cf-phone">Phone number</Label>
          <Input
            id="cf-phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            aria-invalid={Boolean(fields.phone)}
            autoComplete="off"
            inputMode="tel"
          />
          <FieldError>{fields.phone}</FieldError>
        </div>

        <div>
          <Label htmlFor="cf-email">E-mail address</Label>
          <Input
            id="cf-email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            aria-invalid={Boolean(fields.email)}
            autoComplete="off"
            inputMode="email"
          />
          <FieldError>{fields.email}</FieldError>
        </div>

        <div className="sm:col-span-2">
          <Label htmlFor="cf-address">Address</Label>
          <Textarea
            id="cf-address"
            rows={2}
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>

        <div className="sm:col-span-2">
          <Label htmlFor="cf-notes">Notes</Label>
          <Textarea
            id="cf-notes"
            rows={2}
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
          />
        </div>
      </div>
    </Dialog>
  );
}
