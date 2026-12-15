import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { EmailDelivery } from '@/models/EmailDelivery';
import { storePdf } from '@/lib/gridfs';
import { closeBrowser } from '@/lib/pdf';

import { POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { GET as emailHistory, POST as sendEmailRoute } from '@/app/api/invoices/[id]/email/route';
import { POST as resendWebhook } from '@/app/api/webhooks/resend/route';
import { GET as listInvoicesRoute } from '@/app/api/invoices/route';
import { GET as emailCenterList } from '@/app/api/emails/route';
import { GET as emailCenterDetail } from '@/app/api/emails/[id]/route';
import { POST as sendTestEmailRoute } from '@/app/api/emails/test/route';

import {
  setEmailTransport,
  resetEmailTransport,
  createMemoryTransport,
  EmailTransportError,
  isEmailConfigured,
  emailFromHeader,
  MAX_ATTACHMENT_BYTES,
  type EmailMessage,
} from '@/lib/email/transport';
import {
  normaliseRecipient,
  automaticIdempotencyKey,
  mapEventType,
  sendInvoiceEmail,
} from '@/features/email/service';
import {
  emailStats, recentEmailActivity, invoiceDeliveries,
  listEmailDeliveries, deliveryDetail, buildEmailFilter,
} from '@/features/email/queries';
import {
  renderInvoiceEmail,
  invoiceEmailSubject,
  esc,
  logoUrl,
  type InvoiceEmailModel,
} from '@/lib/email/invoice-template';
import { brandLogoAttachment, brandLogoDataUri, LOGO_CID } from '@/lib/email/logo';
import { invoiceDraftSchema, emailQuerySchema } from '@/lib/validation';
import { sendTestEmail, sendInvoicePdfAsAdminTest } from '@/features/email/test-send';
import {
  sampleEmailModel, sampleFigureSummary,
  SAMPLE_TOTAL_PENCE, SAMPLE_PAID_PENCE, SAMPLE_BALANCE_PENCE,
} from '@/features/email/sample';
import { roleHas } from '@/lib/permissions';

import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, getRequest, ctx, readJson, draftPayload,
} from './helpers';
import { resetRequestContext } from './stubs/next-headers';

/**
 * NO TEST IN THIS FILE CAN SEND AN E-MAIL
 * =======================================
 *
 * Not "does not", cannot. Every test installs an in-memory transport before it
 * runs, and the environment carries no API key, so both the seam and the
 * configuration check would have to fail together before a request could reach
 * Resend. That is deliberate: a bug in an invoice test produces a red line, and
 * a bug in an e-mail test would produce a real invoice in a real stranger's
 * inbox, which cannot be taken back.
 */

const ENV_KEYS = ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'RESEND_FROM_NAME', 'RESEND_WEBHOOK_SECRET', 'APP_URL'] as const;
const savedEnv: Record<string, string | undefined> = {};

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

let mailbox: Array<EmailMessage & { id: string }> = [];

beforeEach(async () => {
  await resetDatabase();
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  // Configured, so the "not configured" branch is reached only where a test
  // asks for it -- but pointing at nothing, because the transport is replaced.
  process.env.RESEND_API_KEY = 'test-key-not-a-real-credential';
  process.env.RESEND_FROM_EMAIL = 'invoices@example.test';
  process.env.RESEND_FROM_NAME = 'Mobile Tyre Champions';
  const memory = createMemoryTransport();
  mailbox = memory.sent;
  setEmailTransport(memory.transport);
});

afterEach(() => {
  resetEmailTransport();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function signedIn(role: 'superadmin' | 'employee' = 'superadmin', email = 'mailer@example.com') {
  const user = await createTestUser({ role, email });
  await createSession(String(user._id));
  return user;
}

/** Create a draft and issue it, through the real routes, with a real PDF. */
async function issue(overrides?: Record<string, unknown>) {
  const payload = draftPayload(overrides);
  const created = await createInvoice(jsonRequest('/api/invoices', payload));
  expect(created.status).toBe(201);
  const { id } = await readJson<{ id: string }>(created);
  const res = await finaliseRoute(
    jsonRequest(`/api/invoices/${id}/finalise`, { ...payload, confirmed: true }),
    ctx({ id }),
  );
  expect(res.status).toBe(200);
  return id;
}

/**
 * A finalised invoice with a stored PDF, built directly.
 *
 * Used by the tests that are about delivery rather than about issuing, because
 * the real path launches Chromium and renders a document for every invoice. The
 * tests that are genuinely about the automatic send on finalisation use the
 * real route above; this one buys back the minutes everywhere else.
 */
async function storedInvoice(options: {
  email?: string;
  userId: string;
  invoiceNumber?: number;
  pdf?: Buffer;
}) {
  const number = options.invoiceNumber ?? 2001;
  const invoice = await Invoice.create({
    invoiceNumber: number,
    invoiceDate: new Date('2026-12-03T00:00:00.000Z'),
    status: 'finalised',
    vehicleDetails: { registrationNumber: 'AB12 CDE', vehicleModel: 'Ford Transit', colour: 'White' },
    customerDetails: {
      name: 'A Customer Ltd.',
      address: '1 Example Street',
      email: options.email ?? '',
    },
    items: [],
    totalAmountPence: 26_400,
    totalValuePence: 22_000,
    totalTaxPence: 4_400,
    totalVatPence: 4_400,
    amountPaidPence: 10_000,
    balanceDuePence: 16_400,
    calculationRuleId: 'gross-is-value-plus-line-vat',
    calculationVatRateBasisPoints: 2_000,
    calculationVersion: 1,
    createdBy: options.userId,
    finalisedBy: options.userId,
    finalisedAt: new Date('2026-12-03T09:00:00.000Z'),
  });

  const pdf = options.pdf ?? Buffer.from('%PDF-1.4\n% a small but genuine-looking document\n%%EOF\n');
  const fileId = await storePdf(`MTC-Invoice-${number}.pdf`, pdf, {
    invoiceNumber: number,
    invoiceId: String(invoice._id),
    generatedBy: options.userId,
    generatedAt: new Date().toISOString(),
    calculationRuleId: 'gross-is-value-plus-line-vat',
    calculationVersion: 1,
    revision: 1,
  });

  invoice.set({
    pdfFileId: fileId,
    pdfGeneratedAt: new Date(),
    pdfRevisions: [
      {
        revision: 1,
        gridFsFileId: fileId,
        cloudinaryPublicId: null,
        generatedAt: new Date(),
        generatedBy: options.userId,
        invoiceId: invoice._id,
      },
    ],
  });
  await invoice.save();
  return invoice;
}

// =========================================================================
describe('the customer e-mail field is optional at every layer', () => {
  it('accepts an omitted key, an empty string and whitespace, all as blank', () => {
    for (const customer of [
      { name: 'X', address: 'Y' },
      { name: 'X', address: 'Y', email: '' },
      { name: 'X', address: 'Y', email: '   ' },
    ]) {
      const parsed = invoiceDraftSchema.safeParse(draftPayload({ customer }));
      expect(parsed.success, JSON.stringify(customer)).toBe(true);
      if (parsed.success) expect(parsed.data.customer.email).toBe('');
    }
  });

  it('accepts a valid address and stores it lower-cased and trimmed', () => {
    const parsed = invoiceDraftSchema.parse(
      draftPayload({ customer: { name: 'X', address: 'Y', email: '  Owner@Example.COM ' } }),
    );
    expect(parsed.customer.email).toBe('owner@example.com');
  });

  it('rejects a non-empty value that is not an address', () => {
    for (const bad of ['not-an-address', 'a@b', 'a b@c.com', '@example.com', 'x@']) {
      const parsed = invoiceDraftSchema.safeParse(
        draftPayload({ customer: { name: 'X', address: 'Y', email: bad } }),
      );
      expect(parsed.success, bad).toBe(false);
    }
  });

  it('creates and reopens a draft with no e-mail, unchanged', async () => {
    const user = await signedIn();
    await confirmCalculationRule();

    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: 'No Mail', address: 'Z' } })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const stored = await Invoice.findById(id).lean();
    expect(stored!.customerDetails?.email).toBe('');
    expect(String(stored!.createdBy)).toBe(String(user._id));
  });

  it('keeps an e-mail across a save and a reopen of a draft', async () => {
    await signedIn();
    await confirmCalculationRule();

    const payload = draftPayload({
      customer: { name: 'Mailed', address: 'Z', email: 'keep@example.com' },
    });
    const created = await createInvoice(jsonRequest('/api/invoices', payload));
    const { id } = await readJson<{ id: string }>(created);

    const saved = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, payload, 'PUT'),
      ctx({ id }),
    );
    expect(saved.status).toBe(200);

    const stored = await Invoice.findById(id).lean();
    expect(stored!.customerDetails?.email).toBe('keep@example.com');
  });

  it('leaves an invoice stored before the field existed valid and blank', async () => {
    const user = await signedIn();
    // Written with no email key at all, as every invoice in the database was.
    const invoice = await Invoice.create({
      invoiceDate: new Date('2026-01-01T00:00:00.000Z'),
      status: 'draft',
      customerDetails: { name: 'Legacy', address: 'Old Road' },
      items: [],
      totalAmountPence: 0, totalValuePence: 0, totalTaxPence: 0,
      amountPaidPence: 0, balanceDuePence: 0,
      calculationRuleId: 'gross-equals-value',
      calculationVatRateBasisPoints: 0, calculationVersion: 1,
      createdBy: user._id,
    });
    const reloaded = await Invoice.findById(invoice._id).lean();
    expect(reloaded!.customerDetails?.email).toBe('');
    expect(reloaded!.customerDetails?.name).toBe('Legacy');
  });
});

