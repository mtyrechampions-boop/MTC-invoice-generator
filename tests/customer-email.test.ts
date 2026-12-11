import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, ctx, readJson, draftPayload,
} from './helpers';
import {
  optionalEmail, isOptionalEmailValid, EMAIL_MAX_LENGTH, invoiceDraftSchema,
} from '@/lib/validation';
import { describeFieldErrors } from '@/components/invoices/field-labels';

/**
 * THE CUSTOMER E-MAIL, AND WHY IT STOPPED THE SUMS
 * ================================================
 *
 * A production calculation came back 422 with
 * `{"customer.email": "Enter a valid e-mail address."}` and a payload whose
 * e-mail read "swayam." -- an address halfway through being typed, on an
 * invoice with `customerId: null`, so nothing autofilled it and no saved record
 * was involved. Somebody was typing it.
 *
 * The server was right. "swayam." is not an address. The fault was in the
 * question: the editor posts the WHOLE form to /api/invoices/calculate after
 * every keystroke, that endpoint validates the whole draft, and
 * `computeInvoiceFigures` reads only `items` and `amountPaid`. So a field that
 * cannot move a penny was stopping the totals, once per character, for as long
 * as it took to type an address.
 *
 * What is pinned down below:
 *
 *  - blank and whitespace-only remain acceptable, because an invoice may be
 *    issued with no e-mail and then nothing is sent;
 *  - a non-empty address is still validated exactly as strictly as before, on
 *    draft save and on the full draft schema;
 *  - the browser asks the same question the server asks, so the editor cannot
 *    accept what the API refuses;
 *  - the value the employee typed is never rewritten, trimmed away or replaced.
 */

async function signIn() {
  const user = await createTestUser({ role: 'superadmin', email: 'cust-email@example.com' });
  await createSession(String(user._id));
  return user;
}

async function calculate(payload: unknown) {
  const res = await calculateRoute(jsonRequest('/api/invoices/calculate', payload));
  const body = await readJson<{ error?: string; fields?: Record<string, string> }>(res);
  return { status: res.status, body };
}

const VALID = 'name@example.com';
/** The value from the production report: an address partway through being typed. */
const HALF_TYPED = 'swayam.';

afterAll(async () => {
  await disconnectFromDatabase();
});

// --------------------------------------------------------------------------
// The rule itself, in both places it is asked
// --------------------------------------------------------------------------

describe('the optional-email rule', () => {
  /**
   * The editor validates in the browser; the API validates on the server. If
   * those two ever disagree the employee is the one who finds out, so they are
   * the same regular expression and this proves they stay that way.
   */
  const CASES: Array<[string, boolean, string]> = [
    ['', true, 'blank is allowed -- an invoice may be issued with no e-mail'],
    ['   ', true, 'whitespace only counts as blank, as the schema trims first'],
    [VALID, true, 'an ordinary address'],
    ['first.last+tag@sub.example.co.uk', true, 'dots, a plus and a subdomain'],
    [HALF_TYPED, false, 'the production value: no @ and no domain'],
    ['swayam.gupta@gmail', false, 'no dot in the domain'],
    ['a@b', false, 'no dot in the domain'],
    ['@example.com', false, 'no local part'],
    ['name@', false, 'no domain'],
    ['two parts@example.com', false, 'a space inside'],
    ['name@exam ple.com', false, 'a space in the domain'],
    [`${'x'.repeat(EMAIL_MAX_LENGTH)}@example.com`, false, 'longer than the schema allows'],
  ];

  for (const [value, expected, why] of CASES) {
    it(`${expected ? 'accepts' : 'rejects'} ${JSON.stringify(value).slice(0, 40)} -- ${why}`, () => {
      expect(isOptionalEmailValid(value)).toBe(expected);
      // The same answer from the schema the API actually uses.
      expect(optionalEmail.safeParse(value).success).toBe(expected);
    });
  }

  it('normalises an address without destroying it', () => {
    // Surrounding whitespace goes and the case is folded, which is what the
    // mail system does anyway. Nothing inside the address is touched.
    const parsed = optionalEmail.parse('  Name@Example.COM  ');
    expect(parsed).toBe('name@example.com');
  });

  it('turns whitespace into blank rather than into a rejection', () => {
    expect(optionalEmail.parse('   ')).toBe('');
  });
});

