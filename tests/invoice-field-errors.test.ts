import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule, jsonRequest, readJson, draftPayload,
} from './helpers';
import { fieldLabel, describeFieldErrors } from '@/components/invoices/field-labels';

/**
 * WHAT THE USER IS TOLD WHEN THE SERVER REFUSES A FIGURE
 * =====================================================
 *
 * The calculate endpoint answers a rejected payload with 422 and a `fields` map
 * keyed by the path in the payload: `items.0.price`, `customer.email`. The
 * editor used to print only the accompanying sentence -- 'Please correct the
 * highlighted fields.' -- and throw the map away, so a single bad figure read on
 * screen as an unexplained refusal to calculate, on every keystroke, with the
 * cause visible only in the Network tab. That is what made a one-field problem
 * into a production investigation.
 *
 * Two things are pinned down here: the endpoint really does name the field, and
 * the editor really does turn that path into something the person at the counter
 * can act on ("Line 1 price", not "items.0.price").
 */

async function signIn() {
  const user = await createTestUser({ role: 'superadmin', email: 'fielderr@example.com' });
  await createSession(String(user._id));
  return user;
}

async function calculate(payload: unknown) {
  const res = await calculateRoute(jsonRequest('/api/invoices/calculate', payload));
  const body = await readJson<{ error?: string; fields?: Record<string, string> }>(res);
  return { status: res.status, body };
}

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('fieldLabel', () => {
  it('names the fields the user can see', () => {
    expect(fieldLabel('invoiceDate')).toBe('Invoice date');
    expect(fieldLabel('amountPaid')).toBe('Amount paid');
    expect(fieldLabel('customer.email')).toBe('Customer e-mail');
    expect(fieldLabel('customer.address')).toBe('Customer address');
    expect(fieldLabel('vehicle.registrationNumber')).toBe('Registration number');
    expect(fieldLabel('items')).toBe('Invoice lines');
    expect(fieldLabel('customerId')).toBe('Linked customer');
  });

  it('counts lines from one, as the screen does', () => {
    // The payload is zero-based; the invoice is not. Reporting "Line 0" would
    // send somebody looking at the wrong row.
    expect(fieldLabel('items.0.price')).toBe('Line 1 price');
    expect(fieldLabel('items.1.quantity')).toBe('Line 2 quantity');
    expect(fieldLabel('items.11.vatRateBasisPoints')).toBe('Line 12 VAT rate');
    expect(fieldLabel('items.0.partNumber')).toBe('Line 1 part number');
    expect(fieldLabel('items.0.grossOverride')).toBe('Line 1 gross');
  });

  it('has no label for a whole-request error or an unknown path', () => {
    // Those messages stand on their own; a wrong heading would be worse than none.
    expect(fieldLabel('_')).toBeNull();
    expect(fieldLabel('')).toBeNull();
    expect(fieldLabel('somethingNew')).toBeNull();
  });
});

describe('describeFieldErrors', () => {
  it('is empty for nothing, so the caller keeps its own message', () => {
    expect(describeFieldErrors(undefined)).toBe('');
    expect(describeFieldErrors(null)).toBe('');
    expect(describeFieldErrors({})).toBe('');
  });

  it('puts the label in front of the server message', () => {
    expect(describeFieldErrors({ 'items.0.price': 'Enter a valid amount, for example 125.00' }))
      .toBe('Line 1 price: Enter a valid amount, for example 125.00');
  });

  it('shows an unlabelled message on its own', () => {
    expect(describeFieldErrors({ _: 'The request body must be valid JSON.' }))
      .toBe('The request body must be valid JSON.');
  });

  it('reports every rejected field, not just the first', () => {
    const text = describeFieldErrors({
      'items.0.price': 'Enter a valid amount, for example 125.00',
      amountPaid: 'Amount cannot be negative.',
    });
    expect(text).toContain('Line 1 price');
    expect(text).toContain('Amount paid');
  });
});