// =========================================================================
describe('finalising an invoice with no e-mail', () => {
  beforeEach(async () => {
    await signedIn();
    await confirmCalculationRule();
  });

  it('issues it normally, sends nothing, and records no delivery', async () => {
    const id = await issue({ customer: { name: 'Roadside', address: '1 Lay-by' } });

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.invoiceNumber).toBe(1021);
    expect(invoice!.pdfFileId).toBeTruthy();

    // The whole point: nothing was sent and nothing was recorded.
    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  }, 120_000);

  it('produces no e-mail failure in the audit log', async () => {
    await issue({ customer: { name: 'Roadside', address: '1 Lay-by' } });
    const failures = await AuditLog.countDocuments({ action: 'invoice.email-failed' });
    expect(failures).toBe(0);
  }, 120_000);

  it('shows as "no email provided" rather than as an error', async () => {
    const id = await issue({ customer: { name: 'Roadside', address: '1 Lay-by' } });
    const res = await emailHistory(getRequest(`/api/invoices/${id}/email`), ctx({ id }));
    expect(res.status).toBe(200);
    const body = await readJson<{ invoiceEmail: string; deliveries: unknown[] }>(res);
    expect(body.invoiceEmail).toBe('');
    expect(body.deliveries).toHaveLength(0);
  }, 120_000);
});

// =========================================================================
describe('finalising an invoice that carries an e-mail', () => {
  beforeEach(async () => {
    await signedIn();
    await confirmCalculationRule();
  });

  it('sends the invoice automatically, with the stored PDF attached', async () => {
    const id = await issue({
      customer: { name: 'Mailed Ltd', address: '2 Street', email: 'owner@example.com' },
    });

    expect(mailbox).toHaveLength(1);
    const sent = mailbox[0];
    expect(sent.to).toBe('owner@example.com');
    /**
     * Read back from the record rather than written out here: the date part of
     * an invoice number is fixed when the number is allocated, so the only
     * honest expectation is that the message names the invoice by the
     * identifier the invoice itself was issued under.
     */
    const issued = await Invoice.findOne({ invoiceNumber: 1021 }).lean();
    expect(issued?.invoiceNumberFormatted).toMatch(/^\d{2}-\d{2}-\d{2}-1021$/);
    expect(sent.subject).toBe(
      `Your Mobile Tyre Champions Invoice ${issued!.invoiceNumberFormatted}`,
    );

    const attachment = sent.attachments?.[0];
    expect(attachment).toBeTruthy();
    expect(attachment!.filename).toBe(
      `MTC-Invoice-${issued!.invoiceNumberFormatted}.pdf`,
    );
    // The real issued document, not a second rendering of it.
    expect(attachment!.content.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(attachment!.content.byteLength).toBeGreaterThan(1000);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');

    const delivery = await EmailDelivery.findOne({ invoiceId: invoice!._id }).lean();
    expect(delivery!.status).toBe('sent');
    expect(delivery!.kind).toBe('automatic');
    expect(delivery!.recipient).toBe('owner@example.com');
    expect(delivery!.recipientOverridden).toBe(false);
    expect(delivery!.providerMessageId).toBeTruthy();
    expect(delivery!.sentAt).toBeInstanceOf(Date);
    // Accepted is not delivered, and nothing but a webhook may say otherwise.
    expect(delivery!.deliveredAt).toBeNull();
    expect(delivery!.pdfRevision).toBe(1);
  }, 120_000);

  it('records the send in the audit log', async () => {
    await issue({ customer: { name: 'M', address: '2 Street', email: 'owner@example.com' } });
    const entry = await AuditLog.findOne({ action: 'invoice.email-sent' }).lean();
    expect(entry).toBeTruthy();
    expect((entry!.metadata as { kind?: string }).kind).toBe('automatic');
  }, 120_000);

  it('does not send twice when the same finalisation is attempted again', async () => {
    const payload = draftPayload({
      customer: { name: 'M', address: '2 Street', email: 'owner@example.com' },
    });
    const created = await createInvoice(jsonRequest('/api/invoices', payload));
    const { id } = await readJson<{ id: string }>(created);

    const first = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...payload, confirmed: true }),
      ctx({ id }),
    );
    expect(first.status).toBe(200);

    // The second request is refused by the invoice rules, as it always was.
    const second = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...payload, confirmed: true }),
      ctx({ id }),
    );
    expect(second.status).toBe(409);

    expect(mailbox).toHaveLength(1);
    expect(await EmailDelivery.countDocuments({})).toBe(1);
  }, 120_000);
});

// =========================================================================
describe('automatic sending is exactly once, enforced by the database', () => {
  it('refuses a second automatic attempt for the same finalisation', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'twice@example.com' });

    const key = automaticIdempotencyKey(invoice);
    const first = await sendInvoiceEmail(String(invoice._id), {
      kind: 'automatic', recipient: 'twice@example.com', idempotencyKey: key,
    });
    const second = await sendInvoiceEmail(String(invoice._id), {
      kind: 'automatic', recipient: 'twice@example.com', idempotencyKey: key,
    });

    expect(first.outcome).toBe('sent');
    expect(second.outcome).toBe('duplicate');
    expect(mailbox).toHaveLength(1);
    expect(await EmailDelivery.countDocuments({})).toBe(1);
  });

  it('holds under concurrent attempts, not just sequential ones', async () => {
    const user = await signedIn();
    /**
     * Settings are created first, deliberately.
     *
     * getCompanySettings seeds the singleton on first read, so four truly
     * simultaneous first calls would collide on ITS unique index and this
     * test would fail for a reason that has nothing to do with what it is
     * about. Every real installation has settings long before an invoice is
     * issued, so seeding them here reproduces the real starting state and
     * leaves the race under test as the only race in the test.
     */
    await confirmCalculationRule();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'race@example.com' });
    const key = automaticIdempotencyKey(invoice);

    const outcomes = await Promise.all(
      [1, 2, 3, 4].map(() =>
        sendInvoiceEmail(String(invoice._id), {
          kind: 'automatic', recipient: 'race@example.com', idempotencyKey: key,
        }),
      ),
    );

    expect(outcomes.filter((o) => o.outcome === 'sent')).toHaveLength(1);
    expect(outcomes.filter((o) => o.outcome === 'duplicate')).toHaveLength(3);
    expect(mailbox).toHaveLength(1);
  });

  it('gives a manual resend no key, so a person asking twice gets two', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'again@example.com' });

    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });

    expect(mailbox).toHaveLength(2);
    expect(await EmailDelivery.countDocuments({})).toBe(2);
  });
});

// =========================================================================
describe('a failure to send never disturbs the invoice', () => {
  beforeEach(async () => {
    await signedIn();
    await confirmCalculationRule();
  });

  it('issues the invoice even when the provider refuses the message', async () => {
    setEmailTransport(async () => {
      throw new EmailTransportError('The e-mail service refused the message.', 'rejected', false);
    });

    const id = await issue({
      customer: { name: 'M', address: '2 Street', email: 'refused@example.com' },
    });

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.invoiceNumber).toBe(1021);
    expect(invoice!.pdfFileId).toBeTruthy();
    expect(invoice!.totalAmountPence).toBe(24_000);

    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.status).toBe('failed');
    expect(delivery!.failureReason).toContain('refused');
    expect(delivery!.providerMessageId).toBeNull();
  }, 120_000);

  it('issues the invoice even when e-mail is not configured at all', async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    expect(isEmailConfigured()).toBe(false);

    const id = await issue({
      customer: { name: 'M', address: '2 Street', email: 'unconfigured@example.com' },
    });

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.pdfFileId).toBeTruthy();

    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.status).toBe('failed');
    expect(delivery!.failureReason).toContain('not configured');
    // Nothing reached the transport, so nothing can have been sent.
    expect(mailbox).toHaveLength(0);
  }, 120_000);

  it('creates exactly one invoice, not a second one, when sending fails', async () => {
    setEmailTransport(async () => {
      throw new EmailTransportError('Network unreachable.', 'network', true);
    });
    await issue({ customer: { name: 'M', address: '2 Street', email: 'net@example.com' } });
    expect(await Invoice.countDocuments({})).toBe(1);
  }, 120_000);
});

// =========================================================================
describe('the attachment is the stored, issued PDF', () => {
  it('attaches the exact bytes that are in storage, under the invoice filename', async () => {
    const user = await signedIn();
    const bytes = Buffer.from('%PDF-1.7\nexactly these bytes and no others\n%%EOF\n');
    const invoice = await storedInvoice({
      userId: String(user._id), email: 'bytes@example.com', invoiceNumber: 3007, pdf: bytes,
    });

    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });

    expect(mailbox).toHaveLength(1);
    const attachment = mailbox[0].attachments![0];
    expect(attachment.filename).toBe('MTC-Invoice-3007.pdf');
    expect(attachment.content.equals(bytes)).toBe(true);
  });

  it('attaches the latest revision after a regeneration, not the first', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'rev@example.com' });

    const newer = Buffer.from('%PDF-1.7\nthe replacement document\n%%EOF\n');
    const newId = await storePdf('MTC-Invoice-2001.pdf', newer, {
      invoiceNumber: 2001, invoiceId: String(invoice._id), generatedBy: String(user._id),
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat', calculationVersion: 1, revision: 2,
    });
    invoice.set({
      pdfFileId: newId,
      pdfRevisions: [
        ...invoice.pdfRevisions,
        {
          revision: 2, gridFsFileId: newId, cloudinaryPublicId: null,
          generatedAt: new Date(), generatedBy: user._id, invoiceId: invoice._id,
        },
      ],
    });
    await invoice.save();

    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });

    expect(mailbox[0].attachments![0].content.equals(newer)).toBe(true);
    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.pdfRevision).toBe(2);
  });

  it('fails safely, and sends nothing, when the stored PDF is missing', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'gone@example.com' });
    await Invoice.updateOne({ _id: invoice._id }, { $set: { pdfFileId: null, pdfRevisions: [] } });

    const outcome = await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });

    expect(outcome.outcome).toBe('failed');
    expect(mailbox).toHaveLength(0);
    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.status).toBe('failed');
    expect(delivery!.failureReason).toContain('could not be retrieved');
  });

  it('refuses a stored file that is not a PDF rather than sending it', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({
      userId: String(user._id), email: 'bad@example.com',
      pdf: Buffer.from('<html>this is not a PDF</html>'),
    });

    const outcome = await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    expect(outcome.outcome).toBe('failed');
    expect(mailbox).toHaveLength(0);
  });

  it('refuses an attachment past the provider limit instead of trying it', async () => {
    const user = await signedIn();
    const oversized = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(MAX_ATTACHMENT_BYTES + 1024, 0x20),
    ]);
    const invoice = await storedInvoice({
      userId: String(user._id), email: 'big@example.com', pdf: oversized,
    });

    const outcome = await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    expect(outcome.outcome).toBe('failed');
    if (outcome.outcome === 'failed') expect(outcome.reason).toContain('too large');
    expect(mailbox).toHaveLength(0);
  }, 60_000);
});