// --------------------------------------------------------------------------
// Calculation
// --------------------------------------------------------------------------

describe('calculating with an e-mail in the box', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
    await signIn();
  });

  it('calculates with a valid address', async () => {
    const { status } = await calculate(
      draftPayload({ customer: { name: 'A Customer', address: '', email: VALID } }),
    );
    expect(status).toBe(200);
  });

  it('calculates with no address at all', async () => {
    const { status } = await calculate(
      draftPayload({ customer: { name: 'A Customer', address: '', email: '' } }),
    );
    expect(status).toBe(200);
  });

  it('calculates when the box holds only whitespace', async () => {
    const { status } = await calculate(
      draftPayload({ customer: { name: 'A Customer', address: '', email: '   ' } }),
    );
    expect(status).toBe(200);
  });

  /**
   * The server keeps refusing a half-typed address, and must: this endpoint is
   * shared, and nothing about its strictness has changed. What changed is that
   * the editor no longer sends one.
   */
  it('still refuses a half-typed address, naming the field', async () => {
    const { status, body } = await calculate(
      draftPayload({ customer: { name: 'A Customer', address: '', email: HALF_TYPED } }),
    );
    expect(status).toBe(422);
    expect(body.fields?.['customer.email']).toBe('Enter a valid e-mail address.');
    expect(describeFieldErrors(body.fields)).toBe(
      'Customer e-mail: Enter a valid e-mail address.',
    );
  });

  /**
   * The editor's own substitution, reproduced exactly: while the box holds
   * something that is not an address, the calculation is asked without it.
   *
   * This is what stops the 422 storm, and it is why the totals stay live while
   * an address is being typed.
   */
  it('calculates normally once the editor leaves the half-typed value out', async () => {
    const typed = draftPayload({ customer: { name: 'A Customer', address: '', email: HALF_TYPED } });
    expect(isOptionalEmailValid(HALF_TYPED)).toBe(false);

    const asked = { ...typed, customer: { ...typed.customer, email: '' } };
    const { status, body } = await calculate(asked);

    expect(status).toBe(200);
    expect(body.fields).toBeUndefined();
  });

  it('gives the same figures with and without the e-mail, proving it changes nothing', async () => {
    const base = draftPayload({ customer: { name: 'A Customer', address: '', email: '' } });
    const withEmail = { ...base, customer: { ...base.customer, email: VALID } };

    const a = await calculateRoute(jsonRequest('/api/invoices/calculate', base));
    const b = await calculateRoute(jsonRequest('/api/invoices/calculate', withEmail));
    const figuresA = await readJson<Record<string, unknown>>(a);
    const figuresB = await readJson<Record<string, unknown>>(b);

    expect(figuresA.totalAmountPence).toBe(figuresB.totalAmountPence);
    expect(figuresA.totalVatPence).toBe(figuresB.totalVatPence);
    expect(figuresA.balanceDuePence).toBe(figuresB.balanceDuePence);
  });
});

// --------------------------------------------------------------------------
// Saving, and getting it back
// --------------------------------------------------------------------------