describe('the calculate endpoint', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
    await signIn();
  });

  /**
   * Every value below is one a browser can genuinely put in the form, and each
   * one is checked for the field it blames -- because the editor's banner is
   * only useful if the server's key is the one the label table knows about. A
   * renamed schema path would leave the user with a bare message again, and
   * these are what would catch it.
   */
  const CASES: Array<[string, Record<string, unknown>, string]> = [
    [
      'a price with a comma for a decimal point',
      { items: [{ partNumber: 'P', description: 'Tyre', quantity: '1', price: '50,00' }] },
      'items.0.price',
    ],
    [
      'a price with three decimal places',
      { items: [{ partNumber: 'P', description: 'Tyre', quantity: '1', price: '50.000' }] },
      'items.0.price',
    ],
    [
      'a quantity with a comma for a decimal point',
      { items: [{ partNumber: 'P', description: 'Tyre', quantity: '1,5', price: '50.00' }] },
      'items.0.quantity',
    ],
    ['a negative payment', { amountPaid: '-5.00' }, 'amountPaid'],
    ['a payment with a comma for a decimal point', { amountPaid: '100,00' }, 'amountPaid'],
    [
      'a VAT rate given in basis points',
      { items: [{ partNumber: 'P', description: 'Tyre', quantity: '1', price: '50.00', vatRateBasisPoints: '2000' }] },
      'items.0.vatRateBasisPoints',
    ],
    ['an e-mail with no dot in the domain', { customer: { name: 'A', address: '', email: 'a@b' } }, 'customer.email'],
    ['a date in day/month/year order', { invoiceDate: '11/12/2026' }, 'invoiceDate'],
    ['a linked customer that is not an id', { customerId: 'not-an-object-id' }, 'customerId'],
  ];

  for (const [what, override, expectedField] of CASES) {
    it(`blames ${expectedField} for ${what}, and the editor can label it`, async () => {
      const { status, body } = await calculate(draftPayload(override));

      expect(status).toBe(422);
      expect(Object.keys(body.fields ?? {})).toContain(expectedField);

      // The whole point: the path the server returns is one the editor can
      // turn into words, and the words reach the banner.
      const label = fieldLabel(expectedField);
      expect(label, `no label for ${expectedField}`).not.toBeNull();
      const shown = describeFieldErrors(body.fields);
      expect(shown).toContain(label as string);
      expect(shown).not.toBe('');
    });
  }

  it('accepts the payload a freshly opened form sends', async () => {
    // The control: the same shape, with nothing wrong with it.
    const { status } = await calculate(draftPayload());
    expect(status).toBe(200);
  });

  /**
   * The server-side record of a rejection, and what must never be in it.
   *
   * A 422 now logs which fields were refused, so a rejected figure on a
   * deployment can be diagnosed from the platform log instead of by asking the
   * person at the counter to read JSON out of their Network tab. That log must
   * carry the field paths and the validation messages and nothing else -- the
   * values are the customer's name, address and e-mail.
   */
  it('logs the rejected fields without logging the submitted values', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...parts: unknown[]) => { warnings.push(parts.map(String).join(' ')); };

    const SECRET_ADDRESS = 'FLAT-7-VERY-DISTINCTIVE-STREET-NAME';
    try {
      await calculate(draftPayload({
        customer: { name: 'A Customer', address: `${SECRET_ADDRESS} `.repeat(40), email: '' },
      }));
    } finally {
      console.warn = original;
    }

    const logged = warnings.join('\n');
    expect(logged).toContain('422');
    expect(logged).toContain('/api/invoices/calculate');
    expect(logged).toContain('customer.address');
    // The whole point of the previous assertion is undone if this one fails.
    expect(logged, 'the submitted value reached the log').not.toContain(SECRET_ADDRESS);
  });

  /**
   * The 422 that is NOT about a field.
   *
   * `parseBody` raises the same ZodError for a body that will not parse as it
   * does for a body that fails the schema, so both come back as 422 -- but this
   * one is keyed `_` and says so. It is the signature to look for when the
   * request never arrived intact: a proxy in front of the application dropping
   * the POST body produces exactly this, and it is indistinguishable from a
   * field problem by status code alone.
   */
  it('reports a body that never arrived as JSON under _, not as a field', async () => {
    const res = await calculateRoute(
      new Request('http://localhost:3000/api/invoices/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '', // what is left when something upstream eats the body
      }),
    );
    const body = await readJson<{ fields?: Record<string, string> }>(res);

    expect(res.status).toBe(422);
    expect(Object.keys(body.fields ?? {})).toEqual(['_']);
    expect(body.fields?._).toMatch(/valid JSON/i);
    // And the editor shows it as a plain sentence, with no invented heading.
    expect(describeFieldErrors(body.fields)).toBe('The request body must be valid JSON.');
  });
});