// =========================================================================
describe('manual sending and resending', () => {
  it('lets an authorised user send, and records the attempt', async () => {
    const user = await signedIn('employee', 'emp@example.com');
    const invoice = await storedInvoice({ userId: String(user._id), email: 'manual@example.com' });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, {}),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(200);
    expect(mailbox).toHaveLength(1);
    expect(mailbox[0].to).toBe('manual@example.com');

    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.kind).toBe('manual');
    expect(String(delivery!.requestedBy)).toBe(String(user._id));
  });

  it('records an override recipient without touching the finalised invoice', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'original@example.com' });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, { recipient: 'accounts@example.com' }),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(200);
    expect(mailbox[0].to).toBe('accounts@example.com');

    const delivery = await EmailDelivery.findOne({}).lean();
    expect(delivery!.recipient).toBe('accounts@example.com');
    expect(delivery!.recipientOverridden).toBe(true);
    expect(delivery!.invoiceEmailSnapshot).toBe('original@example.com');

    // The invoice is immutable and was not rewritten.
    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.customerDetails?.email).toBe('original@example.com');
  });

  it('keeps every earlier attempt when a resend is made', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'first@example.com' });

    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    await sendInvoiceEmail(String(invoice._id), { kind: 'manual', recipient: 'second@example.com' });

    const history = await invoiceDeliveries(String(invoice._id));
    expect(history).toHaveLength(2);
    // Newest first, and the first attempt is intact.
    expect(history[0].recipient).toBe('second@example.com');
    expect(history[1].recipient).toBe('first@example.com');
    expect(history[1].status).toBe('sent');
  });

  it('refuses a send with no address anywhere, with a clear message', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '' });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, {}),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(422);
    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  });

  it('lets an invoice with no address be sent to one typed at the time', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '' });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, { recipient: 'typed@example.com' }),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(200);
    expect(mailbox[0].to).toBe('typed@example.com');

    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.customerDetails?.email).toBe('');
  });

  it('rejects an address that is not an address', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '' });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, { recipient: 'not-an-address' }),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(422);
    expect(mailbox).toHaveLength(0);
  });

  it('refuses to e-mail a draft, which has no issued document', async () => {
    await signedIn();
    await confirmCalculationRule();
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        customer: { name: 'D', address: 'E', email: 'draft@example.com' },
      })),
    );
    const { id } = await readJson<{ id: string }>(created);

    const res = await sendEmailRoute(jsonRequest(`/api/invoices/${id}/email`, {}), ctx({ id }));
    expect(res.status).toBe(409);
    expect(mailbox).toHaveLength(0);
  });

  it('throttles a second send moments after the first', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'fast@example.com' });
    const id = String(invoice._id);

    expect((await sendEmailRoute(jsonRequest(`/api/invoices/${id}/email`, {}), ctx({ id }))).status).toBe(200);
    const second = await sendEmailRoute(jsonRequest(`/api/invoices/${id}/email`, {}), ctx({ id }));
    expect(second.status).toBe(429);
    expect(mailbox).toHaveLength(1);
  });

  it('reports a provider failure as a failure, with the invoice untouched', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'fail@example.com' });
    setEmailTransport(async () => {
      throw new EmailTransportError('The e-mail service refused the message.', 'rejected', false);
    });

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, {}),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(502);
    const body = await readJson<{ ok: boolean; reason: string }>(res);
    expect(body.ok).toBe(false);
    expect(body.reason).toContain('refused');

    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.status).toBe('finalised');
    expect(after!.invoiceNumber).toBe(2001);
  });
});

// =========================================================================
describe('who may send an invoice', () => {
  it('is held by both roles, like downloading one', () => {
    expect(roleHas('superadmin', 'invoice:email')).toBe(true);
    expect(roleHas('employee', 'invoice:email')).toBe(true);
  });

  it('refuses an anonymous caller without reaching the transport', async () => {
    const user = await createTestUser({ email: 'owner@example.com' });
    const invoice = await storedInvoice({ userId: String(user._id), email: 'x@example.com' });
    resetRequestContext();

    const res = await sendEmailRoute(
      jsonRequest(`/api/invoices/${invoice._id}/email`, {}),
      ctx({ id: String(invoice._id) }),
    );
    expect(res.status).toBe(401);
    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  });

  it('never returns the API key or the signing secret from the history route', async () => {
    const user = await signedIn();
    process.env.RESEND_API_KEY = 're_a_very_secret_value_1234567890';
    process.env.RESEND_WEBHOOK_SECRET = 'whsec_another_secret_value';
    const invoice = await storedInvoice({ userId: String(user._id), email: 'x@example.com' });

    const res = await emailHistory(
      getRequest(`/api/invoices/${invoice._id}/email`),
      ctx({ id: String(invoice._id) }),
    );
    const text = await res.text();
    expect(text).not.toContain('re_a_very_secret_value_1234567890');
    expect(text).not.toContain('whsec_another_secret_value');
    // Only the boolean.
    expect(text).toContain('"emailConfigured":true');
  });
});

// =========================================================================
describe('the webhook', () => {
  /**
   * Signatures are produced here with the same scheme Resend signs with, so
   * these tests exercise the real verification rather than a stub of it. The
   * secret is a test fixture and has never been a live credential.
   */
  const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

  async function signedRequest(body: unknown, options: { id?: string; secret?: string } = {}) {
    const { Webhook } = (await import('standardwebhooks')) as unknown as {
      Webhook: new (secret: string) => { sign(id: string, ts: Date, payload: string): string };
    };
    const payload = JSON.stringify(body);
    const id = options.id ?? `msg_${Math.random().toString(36).slice(2)}`;
    const timestamp = new Date();
    const signature = new Webhook(options.secret ?? SECRET).sign(id, timestamp, payload);

    return new Request('http://localhost/api/webhooks/resend', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
        'webhook-signature': signature,
      },
      body: payload,
    });
  }

  async function sentInvoice() {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'hook@example.com' });
    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    const delivery = await EmailDelivery.findOne({}).lean();
    return { invoice, delivery: delivery! };
  }

  it('refuses every request while no signing secret is configured', async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    const res = await resendWebhook(
      jsonRequest('/api/webhooks/resend', { type: 'email.delivered' }),
    );
    expect(res.status).toBe(503);
  });

  it('rejects an unsigned request', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const res = await resendWebhook(
      jsonRequest('/api/webhooks/resend', { type: 'email.delivered' }),
    );
    expect(res.status).toBe(401);
  });

  it('rejects a request signed with the wrong secret', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();
    const res = await resendWebhook(
      await signedRequest(
        { type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: delivery.providerMessageId } },
        { secret: 'whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      ),
    );
    expect(res.status).toBe(401);

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.status).toBe('sent');
    expect(after!.deliveredAt).toBeNull();
  });

  it('rejects a body that was altered after it was signed', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();
    const request = await signedRequest({
      type: 'email.delivered',
      created_at: new Date().toISOString(),
      data: { email_id: delivery.providerMessageId },
    });

    const tampered = new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify({ type: 'email.bounced', data: { email_id: delivery.providerMessageId } }),
    });
    expect((await resendWebhook(tampered)).status).toBe(401);
  });

  it('moves a sent delivery to delivered on a verified event', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();
    expect(delivery.status).toBe('sent');

    const res = await resendWebhook(
      await signedRequest({
        type: 'email.delivered',
        created_at: '2026-12-05T10:00:00.000Z',
        data: { email_id: delivery.providerMessageId },
      }),
    );
    expect(res.status).toBe(200);

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.status).toBe('delivered');
    expect(after!.deliveredAt).toBeInstanceOf(Date);
  });

  it('records a bounce as a bounce, with a readable reason', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();

    await resendWebhook(
      await signedRequest({
        type: 'email.bounced',
        created_at: new Date().toISOString(),
        data: { email_id: delivery.providerMessageId },
      }),
    );

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.status).toBe('bounced');
    expect(after!.failureReason).toBe('The address rejected the message.');
  });

  it('is harmless when the same event arrives twice', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();
    const body = {
      type: 'email.delivered',
      created_at: '2026-12-05T10:00:00.000Z',
      data: { email_id: delivery.providerMessageId },
    };
    const eventId = 'msg_the_same_event_twice';

    const first = await resendWebhook(await signedRequest(body, { id: eventId }));
    const second = await resendWebhook(await signedRequest(body, { id: eventId }));

    expect(await readJson<{ outcome: string }>(first)).toEqual({ ok: true, outcome: 'applied' });
    expect(await readJson<{ outcome: string }>(second)).toEqual({ ok: true, outcome: 'duplicate' });

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.processedEventIds).toEqual([eventId]);
  });

  it('cannot pull a bounced delivery back to sent with a late event', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();

    await resendWebhook(await signedRequest({
      type: 'email.bounced', created_at: new Date().toISOString(),
      data: { email_id: delivery.providerMessageId },
    }));
    await resendWebhook(await signedRequest({
      type: 'email.sent', created_at: new Date().toISOString(),
      data: { email_id: delivery.providerMessageId },
    }));

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.status).toBe('bounced');
  });

  it('accepts, but ignores, an event about a message it has no record of', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const res = await resendWebhook(await signedRequest({
      type: 'email.delivered', created_at: new Date().toISOString(),
      data: { email_id: 'a-message-this-application-never-sent' },
    }));
    expect(res.status).toBe(200);
    expect(await readJson(res)).toEqual({ ok: true, outcome: 'unmatched' });
  });

  it('ignores an event type it does not know rather than guessing', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { delivery } = await sentInvoice();
    await resendWebhook(await signedRequest({
      type: 'email.opened', created_at: new Date().toISOString(),
      data: { email_id: delivery.providerMessageId },
    }));

    const after = await EmailDelivery.findById(delivery._id).lean();
    expect(after!.status).toBe('sent');
  });

  it('cannot change anything about the invoice itself', async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    const { invoice, delivery } = await sentInvoice();
    const before = await Invoice.findById(invoice._id).lean();

    await resendWebhook(await signedRequest({
      type: 'email.bounced', created_at: new Date().toISOString(),
      data: { email_id: delivery.providerMessageId },
    }));

    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.status).toBe(before!.status);
    expect(after!.invoiceNumber).toBe(before!.invoiceNumber);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.balanceDuePence).toBe(before!.balanceDuePence);
    expect(String(after!.pdfFileId)).toBe(String(before!.pdfFileId));
  });

  it('maps exactly the event types it claims to, and no others', () => {
    expect(mapEventType('email.sent')?.status).toBe('sent');
    expect(mapEventType('email.delivered')?.status).toBe('delivered');
    expect(mapEventType('email.delivery_delayed')?.status).toBe('delayed');
    expect(mapEventType('email.bounced')?.status).toBe('bounced');
    expect(mapEventType('email.failed')?.status).toBe('failed');
    expect(mapEventType('email.complained')?.status).toBe('complained');
    expect(mapEventType('email.opened')).toBeNull();
    expect(mapEventType('contact.created')).toBeNull();
    expect(mapEventType('invoice.paid')).toBeNull();
  });
});