describe('saving a draft with an e-mail', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
    await signIn();
  });

  /**
   * The save path is where strictness has to stay, and does. The editor sends
   * the address exactly as typed here -- no substitution -- so a bad one is
   * refused and the field is named.
   */
  it('refuses a half-typed address on save, naming the field', async () => {
    const res = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'A Customer', address: '', email: HALF_TYPED },
      })),
    );
    const body = await readJson<{ fields?: Record<string, string> }>(res);

    expect(res.status).toBe(422);
    expect(body.fields?.['customer.email']).toBe('Enter a valid e-mail address.');
    // And the editor turns that into something the user can act on.
    expect(describeFieldErrors(body.fields)).toContain('Customer e-mail');
  });

  it('saves and gives back a valid address unchanged', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'A Customer', address: '1 Road', email: VALID },
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const saved = await Invoice.findById(id).lean();
    expect(saved?.customerDetails?.email).toBe(VALID);

    // Reopening gives back exactly what was typed, and recalculates.
    const reopened = saved?.customerDetails?.email ?? '';
    expect(reopened).toBe(VALID);
    const { status } = await calculate(
      draftPayload({ customer: { name: 'A Customer', address: '1 Road', email: reopened } }),
    );
    expect(status).toBe(200);
  });

  it('saves an address typed with surrounding whitespace without mangling it', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'A Customer', address: '', email: `  ${VALID}  ` },
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const saved = await Invoice.findById(id).lean();
    // Trimmed, not truncated: the address itself is intact.
    expect(saved?.customerDetails?.email).toBe(VALID);
  });

  it('keeps a blank e-mail blank, and keeps it blank when the invoice is updated', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'A Customer', address: '', email: '' },
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);
    expect((await Invoice.findById(id).lean())?.customerDetails?.email ?? '').toBe('');

    const updated = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({
        customer: { name: 'A Customer', address: '', email: '' },
      }), 'PUT'),
      ctx({ id }),
    );
    expect(updated.status).toBe(200);
    expect((await Invoice.findById(id).lean())?.customerDetails?.email ?? '').toBe('');
  });

  /**
   * Clearing the box has to stick.
   *
   * An address that came back after being deleted would start sending invoices
   * to somebody the employee had deliberately removed, which is worse than any
   * validation message.
   */
  it('lets an employee clear an address that was saved earlier', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'A Customer', address: '', email: VALID },
      })),
    );
    const { id } = await readJson<{ id: string }>(created);
    expect((await Invoice.findById(id).lean())?.customerDetails?.email).toBe(VALID);

    const cleared = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({
        customer: { name: 'A Customer', address: '', email: '' },
      }), 'PUT'),
      ctx({ id }),
    );
    expect(cleared.status).toBe(200);
    expect((await Invoice.findById(id).lean())?.customerDetails?.email ?? '').toBe('');
  });
});

// --------------------------------------------------------------------------
// An address that is already in the database
// --------------------------------------------------------------------------

describe('an invalid address that is already stored', () => {
  /**
   * The customer form uses the same `optionalEmail`, so the application cannot
   * create one -- but an imported or hand-edited record could carry one, and
   * autofill would copy it into the form. The editor must then say so rather
   * than refusing to add up, which is exactly what the new inline check does.
   */
  it('is recognised as invalid by the same rule the editor uses', () => {
    for (const stored of ['swayam.', 'a@b', 'not an address']) {
      expect(isOptionalEmailValid(stored)).toBe(false);
    }
    // And a good stored address is left alone.
    expect(isOptionalEmailValid(VALID)).toBe(true);
  });

  it('is still refused by the draft schema, so it cannot be issued silently', () => {
    const parsed = invoiceDraftSchema.safeParse(
      draftPayload({ customer: { name: 'A Customer', address: '', email: 'swayam.' } }),
    );
    expect(parsed.success).toBe(false);
  });
});

// --------------------------------------------------------------------------
// Nothing personal in the logs
// --------------------------------------------------------------------------

describe('the server log', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
    await signIn();
  });

  it('records that the e-mail was rejected without recording the address', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...parts: unknown[]) => { warnings.push(parts.map(String).join(' ')); };

    const PRIVATE = 'swayam.gupta.personal';
    try {
      await calculate(draftPayload({
        customer: { name: 'A Customer', address: '', email: PRIVATE },
      }));
    } finally {
      console.warn = original;
    }

    const logged = warnings.join('\n');
    expect(logged).toContain('customer.email');
    expect(logged, 'the customer e-mail reached the log').not.toContain(PRIVATE);
  });
});