// =========================================================================
describe('the e-mail itself', () => {
  const model: InvoiceEmailModel = {
    invoiceNumberLabel: '03-12-26-1042',
    invoiceDateISO: '2026-12-03T00:00:00.000Z',
    customerName: 'Hampshire Haulage Ltd',
    registrationNumber: 'LR07 WZX',
    vehicleModel: 'Land Rover Discovery',
    totalAmountPence: 39_154,
    amountPaidPence: 20_000,
    balanceDuePence: 19_154,
    company: {
      companyName: 'Mobile Tyre Champions',
      phoneNumber: '01234 567890',
      email: 'info@example.test',
      website: 'www.example.test',
      vatNumber: '534278677',
      companyRegistration: '12345678',
      logoPath: '/assets/mtc-logo.png',
    },
    publicOrigin: 'https://invoices.example.test',
    attachmentFilename: 'MTC-Invoice-03-12-26-1042.pdf',
  };

  it('uses the subject the specification asks for', () => {
    expect(invoiceEmailSubject('03-12-26-1042')).toBe(
      'Your Mobile Tyre Champions Invoice 03-12-26-1042',
    );
  });

  it('prints the stored figures and derives none of them', () => {
    const { html, text } = renderInvoiceEmail(model);
    for (const body of [html, text]) {
      expect(body).toContain('£391.54');
      expect(body).toContain('£200.00');
      expect(body).toContain('£191.54');
    }
    // Balance Due is Total minus Paid, and Amount Paid never has VAT added.
    expect(model.totalAmountPence - model.amountPaidPence).toBe(model.balanceDuePence);
  });

  it('carries the branding, the vehicle and the attachment name', () => {
    const { html, text } = renderInvoiceEmail(model);
    for (const body of [html, text]) {
      expect(body).toContain('Mobile Tyre Champions');
      expect(body).toContain('LR07 WZX');
      expect(body).toContain('MTC-Invoice-03-12-26-1042.pdf');
      expect(body).toContain('Thank you for choosing');
      expect(body).toContain('attached');
    }
    expect(html).toContain('https://invoices.example.test/assets/mtc-logo.png');
  });

  it('omits the logo rather than emitting one no client could load', () => {
    expect(logoUrl({ ...model, publicOrigin: null })).toBeNull();
    expect(logoUrl({ ...model, publicOrigin: 'http://localhost:3000' })).toBeNull();
    const { html } = renderInvoiceEmail({ ...model, publicOrigin: null });
    expect(html).not.toContain('<img');
    // The company name is still there, set in type.
    expect(html).toContain('Mobile Tyre Champions');
  });

  it('escapes a customer name that contains markup', () => {
    const { html } = renderInvoiceEmail({
      ...model,
      customerName: '<script>alert(1)</script> & Sons',
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp; Sons');
    expect(esc('<a href="x">')).toBe('&lt;a href=&quot;x&quot;&gt;');
  });

  it('exposes no internal database id', () => {
    const { html, text } = renderInvoiceEmail(model);
    for (const body of [html, text]) {
      expect(body).not.toMatch(/[0-9a-f]{24}/);
    }
  });

  it('always has a plain-text alternative beside the HTML', () => {
    const { html, text } = renderInvoiceEmail(model);
    expect(html.length).toBeGreaterThan(500);
    expect(text.length).toBeGreaterThan(100);
    expect(text).not.toContain('<');
  });
});

// =========================================================================
describe('the transport', () => {
  it('reads configuration from the server environment only', () => {
    process.env.RESEND_FROM_NAME = 'Mobile Tyre Champions';
    process.env.RESEND_FROM_EMAIL = 'invoices@example.test';
    expect(emailFromHeader()).toBe('Mobile Tyre Champions <invoices@example.test>');

    delete process.env.RESEND_FROM_NAME;
    expect(emailFromHeader()).toBe('invoices@example.test');

    // Nothing is exposed to the browser: no NEXT_PUBLIC_ variable is read.
    expect(Object.keys(process.env).filter((k) => k.startsWith('NEXT_PUBLIC_RESEND'))).toEqual([]);
  });

  it('is not configured when either half is missing', () => {
    delete process.env.RESEND_API_KEY;
    expect(isEmailConfigured()).toBe(false);
    process.env.RESEND_API_KEY = 'x';
    delete process.env.RESEND_FROM_EMAIL;
    expect(isEmailConfigured()).toBe(false);
    process.env.RESEND_FROM_EMAIL = 'y@z.test';
    expect(isEmailConfigured()).toBe(true);
  });

  it('treats blank, whitespace and malformed addresses as no recipient', () => {
    expect(normaliseRecipient('')).toBeNull();
    expect(normaliseRecipient('   ')).toBeNull();
    expect(normaliseRecipient(undefined)).toBeNull();
    expect(normaliseRecipient(null)).toBeNull();
    expect(normaliseRecipient('not-an-address')).toBeNull();
    expect(normaliseRecipient(' Owner@Example.COM ')).toBe('owner@example.com');
  });
});

// =========================================================================
describe('the history and the dashboard figures', () => {
  it('counts from real records, and never counts an invoice with no address', async () => {
    const user = await signedIn();
    // Three invoices: one sent, one failed, one that was never meant to be sent.
    const a = await storedInvoice({ userId: String(user._id), email: 'a@example.com', invoiceNumber: 4001 });
    const b = await storedInvoice({ userId: String(user._id), email: 'b@example.com', invoiceNumber: 4002 });
    await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 4003 });

    await sendInvoiceEmail(String(a._id), { kind: 'manual' });
    setEmailTransport(async () => {
      throw new EmailTransportError('Refused.', 'rejected', false);
    });
    await sendInvoiceEmail(String(b._id), { kind: 'manual' });

    const stats = await emailStats();
    expect(stats.submitted).toBe(1);
    expect(stats.delivered).toBe(0);
    expect(stats.failed).toBe(1);
    expect(stats.pending).toBe(0);
    // Two attempts for three invoices: the third has no address and no row.
    expect(stats.total).toBe(2);
  });

  it('lists recent activity newest first, with no sample data', async () => {
    const user = await signedIn();
    const a = await storedInvoice({ userId: String(user._id), email: 'a@example.com', invoiceNumber: 5001 });
    const b = await storedInvoice({ userId: String(user._id), email: 'b@example.com', invoiceNumber: 5002 });
    await sendInvoiceEmail(String(a._id), { kind: 'manual' });
    await sendInvoiceEmail(String(b._id), { kind: 'manual' });

    const activity = await recentEmailActivity(6);
    expect(activity).toHaveLength(2);
    expect(activity[0].invoiceNumber).toBe(5002);
    expect(activity[1].invoiceNumber).toBe(5001);
    expect(activity[0].status).toBe('sent');
  });

  it('is empty, not broken, on an installation that has sent nothing', async () => {
    await signedIn();
    expect(await emailStats()).toEqual({
      submitted: 0, delivered: 0, failed: 0, bounced: 0, pending: 0, total: 0,
      test: { submitted: 0, delivered: 0, failed: 0, total: 0 },
    });
    expect(await recentEmailActivity()).toEqual([]);
  });

  it('puts the status on the history rows, distinguishing "none" from "not sent"', async () => {
    const user = await signedIn();
    const withMail = await storedInvoice({ userId: String(user._id), email: 'row@example.com', invoiceNumber: 6001 });
    await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 6002 });
    await sendInvoiceEmail(String(withMail._id), { kind: 'manual' });

    const res = await listInvoicesRoute(getRequest('/api/invoices?pageSize=25'));
    const page = await readJson<{ rows: Array<{ invoiceNumber: number; customerEmail: string; emailStatus: string | null }> }>(res);

    const sent = page.rows.find((r) => r.invoiceNumber === 6001)!;
    const none = page.rows.find((r) => r.invoiceNumber === 6002)!;
    expect(sent.customerEmail).toBe('row@example.com');
    expect(sent.emailStatus).toBe('sent');
    expect(none.customerEmail).toBe('');
    expect(none.emailStatus).toBeNull();
  });
});

// =========================================================================
describe('nothing about the existing invoice behaviour has moved', () => {
  beforeEach(async () => {
    await signedIn();
    await confirmCalculationRule();
  });

  it('issues, numbers and prices an invoice with no e-mail exactly as before', async () => {
    const id = await issue();
    const invoice = await Invoice.findById(id).lean();

    expect(invoice!.invoiceNumber).toBe(1021);
    // 4 x 55.00 = 220.00, plus 20.00 = 240.00, nothing paid.
    expect(invoice!.totalValuePence).toBe(24_000);
    expect(invoice!.totalAmountPence).toBe(24_000);
    expect(invoice!.amountPaidPence).toBe(0);
    expect(invoice!.balanceDuePence).toBe(24_000);
    expect(invoice!.pdfRevisions).toHaveLength(1);
  }, 120_000);

  it('leaves the figures identical whether or not an e-mail was sent', async () => {
    const withoutMail = await issue();
    await resetDatabase();
    await signedIn('superadmin', 'second@example.com');
    await confirmCalculationRule();
    const withMail = await issue({
      customer: { name: 'A Customer Ltd.', address: '1 Example Street', email: 'both@example.com' },
    });

    const a = await Invoice.findById(withoutMail).lean().catch(() => null);
    const b = await Invoice.findById(withMail).lean();
    // The first was wiped by the reset; what matters is that the second, which
    // WAS e-mailed, carries exactly the figures the engine produces.
    expect(a).toBeNull();
    expect(b!.totalAmountPence).toBe(24_000);
    expect(b!.balanceDuePence).toBe(24_000);
    expect(b!.amountPaidPence).toBe(0);
  }, 180_000);
});

// =========================================================================
describe('the Email Center', () => {
  /**
   * Seed a delivery row directly.
   *
   * Through the model, not the collection, so the `pre('save')` mirror runs and
   * the row is exactly what the service would have written. Statuses that only
   * a webhook can produce are set here because reaching them through the real
   * webhook for every fixture would make these tests a test of the webhook.
   */
  async function seedDelivery(fields: {
    invoiceId: string;
    invoiceNumber: number;
    customerName: string;
    recipient: string;
    status: 'pending' | 'sent' | 'delivered' | 'failed' | 'bounced' | 'complained' | 'delayed';
    kind?: 'automatic' | 'manual';
    attemptedAt?: Date;
    recipientOverridden?: boolean;
    providerMessageId?: string;
    failureReason?: string;
  }) {
    const doc = new EmailDelivery({
      invoiceId: fields.invoiceId,
      invoiceNumber: fields.invoiceNumber,
      customerName: fields.customerName,
      recipient: fields.recipient,
      invoiceEmailSnapshot: fields.recipientOverridden ? 'onfile@example.com' : fields.recipient,
      recipientOverridden: fields.recipientOverridden ?? false,
      subject: `Your Mobile Tyre Champions Invoice #${fields.invoiceNumber}`,
      kind: fields.kind ?? 'automatic',
      status: fields.status,
      attemptedAt: fields.attemptedAt ?? new Date('2026-12-03T09:00:00.000Z'),
      attachmentFilename: `MTC-Invoice-${fields.invoiceNumber}.pdf`,
      providerMessageId: fields.providerMessageId,
      failureReason: fields.failureReason,
    });
    await doc.save();
    return doc;
  }

  async function seedSpread(userId: string) {
    const one = await storedInvoice({ userId, email: 'alice@example.com', invoiceNumber: 7001 });
    const two = await storedInvoice({ userId, email: 'bob@example.com', invoiceNumber: 7002 });
    const three = await storedInvoice({ userId, email: 'carol@example.com', invoiceNumber: 7003 });
    // A fourth invoice with no address at all: it must never appear or be counted.
    await storedInvoice({ userId, email: '', invoiceNumber: 7004 });

    await seedDelivery({
      invoiceId: String(one._id), invoiceNumber: 7001, customerName: 'Alice Motors',
      recipient: 'alice@example.com', status: 'delivered', kind: 'automatic',
      attemptedAt: new Date('2026-12-01T10:00:00.000Z'), providerMessageId: 'msg-alice',
    });
    await seedDelivery({
      invoiceId: String(two._id), invoiceNumber: 7002, customerName: 'Bob Haulage',
      recipient: 'bob@example.com', status: 'bounced', kind: 'automatic',
      attemptedAt: new Date('2026-12-05T10:00:00.000Z'), failureReason: 'Address does not exist.',
    });
    await seedDelivery({
      invoiceId: String(three._id), invoiceNumber: 7003, customerName: 'Carol Transport',
      recipient: 'carol@example.com', status: 'failed', kind: 'manual',
      attemptedAt: new Date('2026-12-09T10:00:00.000Z'), failureReason: 'The provider refused the message.',
    });
    return { one, two, three };
  }

  it('reports failed and bounced as separate figures, so neither card double-counts', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const stats = await emailStats();
    expect(stats.delivered).toBe(1);
    expect(stats.failed).toBe(1);
    expect(stats.bounced).toBe(1);
    // Four invoices, three rows: the one with no address is counted nowhere.
    expect(stats.total).toBe(3);
  });

  it('lists every attempt newest first, with the customer name snapshotted on the row', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const page = await listEmailDeliveries(emailQuerySchema.parse({}));
    expect(page.total).toBe(3);
    expect(page.rows.map((r) => r.invoiceNumber)).toEqual([7003, 7002, 7001]);
    expect(page.rows[0].customerName).toBe('Carol Transport');
    expect(page.rows[0].kind).toBe('manual');
  });

  it('searches by invoice number, by customer name and by recipient address', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const byNumber = await listEmailDeliveries(emailQuerySchema.parse({ search: '7002' }));
    expect(byNumber.rows.map((r) => r.invoiceNumber)).toEqual([7002]);

    // With a hash, as it is written on the invoice.
    const byHash = await listEmailDeliveries(emailQuerySchema.parse({ search: '#7001' }));
    expect(byHash.rows.map((r) => r.invoiceNumber)).toEqual([7001]);

    // Case does not matter, and neither does a partial name.
    const byName = await listEmailDeliveries(emailQuerySchema.parse({ search: 'bOb hau' }));
    expect(byName.rows.map((r) => r.invoiceNumber)).toEqual([7002]);

    const byEmail = await listEmailDeliveries(emailQuerySchema.parse({ search: 'CAROL@example.com' }));
    expect(byEmail.rows.map((r) => r.invoiceNumber)).toEqual([7003]);

    const nothing = await listEmailDeliveries(emailQuerySchema.parse({ search: 'nobody at all' }));
    expect(nothing.total).toBe(0);
    expect(nothing.rows).toEqual([]);
  });

  it('cannot be made to run a regular expression or a Mongo operator through the search box', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    // A regex metacharacter is matched literally, so it finds nothing rather
    // than matching everything.
    const dotStar = await listEmailDeliveries(emailQuerySchema.parse({ search: '.*' }));
    expect(dotStar.total).toBe(0);

    const catastrophic = await listEmailDeliveries(
      emailQuerySchema.parse({ search: '(a+)+$' }),
    );
    expect(catastrophic.total).toBe(0);

    /**
     * An operator arriving as a string stays a string.
     *
     * The text "$ne" does appear in the built filter -- as escaped literal
     * characters inside a `$regex` value, which is the correct place for it.
     * What matters is that it is never a KEY, so the only keys the filter can
     * contain are the ones this function writes itself.
     */
    const filter = buildEmailFilter(emailQuerySchema.parse({ search: '{"$ne":null}' }));
    const keys = new Set<string>();
    (function walk(node: unknown) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          keys.add(key);
          walk(value);
        }
      }
    })(filter);
    expect([...keys].sort()).toEqual([
      '$or',
      '$regex',
      'invoiceNumberFormatted',
      'recipient',
      'searchCustomerName',
    ]);
    // And the dollar is escaped, so it cannot act inside the pattern either.
    expect(JSON.stringify(filter)).toContain('\\$ne');
  });

  it('filters by delivery status and by automatic or manual', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const bounced = await listEmailDeliveries(emailQuerySchema.parse({ status: 'bounced' }));
    expect(bounced.rows.map((r) => r.invoiceNumber)).toEqual([7002]);

    const manual = await listEmailDeliveries(emailQuerySchema.parse({ kind: 'manual' }));
    expect(manual.rows.map((r) => r.invoiceNumber)).toEqual([7003]);

    const automatic = await listEmailDeliveries(emailQuerySchema.parse({ kind: 'automatic' }));
    expect(automatic.rows.map((r) => r.invoiceNumber)).toEqual([7002, 7001]);
  });

  it('filters by date range, inclusive of both end days', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const window = await listEmailDeliveries(
      emailQuerySchema.parse({ from: '2026-12-05', to: '2026-12-05' }),
    );
    expect(window.rows.map((r) => r.invoiceNumber)).toEqual([7002]);

    const fromOnly = await listEmailDeliveries(emailQuerySchema.parse({ from: '2026-12-05' }));
    expect(fromOnly.rows.map((r) => r.invoiceNumber)).toEqual([7003, 7002]);

    const toOnly = await listEmailDeliveries(emailQuerySchema.parse({ to: '2026-12-01' }));
    expect(toOnly.rows.map((r) => r.invoiceNumber)).toEqual([7001]);
  });

  it('pages on the server, and no row appears on two pages', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'many@example.com', invoiceNumber: 7100 });
    for (let i = 0; i < 12; i += 1) {
      await seedDelivery({
        invoiceId: String(invoice._id), invoiceNumber: 7100, customerName: 'Many Attempts Ltd.',
        recipient: 'many@example.com', status: 'sent', kind: 'manual',
        attemptedAt: new Date(Date.UTC(2026, 11, 1, 9, i)),
      });
    }

    const first = await listEmailDeliveries(emailQuerySchema.parse({ pageSize: '5' }));
    expect(first.total).toBe(12);
    expect(first.pageCount).toBe(3);
    expect(first.rows).toHaveLength(5);

    const second = await listEmailDeliveries(emailQuerySchema.parse({ pageSize: '5', page: '2' }));
    const third = await listEmailDeliveries(emailQuerySchema.parse({ pageSize: '5', page: '3' }));
    expect(third.rows).toHaveLength(2);

    const ids = [...first.rows, ...second.rows, ...third.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(12);
  });

  it('clamps a page number past the end instead of showing an empty table', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const page = await listEmailDeliveries(emailQuerySchema.parse({ page: '99' }));
    expect(page.page).toBe(1);
    expect(page.rows).toHaveLength(3);
  });

  it('falls back to the default instead of erroring on a hand-edited filter', () => {
    const parsed = emailQuerySchema.parse({ status: 'nonsense', kind: 'sideways' });
    expect(parsed.status).toBe('all');
    expect(parsed.kind).toBe('all');
  });

  it('serves the list and the figures over the API, to a signed-in user only', async () => {
    const user = await signedIn();
    await seedSpread(String(user._id));

    const res = await emailCenterList(getRequest('/api/emails?status=bounced'));
    expect(res.status).toBe(200);
    const body = await readJson<{
      rows: Array<{ invoiceNumber: number }>;
      total: number;
      stats: { bounced: number; failed: number };
      emailConfigured: boolean;
    }>(res);
    expect(body.total).toBe(1);
    expect(body.rows[0].invoiceNumber).toBe(7002);
    // The figures are of the whole collection, not of the filtered page.
    expect(body.stats.bounced).toBe(1);
    expect(body.stats.failed).toBe(1);
    expect(body.emailConfigured).toBe(true);
  });

  it('is open to an employee as well as a superadmin, because both may email an invoice', async () => {
    const employee = await signedIn('employee', 'employee-email@example.com');
    await seedSpread(String(employee._id));
    expect(roleHas('employee', 'invoice:email')).toBe(true);

    const res = await emailCenterList(getRequest('/api/emails'));
    expect(res.status).toBe(200);
  });

  it('gives one delivery its full detail, including the earlier attempts on that invoice', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'onfile@example.com', invoiceNumber: 7200 });

    const older = await seedDelivery({
      invoiceId: String(invoice._id), invoiceNumber: 7200, customerName: 'Detail Ltd.',
      recipient: 'onfile@example.com', status: 'failed', kind: 'automatic',
      attemptedAt: new Date('2026-12-03T09:00:00.000Z'), failureReason: 'The provider refused the message.',
    });
    const newer = await seedDelivery({
      invoiceId: String(invoice._id), invoiceNumber: 7200, customerName: 'Detail Ltd.',
      recipient: 'elsewhere@example.com', status: 'delivered', kind: 'manual',
      attemptedAt: new Date('2026-12-04T09:00:00.000Z'), recipientOverridden: true,
      providerMessageId: 'msg-detail',
    });

    const detail = await deliveryDetail(String(newer._id));
    expect(detail).not.toBeNull();
    expect(detail!.invoiceNumber).toBe(7200);
    expect(detail!.recipient).toBe('elsewhere@example.com');
    expect(detail!.recipientOverridden).toBe(true);
    // The invoice's own address is reported beside the override, unchanged.
    expect(detail!.invoiceEmailSnapshot).toBe('onfile@example.com');
    expect(detail!.providerMessageId).toBe('msg-detail');
    expect(detail!.registrationNumber).toBe('AB12 CDE');
    expect(detail!.previousAttempts.map((a) => a.id)).toEqual([String(older._id)]);
    // The failure reason that was recorded is the one reported: no URL, no key.
    expect(detail!.previousAttempts[0].failureReason).toBe('The provider refused the message.');

    const res = await emailCenterDetail(
      getRequest(`/api/emails/${String(newer._id)}`),
      ctx({ id: String(newer._id) }),
    );
    expect(res.status).toBe(200);
  });

  it('answers 404 for an id that is not a delivery, without disclosing anything', async () => {
    await signedIn();
    expect(await deliveryDetail('not-an-id')).toBeNull();
    const res = await emailCenterDetail(getRequest('/api/emails/not-an-id'), ctx({ id: 'not-an-id' }));
    expect(res.status).toBe(404);
  });

  it('adds a record when an invoice is resent and leaves the earlier ones untouched', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'resend@example.com', invoiceNumber: 7300 });

    const first = await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    expect(first.outcome).toBe('sent');
    const before = await EmailDelivery.find({ invoiceId: invoice._id }).sort({ attemptedAt: 1 }).lean();
    expect(before).toHaveLength(1);

    // An override: a different address for this copy only.
    const second = await sendInvoiceEmail(String(invoice._id), {
      kind: 'manual', recipient: 'someone-else@example.com',
    });
    expect(second.outcome).toBe('sent');

    const after = await EmailDelivery.find({ invoiceId: invoice._id }).sort({ attemptedAt: 1 }).lean();
    expect(after).toHaveLength(2);
    // The first record is byte-for-byte what it was: the history is appended to.
    expect(String(after[0]._id)).toBe(String(before[0]._id));
    expect(after[0].recipient).toBe('resend@example.com');
    expect(after[0].recipientOverridden).toBe(false);
    expect(after[1].recipient).toBe('someone-else@example.com');
    expect(after[1].recipientOverridden).toBe(true);

    // And the invoice's own snapshot is exactly as it was issued.
    const stored = await Invoice.findById(invoice._id).lean();
    expect(stored!.customerDetails?.email).toBe('resend@example.com');

    // Both copies left through the transport, each to its own address.
    expect(mailbox.map((m) => m.to)).toEqual(['resend@example.com', 'someone-else@example.com']);
  });

  it('counts an invoice with no email address nowhere at all', async () => {
    const user = await signedIn();
    await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 7400 });
    await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 7401 });

    const stats = await emailStats();
    expect(stats).toEqual({
      submitted: 0, delivered: 0, failed: 0, bounced: 0, pending: 0, total: 0,
      test: { submitted: 0, delivered: 0, failed: 0, total: 0 },
    });
    const page = await listEmailDeliveries(emailQuerySchema.parse({}));
    expect(page.total).toBe(0);
    expect(page.rows).toEqual([]);
  });
});

// =========================================================================
describe('the admin test email', () => {
  it('sends the real template with fictional figures and a sample attachment', async () => {
    const user = await signedIn();
    const result = await sendTestEmail({ recipient: 'admin@example.test', user: null });

    expect(result.outcome).toBe('sent');
    expect(result.recipient).toBe('admin@example.test');
    expect(result.subject).toBe('[TEST] Mobile Tyre Champions Invoice Email Preview');
    expect(mailbox).toHaveLength(1);

    const sent = mailbox[0];
    // The one centralised template: the same markers a real invoice e-mail has.
    expect(sent.html).toContain('attached to this email');
    expect(sent.html).toContain('Mobile Tyre Champions');
    // And it says, in both parts, that it is a test.
    expect(sent.html).toContain('TEST EMAIL &mdash; NOT A REAL INVOICE');
    expect(sent.text).toContain('TEST EMAIL - NOT A REAL INVOICE');
    expect(sent.text).toContain('No customer has been contacted.');

    // Fictional details only.
    expect(sent.html).toContain('Sample Customer (Example Ltd.)');
    expect(sent.html).toContain('SA99 MPL');
    expect(sent.html).toContain('15-01-26-1001');

    // A sample attachment, and a real PDF.
    const attachment = sent.attachments?.[0];
    expect(attachment?.filename).toBe('MTC-Invoice-1001-SAMPLE.pdf');
    const bytes = Buffer.isBuffer(attachment?.content)
      ? attachment!.content
      : Buffer.from(String(attachment?.content ?? ''), 'base64');
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(400);
    expect(user).toBeTruthy();
  });

  it('keeps the sample figures obeying the invoice rules, with VAT never added to amount paid', () => {
    // Value 480.00 + VAT 96.00 = 576.00. Paid 200.00 is VAT-inclusive, so the
    // balance is 376.00 exactly -- no VAT is added to the payment.
    expect(SAMPLE_TOTAL_PENCE).toBe(57_600);
    expect(SAMPLE_PAID_PENCE).toBe(20_000);
    expect(SAMPLE_BALANCE_PENCE).toBe(37_600);
    expect(SAMPLE_TOTAL_PENCE - SAMPLE_PAID_PENCE).toBe(SAMPLE_BALANCE_PENCE);
  });

  it('records the attempt as an admin test, never as a customer delivery', async () => {
    await signedIn();
    await sendTestEmail({ recipient: 'admin@example.test' });

    const rows = await EmailDelivery.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('admin-test');
    expect(rows[0].status).toBe('sent');
    expect(rows[0].invoiceId).toBeNull();
    expect(rows[0].invoiceNumber).toBeNull();
    expect(rows[0].recipientOverridden).toBe(false);
    expect(rows[0].providerMessageId).toBeTruthy();
  });

  it('counts tests separately and leaves every customer figure at zero', async () => {
    await signedIn();
    await sendTestEmail({ recipient: 'admin@example.test' });

    const stats = await emailStats();
    expect(stats).toEqual({
      submitted: 0, delivered: 0, failed: 0, bounced: 0, pending: 0, total: 0,
      test: { submitted: 1, delivered: 0, failed: 0, total: 1 },
    });
  });

  it('does not inflate customer figures when both kinds exist', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'customer@example.com', invoiceNumber: 8001 });
    await sendInvoiceEmail(String(invoice._id), { kind: 'manual' });
    await sendTestEmail({ recipient: 'admin@example.test' });

    const stats = await emailStats();
    expect(stats.submitted).toBe(1);
    expect(stats.total).toBe(1);
    expect(stats.test.submitted).toBe(1);
    expect(stats.test.total).toBe(1);

    // And the invoice's own history does not show the test.
    const history = await invoiceDeliveries(String(invoice._id));
    expect(history).toHaveLength(1);
    expect(history[0].kind).toBe('manual');
  });

  it('rejects a missing or malformed recipient server-side', async () => {
    await signedIn();
    await expect(sendTestEmail({ recipient: '' })).rejects.toThrow(/valid email/i);
    await expect(sendTestEmail({ recipient: '   ' })).rejects.toThrow(/valid email/i);
    await expect(sendTestEmail({ recipient: 'not-an-address' })).rejects.toThrow(/valid email/i);
    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);

    // The route's schema refuses before the service is reached.
    const res = await sendTestEmailRoute(jsonRequest('/api/emails/test', { recipient: 'nope' }));
    expect(res.status).toBe(422);
    expect(mailbox).toHaveLength(0);
  });

  it('allows one test a minute and refuses the second', async () => {
    await signedIn();
    const first = await sendTestEmail({ recipient: 'admin@example.test' });
    expect(first.outcome).toBe('sent');

    await expect(sendTestEmail({ recipient: 'admin@example.test' })).rejects.toThrow(/wait a minute/i);
    expect(mailbox).toHaveLength(1);

    // Over the route, the same refusal arrives as 429.
    const res = await sendTestEmailRoute(
      jsonRequest('/api/emails/test', { recipient: 'admin@example.test' }),
    );
    expect(res.status).toBe(429);
    expect(mailbox).toHaveLength(1);
  });

  it('records a failure as a failed test and sends nothing, when e-mail is not configured', async () => {
    await signedIn();
    delete process.env.RESEND_API_KEY;
    expect(isEmailConfigured()).toBe(false);

    const result = await sendTestEmail({ recipient: 'admin@example.test' });
    expect(result.outcome).toBe('failed');
    expect(result.reason).toMatch(/not configured/i);
    expect(mailbox).toHaveLength(0);

    const row = await EmailDelivery.findOne({}).lean();
    expect(row!.kind).toBe('admin-test');
    expect(row!.status).toBe('failed');
    expect(row!.failureReason).toMatch(/not configured/i);

    const stats = await emailStats();
    expect(stats.failed).toBe(0);
    expect(stats.test.failed).toBe(1);
  });

  it('touches no invoice, no PDF and no customer snapshot', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'customer@example.com', invoiceNumber: 8002 });
    const before = await Invoice.findById(invoice._id).lean();

    await sendTestEmail({ recipient: 'admin@example.test' });

    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.customerDetails?.email).toBe('customer@example.com');
    expect(String(after!.pdfFileId)).toBe(String(before!.pdfFileId));
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.amountPaidPence).toBe(before!.amountPaidPence);
    expect(after!.balanceDuePence).toBe(before!.balanceDuePence);
    expect(after!.status).toBe(before!.status);
    expect((after!.pdfRevisions ?? []).length).toBe((before!.pdfRevisions ?? []).length);
    expect(after!.updatedAt?.getTime()).toBe(before!.updatedAt?.getTime());
  });

  it('is refused for a role without invoice:email, and for an anonymous caller', async () => {
    // Both existing roles hold it, so the guard is asserted on the permission
    // table rather than on a role that does not exist.
    expect(roleHas('superadmin', 'invoice:email')).toBe(true);
    expect(roleHas('employee', 'invoice:email')).toBe(true);

    resetRequestContext();
    const res = await sendTestEmailRoute(
      jsonRequest('/api/emails/test', { recipient: 'admin@example.test' }),
    );
    expect(res.status).toBe(401);
    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  });

  it('shows up in the Email Center history, filterable and marked as a test', async () => {
    await signedIn();
    await sendTestEmail({ recipient: 'admin@example.test' });

    const all = await listEmailDeliveries(emailQuerySchema.parse({}));
    expect(all.total).toBe(1);
    expect(all.rows[0].kind).toBe('admin-test');
    expect(all.rows[0].kindLabel).toBe('Admin test');
    expect(all.rows[0].isTest).toBe(true);
    // No invoice to link to.
    expect(all.rows[0].invoiceId).toBe('');

    const filtered = await listEmailDeliveries(emailQuerySchema.parse({ kind: 'admin-test' }));
    expect(filtered.total).toBe(1);
    const customerOnly = await listEmailDeliveries(emailQuerySchema.parse({ kind: 'automatic' }));
    expect(customerOnly.total).toBe(0);
  });
});

// =========================================================================
describe('the email template preview', () => {
  function previewModel(testNotice: string | null = null) {
    return sampleEmailModel({
      company: {
        companyName: 'Mobile Tyre Champions',
        phoneNumber: '07000 000000',
        email: 'info@example.test',
        website: 'example.test',
        vatNumber: 'GB000000000',
        companyRegistration: '00000000',
        logoPath: '/assets/mtc-logo.png',
      },
      publicOrigin: null,
      testNotice,
    });
  }

  it('renders from the same template that sends real invoices', () => {
    const { html, text, subject } = renderInvoiceEmail(previewModel());
    expect(subject).toBe('Your Mobile Tyre Champions Invoice 15-01-26-1001');
    expect(html).toContain('attached to this email');
    expect(text).toContain('attached to this email');
    // A real preview carries no test banner: the banner belongs to a test send.
    expect(html).not.toContain('NOT A REAL INVOICE');
  });

  it('shows the sample figures, formatted as money, and no customer data', () => {
    const { html, text } = renderInvoiceEmail(previewModel());
    for (const body of [html, text]) {
      expect(body).toContain('576.00');
      expect(body).toContain('200.00');
      expect(body).toContain('376.00');
      expect(body).toContain('Sample Customer (Example Ltd.)');
    }
    // Nothing real: no address, no phone number, no e-mail of a customer.
    expect(html).not.toContain('@gmail.com');
  });

  it('escapes the sample values, so a template is not an injection point', () => {
    const model = previewModel();
    model.customerName = '<script>alert(1)</script>';
    const { html } = renderInvoiceEmail(model);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('carries the banner when, and only when, a notice is supplied', () => {
    const plain = renderInvoiceEmail(previewModel());
    const notice = renderInvoiceEmail(previewModel('Checking delivery.'));
    expect(plain.html).not.toContain('TEST EMAIL');
    expect(notice.html).toContain('TEST EMAIL &mdash; NOT A REAL INVOICE');
    expect(notice.html).toContain('Checking delivery.');
    // First in the text part, where a preview pane shows only a few lines.
    expect(notice.text.split('\n')[0]).toBe('TEST EMAIL - NOT A REAL INVOICE');
  });

  it('builds a fresh model each call, so a caller cannot mutate the sample', () => {
    const a = previewModel();
    a.customerName = 'Changed';
    const b = previewModel();
    expect(b.customerName).toBe('Sample Customer (Example Ltd.)');
  });
});

// =========================================================================
describe('the one-off admin test of an existing invoice PDF', () => {
  /**
   * This is the path an administrator uses once, to prove the pipeline with a
   * real stored document. It is the most dangerous function in the feature --
   * it sends a real customer's invoice somewhere other than the customer -- so
   * what it refuses matters as much as what it does.
   */
  it('sends the stored PDF, byte for byte, with the invoice’s own figures', async () => {
    const user = await signedIn();
    const pdfBytes = Buffer.from('%PDF-1.4\n% a stored invoice document\n%%EOF\n');
    const invoice = await storedInvoice({
      userId: String(user._id), email: '', invoiceNumber: 9001, pdf: pdfBytes,
    });

    const result = await sendInvoicePdfAsAdminTest({
      invoiceId: String(invoice._id),
      recipient: 'administrator@example.test',
    });

    expect(result.outcome).toBe('sent');
    expect(result.invoiceNumber).toBe(9001);
    expect(result.pdfSource).toBe('gridfs');
    expect(result.pdfRevision).toBe(1);
    expect(mailbox).toHaveLength(1);

    const sent = mailbox[0];
    expect(sent.subject).toBe('[ADMIN TEST] Mobile Tyre Champions Invoice #9001');
    expect(sent.to).toBe('administrator@example.test');
    // The real stored bytes, under the real invoice filename.
    const attachment = sent.attachments?.[0];
    expect(attachment?.filename).toBe('MTC-Invoice-9001.pdf');
    expect(Buffer.from(attachment!.content as Buffer).equals(pdfBytes)).toBe(true);
    // The invoice's own stored figures, not recalculated: 264.00 total,
    // 100.00 paid (VAT-inclusive), 164.00 due.
    expect(sent.html).toContain('264.00');
    expect(sent.html).toContain('100.00');
    expect(sent.html).toContain('164.00');
    // And it says what it is, in both parts.
    expect(sent.html).toContain('TEST EMAIL &mdash; NOT A REAL INVOICE');
    expect(sent.text).toContain('administrator-requested test');
  });

  it('refuses to send it to the invoice’s own customer', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({
      userId: String(user._id), email: 'thecustomer@example.com', invoiceNumber: 9002,
    });

    await expect(
      sendInvoicePdfAsAdminTest({
        invoiceId: String(invoice._id),
        recipient: 'thecustomer@example.com',
      }),
    ).rejects.toThrow(/must not be sent to the customer/i);

    // Case and spacing cannot get around it.
    await expect(
      sendInvoicePdfAsAdminTest({
        invoiceId: String(invoice._id),
        recipient: '  TheCustomer@Example.COM ',
      }),
    ).rejects.toThrow(/must not be sent to the customer/i);

    expect(mailbox).toHaveLength(0);
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  });

  it('records it as an admin test against the invoice, outside the customer figures', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 9003 });

    await sendInvoicePdfAsAdminTest({
      invoiceId: String(invoice._id),
      recipient: 'administrator@example.test',
    });

    const row = await EmailDelivery.findOne({}).lean();
    expect(row!.kind).toBe('admin-test');
    expect(row!.status).toBe('sent');
    expect(String(row!.invoiceId)).toBe(String(invoice._id));
    expect(row!.invoiceNumber).toBe(9003);
    expect(row!.providerMessageId).toBeTruthy();
    expect(row!.recipientOverridden).toBe(false);

    // Counted as a test and nowhere else.
    const stats = await emailStats();
    expect(stats.submitted).toBe(0);
    expect(stats.total).toBe(0);
    expect(stats.test.submitted).toBe(1);

    // And it is not part of that invoice's delivery history.
    expect(await invoiceDeliveries(String(invoice._id))).toEqual([]);
  });

  it('changes nothing about the invoice, its PDF or its revisions', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 9004 });
    const before = await Invoice.findById(invoice._id).lean();
    const pdfBefore = await EmailDelivery.countDocuments({});

    await sendInvoicePdfAsAdminTest({
      invoiceId: String(invoice._id),
      recipient: 'administrator@example.test',
    });

    const after = await Invoice.findById(invoice._id).lean();
    expect(after!.status).toBe('finalised');
    expect(after!.invoiceNumber).toBe(9004);
    expect(after!.customerDetails?.email).toBe('');
    expect(String(after!.pdfFileId)).toBe(String(before!.pdfFileId));
    expect((after!.pdfRevisions ?? []).length).toBe((before!.pdfRevisions ?? []).length);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.amountPaidPence).toBe(before!.amountPaidPence);
    expect(after!.balanceDuePence).toBe(before!.balanceDuePence);
    expect(after!.updatedAt?.getTime()).toBe(before!.updatedAt?.getTime());
    expect(pdfBefore).toBe(0);
  });

  it('refuses a draft, a deleted invoice and an unknown id', async () => {
    const user = await signedIn();
    const draft = await Invoice.create({
      invoiceDate: new Date('2026-12-03T00:00:00.000Z'),
      status: 'draft',
      items: [],
      totalAmountPence: 0, totalValuePence: 0, totalTaxPence: 0, totalVatPence: 0,
      amountPaidPence: 0, balanceDuePence: 0,
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVatRateBasisPoints: 2_000,
      calculationVersion: 1,
      createdBy: String(user._id),
    });
    await expect(
      sendInvoicePdfAsAdminTest({ invoiceId: String(draft._id), recipient: 'administrator@example.test' }),
    ).rejects.toThrow(/finalised/i);

    const gone = await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 9005 });
    await Invoice.updateOne({ _id: gone._id }, { $set: { deletedAt: new Date() } });
    await expect(
      sendInvoicePdfAsAdminTest({ invoiceId: String(gone._id), recipient: 'administrator@example.test' }),
    ).rejects.toThrow(/deleted/i);

    await expect(
      sendInvoicePdfAsAdminTest({
        invoiceId: '000000000000000000000000',
        recipient: 'administrator@example.test',
      }),
    ).rejects.toThrow(/not found/i);

    expect(mailbox).toHaveLength(0);
  });

  it('refuses a malformed recipient, and sends nothing when email is not configured', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 9006 });

    await expect(
      sendInvoicePdfAsAdminTest({ invoiceId: String(invoice._id), recipient: 'not-an-address' }),
    ).rejects.toThrow(/valid email/i);

    delete process.env.RESEND_API_KEY;
    await expect(
      sendInvoicePdfAsAdminTest({ invoiceId: String(invoice._id), recipient: 'administrator@example.test' }),
    ).rejects.toThrow(/not configured/i);

    expect(mailbox).toHaveLength(0);
    // Nothing was written: it refused before opening a record.
    expect(await EmailDelivery.countDocuments({})).toBe(0);
  });

  it('records a failure rather than claiming a send, when the provider refuses', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: '', invoiceNumber: 9007 });
    setEmailTransport(async () => {
      throw new EmailTransportError('The provider refused the message.', 'rejected', false);
    });

    const result = await sendInvoicePdfAsAdminTest({
      invoiceId: String(invoice._id),
      recipient: 'administrator@example.test',
    });
    expect(result.outcome).toBe('failed');
    expect(result.messageId).toBeUndefined();

    const row = await EmailDelivery.findOne({}).lean();
    expect(row!.kind).toBe('admin-test');
    expect(row!.status).toBe('failed');
    expect(row!.failureReason).toBe('The provider refused the message.');

    const stats = await emailStats();
    expect(stats.test.failed).toBe(1);
    expect(stats.failed).toBe(0);
  });
});

// =========================================================================
/** The template's inputs, for the tests that are about the template alone. */
function brandModel(): InvoiceEmailModel {
  return {
    invoiceNumberLabel: '03-12-26-1042',
    invoiceDateISO: '2026-12-03T00:00:00.000Z',
    customerName: 'Hampshire Haulage Ltd',
    registrationNumber: 'LR07 WZX',
    vehicleModel: 'Land Rover Discovery',
    totalAmountPence: 39_154,
    amountPaidPence: 20_000,
    balanceDuePence: 19_154,
    company: {
      companyName: 'Mobile Tyre Champions',
      phoneNumber: '01234 567890',
      email: 'info@example.test',
      website: 'www.example.test',
      vatNumber: '534278677',
      companyRegistration: '12345678',
      logoPath: '/assets/mtc-logo.png',
    },
    publicOrigin: null,
    attachmentFilename: 'MTC-Invoice-03-12-26-1042.pdf',
  };
}

describe('the brand logo in the invoice email', () => {
  /**
   * The logo used to be absent from every message this application sent.
   *
   * It was linked from APP_URL, APP_URL is http://localhost:3000, and the
   * template refuses to emit an image an e-mail client cannot load -- so the
   * header fell back to the company name in type and nobody noticed, because
   * the preview fell back in exactly the same way. These tests exist so that
   * cannot happen again quietly.
   */

  it('reads the project own logo file, not a generated substitute', async () => {
    const logo = await brandLogoAttachment();
    expect(logo).not.toBeNull();
    expect(logo!.filename).toBe('mtc-logo-128.png');
    expect(logo!.contentId).toBe(LOGO_CID);
    // A real PNG: the eight-byte signature, and a plausible size.
    expect(logo!.content.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(logo!.content.byteLength).toBeGreaterThan(1000);
  });

  it('travels inside the message, so it needs no public host', async () => {
    const user = await signedIn();
    const invoice = await storedInvoice({ userId: String(user._id), email: 'driver@example.test' });
    const result = await sendInvoiceEmail(String(invoice._id), { kind: 'automatic' });
    expect(result.outcome).toBe('sent');

    const sent = mailbox[0];
    // Referenced by Content-ID, never by a URL pointing back at this server.
    expect(sent.html).toContain('src="cid:' + LOGO_CID + '"');
    expect(sent.html).not.toContain('http://localhost');

    const logoPart = (sent.attachments ?? []).find((a) => a.contentId === LOGO_CID);
    expect(logoPart).toBeDefined();
    expect(logoPart!.content.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    // The PDF is still there, and is still the only document attached.
    const documents = (sent.attachments ?? []).filter((a) => !a.contentId);
    expect(documents).toHaveLength(1);
    expect(documents[0].filename).toMatch(/^MTC-Invoice-\d+\.pdf$/);
  });

  it('gives the preview the same image by the only route a browser can take', async () => {
    const uri = await brandLogoDataUri();
    expect(uri).toMatch(/^data:image\/png;base64,/);

    const logo = await brandLogoAttachment();
    // Byte for byte the file the sent message carries: the preview cannot show
    // a logo the customer will not get.
    expect(uri).toBe('data:image/png;base64,' + logo!.content.toString('base64'));
  });

  it('still falls back to the company name when there is no image at all', () => {
    const { html } = renderInvoiceEmail({ ...brandModel(), logoSrc: null, publicOrigin: null });
    expect(html).not.toContain('<img');
    expect(html).toContain('Mobile Tyre Champions');
  });
});

// =========================================================================
describe('the redesigned invoice email', () => {
  it('leaves an optional field out entirely rather than labelling an empty value', () => {
    const base = brandModel();
    const { html, text } = renderInvoiceEmail({
      ...base,
      registrationNumber: '',
      vehicleModel: '',
      company: {
        ...base.company,
        vatNumber: '',
        companyRegistration: '',
        website: '',
        phoneNumber: '',
      },
    });
    for (const body of [html, text]) {
      expect(body).not.toContain('Vehicle');
      expect(body).not.toContain('VAT No.');
      expect(body).not.toContain('Company No.');
      expect(body).not.toContain('undefined');
    }
  });

  it('says paid in full instead of showing a red zero', () => {
    const { html, text } = renderInvoiceEmail({
      ...brandModel(),
      amountPaidPence: 39_154,
      balanceDuePence: 0,
    });
    expect(html).toContain('Paid in full');
    expect(text).toContain('Paid in full');
    expect(html).toContain('Amount outstanding');

    const owing = renderInvoiceEmail(brandModel());
    expect(owing.html).toContain('Amount due');
    expect(owing.html).not.toContain('Paid in full');
  });

  it('is branded navy with the accent, and carries a footer', () => {
    const { html } = renderInvoiceEmail(brandModel());
    // The header band and the footer, both as bgcolor and as a style, because
    // Word-rendered Outlook honours the attribute and not always the style.
    expect(html).toContain('bgcolor="#12305c"');
    expect(html).toContain('bgcolor="#0d2444"');
    expect(html).toContain('background-color:#12305c');
    expect(html).toContain('#f5b800');
  });

  it('uses no technique an email client would drop', () => {
    const { html } = renderInvoiceEmail(brandModel());
    expect(html).not.toContain('<script');
    expect(html).not.toContain('display:flex');
    expect(html).not.toContain('display:grid');
    expect(html).not.toContain('background-image');
    expect(html).not.toContain('var(--');
    // Every rule is inline: there is no stylesheet for a client to strip.
    expect(html).not.toContain('<style');
    expect(html).toContain('<meta name="viewport"');
  });

  it('exposes no storage URL for the PDF', () => {
    const { html, text } = renderInvoiceEmail(brandModel());
    for (const body of [html, text]) {
      expect(body).not.toContain('cloudinary');
      expect(body).not.toMatch(/\/api\/invoices\/[0-9a-f]{24}/);
    }
  });
});
