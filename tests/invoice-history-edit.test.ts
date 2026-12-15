import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { listInvoices } from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import { editorVatRatePercent, peekNextInvoiceNumber } from '@/features/invoice/service';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { GET as getInvoice, PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseInvoice } from '@/app/api/invoices/[id]/finalise/route';
import { POST as voidInvoiceRoute } from '@/app/api/invoices/[id]/void/route';
import { POST as duplicateInvoiceRoute } from '@/app/api/invoices/[id]/duplicate/route';
import { GET as downloadPdfRoute } from '@/app/api/invoices/[id]/download/route';
import {
  resetDatabase,
  createTestUser,
  confirmCalculationRule,
  jsonRequest,
  getRequest,
  ctx,
  readJson,
  draftPayload,
} from './helpers';

function baseQuery(overrides?: Record<string, unknown>) {
  return invoiceQuerySchema.parse(overrides ?? {});
}

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('Invoice History edit & Correct / Reissue workflows', () => {
  it('computes permission-aware and status-aware canEdit and canCorrect row flags', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const empA = await createTestUser({ role: 'employee', email: 'emp-a@example.com', name: 'Emp A' });
    const empB = await createTestUser({ role: 'employee', email: 'emp-b@example.com', name: 'Emp B' });

    await createSession(String(empA._id));
    const draftARes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftAId } = await readJson<{ id: string }>(draftARes);

    await createSession(String(empB._id));
    const draftBRes = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: 'Emp B Customer', address: '1 Road' } })),
    );
    const { id: draftBId } = await readJson<{ id: string }>(draftBRes);

    // Finalise draft B as superadmin
    await createSession(String(admin._id));
    const finalRes = await finaliseInvoice(
      jsonRequest(`/api/invoices/${draftBId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: draftBId }),
    );
    expect(finalRes.status).toBe(200);

    // Create & void a third invoice
    const voidTargetRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: voidTargetId } = await readJson<{ id: string }>(voidTargetRes);
    await finaliseInvoice(
      jsonRequest(`/api/invoices/${voidTargetId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: voidTargetId }),
    );
    await voidInvoiceRoute(
      jsonRequest(`/api/invoices/${voidTargetId}/void`, { reason: 'Wrong customer' }),
      ctx({ id: voidTargetId }),
    );

    const adminRows = (
      await listInvoices(baseQuery({ status: 'all' }), String(admin._id), {
        id: String(admin._id),
        role: 'superadmin',
      })
    ).rows;
    const empARows = (
      await listInvoices(baseQuery({ status: 'all' }), String(empA._id), {
        id: String(empA._id),
        role: 'employee',
      })
    ).rows;
    const empBRows = (
      await listInvoices(baseQuery({ status: 'all' }), String(empB._id), {
        id: String(empB._id),
        role: 'employee',
      })
    ).rows;
    const anonRows = (await listInvoices(baseQuery({ status: 'all' }))).rows;

    // Draft A: editable by owner empA and superadmin; NOT editable by empB or anon; never canCorrect
    expect(adminRows.find((r) => r.id === draftAId)).toMatchObject({ canEdit: true, canCorrect: false });
    expect(empARows.find((r) => r.id === draftAId)).toMatchObject({ canEdit: true, canCorrect: false });
    expect(empBRows.find((r) => r.id === draftAId)).toMatchObject({ canEdit: false, canCorrect: false });
    expect(anonRows.find((r) => r.id === draftAId)).toMatchObject({ canEdit: false, canCorrect: false });

    // Finalised B: immutable (canEdit=false) for all; canCorrect=true ONLY for superadmin
    expect(adminRows.find((r) => r.id === draftBId)).toMatchObject({ canEdit: false, canCorrect: true });
    expect(empARows.find((r) => r.id === draftBId)).toMatchObject({ canEdit: false, canCorrect: false });
    expect(empBRows.find((r) => r.id === draftBId)).toMatchObject({ canEdit: false, canCorrect: false });
    expect(anonRows.find((r) => r.id === draftBId)).toMatchObject({ canEdit: false, canCorrect: false });

    // Voided invoice: neither editable nor correctable
    expect(adminRows.find((r) => r.id === voidTargetId)).toMatchObject({ canEdit: false, canCorrect: false });
  });

  it('rejects forged capabilities on the server for unauthorised draft edits, finalised mutations, and employee voids', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const empA = await createTestUser({ role: 'employee', email: 'emp-a@example.com' });
    const empB = await createTestUser({ role: 'employee', email: 'emp-b@example.com' });

    await createSession(String(empA._id));
    const draftRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftId } = await readJson<{ id: string }>(draftRes);

    // Employee B cannot update Employee A's draft
    await createSession(String(empB._id));
    const empPut = await updateInvoice(
      jsonRequest(`/api/invoices/${draftId}`, draftPayload({ customer: { name: 'Tamper', address: '1 Rd' } }), 'PUT'),
      ctx({ id: draftId }),
    );
    expect(empPut.status).toBe(403);

    // Finalise as admin
    await createSession(String(admin._id));
    await finaliseInvoice(
      jsonRequest(`/api/invoices/${draftId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: draftId }),
    );

    // Superadmin cannot directly PUT to finalised invoice
    const adminPutFinalised = await updateInvoice(
      jsonRequest(`/api/invoices/${draftId}`, draftPayload({ customer: { name: 'Overwrite', address: '1 Rd' } }), 'PUT'),
      ctx({ id: draftId }),
    );
    expect(adminPutFinalised.status).toBe(409);

    // Employee cannot void a finalised invoice
    await createSession(String(empA._id));
    const empVoid = await voidInvoiceRoute(
      jsonRequest(`/api/invoices/${draftId}/void`, { reason: 'Should fail' }),
      ctx({ id: draftId }),
    );
    expect(empVoid.status).toBe(403);
  });

  it('updates an existing draft in-place preserving explicit 0%/5%/17.5%/20% VAT, VAT-inclusive payment, and counter', async () => {
    const emp = await createTestUser({ role: 'employee', email: 'emp@example.com' });
    await createSession(String(emp._id));

    const startNext = await peekNextInvoiceNumber();
    const initialRes = await createInvoice(
      jsonRequest(
        '/api/invoices',
        draftPayload({
          items: [
            { partNumber: 'P-ZERO', description: 'Zero VAT item', quantity: '2', price: '50.00', vatRateBasisPoints: '0' },
            { partNumber: 'P-TWENTY', description: 'Standard VAT item', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
          ],
          amountPaid: '50.00',
        }),
      ),
    );
    expect(initialRes.status).toBe(201);
    const { id } = await readJson<{ id: string }>(initialRes);

    // Confirm hydration of explicit 0% does NOT revert to 20%
    const loaded = await Invoice.findById(id).lean();
    expect(editorVatRatePercent(loaded!.items[0]!.vatRateBasisPoints, loaded!.calculationRuleId, '20')).toBe('0');
    expect(editorVatRatePercent(loaded!.items[1]!.vatRateBasisPoints, loaded!.calculationRuleId, '20')).toBe('20');

    // Update draft with mixed VAT rates (0%, 5%, 17.5%, 20%), decimal quantity, and updated payment
    const putRes = await updateInvoice(
      jsonRequest(
        `/api/invoices/${id}`,
        {
          invoiceDate: '2026-12-06',
          vehicle: { registrationNumber: 'XY99 ZZZ', vehicleModel: 'Mercedes Sprinter', colour: 'Silver' },
          customer: { name: 'Edited Fleet Ltd.', address: '99 New Road\nLondon' },
          items: [
            { partNumber: 'P-0', description: 'Zero rate', quantity: '1', price: '100.00', vatRateBasisPoints: '0' },
            { partNumber: 'P-5', description: 'Reduced 5%', quantity: '1', price: '100.00', vatRateBasisPoints: '5' },
            { partNumber: 'P-175', description: 'Historic 17.5%', quantity: '1', price: '100.00', vatRateBasisPoints: '17.5' },
            { partNumber: 'P-20', description: 'Standard 20%', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
          ],
          amountPaid: '142.50',
        },
        'PUT',
      ),
      ctx({ id }),
    );
    expect(putRes.status).toBe(200);
    const updated = await readJson<{
      id: string;
      status: string;
      totalValuePence: number;
      totalVatPence: number;
      totalAmountPence: number;
      amountPaidPence: number;
      balanceDuePence: number;
    }>(putRes);

    // Same draft _id, still draft, no invoice number consumed
    expect(updated.id).toBe(id);
    const updatedDoc = await Invoice.findById(id).lean();
    expect(updatedDoc!.status).toBe('draft');
    expect(updatedDoc!.invoiceNumber).toBeNull();
    expect(updatedDoc!.totalValuePence).toBe(40_000); // £400.00 net
    expect(updatedDoc!.totalVatPence).toBe(4_250); // £0 + £5 + £17.50 + £20 = £42.50 VAT
    expect(updatedDoc!.totalAmountPence).toBe(44_250); // £442.50 gross
    expect(updatedDoc!.amountPaidPence).toBe(14_250); // £142.50 VAT-inclusive paid
    expect(updatedDoc!.balanceDuePence).toBe(30_000); // £442.50 - £142.50 = £300.00 due

    expect(await peekNextInvoiceNumber()).toBe(startNext);
    expect(await Invoice.countDocuments({})).toBe(1);

    // Validation errors rejected cleanly on invalid update
    const badPut = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, { ...draftPayload(), amountPaid: '-5' }, 'PUT'),
      ctx({ id }),
    );
    expect(badPut.status).toBe(422);

    // Invoice History row reflects edited details immediately and remains editable with no PDF yet
    const page = await listInvoices(baseQuery({ status: 'all' }), String(emp._id), {
      id: String(emp._id),
      role: 'employee',
    });
    expect(page.rows[0]).toMatchObject({
      id,
      customerName: 'Edited Fleet Ltd.',
      registrationNumber: 'XY99 ZZZ',
      totalAmountPence: 44_250,
      balanceDuePence: 30_000,
      hasPdf: false,
      canEdit: true,
      canCorrect: false,
    });
  });

  it('finalises an edited draft to generate & download the updated PDF, and executes Correct / Reissue cleanly', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    const draftRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: origId } = await readJson<{ id: string }>(draftRes);

    // Edit draft and finalise it (#1021)
    const fin1Payload = draftPayload({
      customer: { name: 'Finalised First Co', address: '1 Alpha Way' },
      items: [{ partNumber: 'A1', description: 'Tyre A', quantity: '2', price: '100.00', vatRateBasisPoints: '20' }],
      amountPaid: '40.00',
    });
    await updateInvoice(
      jsonRequest(`/api/invoices/${origId}`, fin1Payload, 'PUT'),
      ctx({ id: origId }),
    );
    const fin1 = await finaliseInvoice(
      jsonRequest(`/api/invoices/${origId}/finalise`, { ...fin1Payload, confirmed: true }),
      ctx({ id: origId }),
    );
    expect(fin1.status).toBe(200);
    const fin1Body = await readJson<{ invoiceNumber: number }>(fin1);
    expect(fin1Body.invoiceNumber).toBe(1021);

    // Download PDF from the issued invoice
    const dl1 = await downloadPdfRoute(getRequest(`/api/invoices/${origId}/download`), ctx({ id: origId }));
    expect(dl1.status).toBe(200);
    expect(dl1.headers.get('content-type')).toBe('application/pdf');
    expect(dl1.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    expect(dl1.headers.get('content-disposition')).toMatch(
      new RegExp(`MTC-Invoice-\\d{2}-\\d{2}-\\d{2}-${fin1Body.invoiceNumber}\\.pdf`),
    );
    const dl1Bytes = Buffer.from(await dl1.arrayBuffer());
    expect(dl1Bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // Correct / Reissue workflow: Void original with reason -> Duplicate into new draft -> Edit -> Finalise (#1022)
    const voidRes = await voidInvoiceRoute(
      jsonRequest(`/api/invoices/${origId}/void`, { reason: 'Customer requested updated registration and price' }),
      ctx({ id: origId }),
    );
    expect(voidRes.status).toBe(200);

    const dupRes = await duplicateInvoiceRoute(
      jsonRequest(`/api/invoices/${origId}/duplicate`),
      ctx({ id: origId }),
    );
    expect(dupRes.status).toBe(201);
    const { id: replacementId } = await readJson<{ id: string }>(dupRes);
    expect(replacementId).not.toBe(origId);

    const loadedReplacement = await getInvoice(getRequest(`/api/invoices/${replacementId}`), ctx({ id: replacementId }));
    const replacementJson = await readJson<{
      status: string;
      invoiceNumber: number | null;
      model: { amountPaidPence: number };
    }>(loadedReplacement);
    expect(replacementJson.status).toBe('draft');
    expect(replacementJson.invoiceNumber).toBeNull();
    // Payment is never silently transferred onto the new draft
    expect(replacementJson.model.amountPaidPence).toBe(0);

    const fin2Payload = draftPayload({
      customer: { name: 'Reissued Second Co', address: '2 Beta Way' },
      vehicle: { registrationNumber: 'RE22 NEW', vehicleModel: 'Transit Custom', colour: 'Blue' },
      items: [{ partNumber: 'B1', description: 'Updated Tyre B', quantity: '3', price: '110.00', vatRateBasisPoints: '20' }],
      amountPaid: '100.00',
    });
    await updateInvoice(
      jsonRequest(`/api/invoices/${replacementId}`, fin2Payload, 'PUT'),
      ctx({ id: replacementId }),
    );

    const fin2 = await finaliseInvoice(
      jsonRequest(`/api/invoices/${replacementId}/finalise`, { ...fin2Payload, confirmed: true }),
      ctx({ id: replacementId }),
    );
    expect(fin2.status).toBe(200);
    const fin2Body = await readJson<{ invoiceNumber: number }>(fin2);
    expect(fin2Body.invoiceNumber).toBe(1022);
    const fin2Doc = await Invoice.findById(replacementId).lean();
    expect(fin2Doc!.totalAmountPence).toBe(39_600); // £330 + 20% VAT (£66) = £396.00
    expect(fin2Doc!.balanceDuePence).toBe(29_600); // £396 - £100 = £296.00

    // Download new PDF & confirm original #1021 PDF and figures remain untouched
    const dl2 = await downloadPdfRoute(
      getRequest(`/api/invoices/${replacementId}/download`),
      ctx({ id: replacementId }),
    );
    expect(dl2.status).toBe(200);
    expect(dl2.headers.get('content-disposition')).toMatch(
      /MTC-Invoice-\d{2}-\d{2}-\d{2}-1022\.pdf/,
    );
    const dl2Bytes = Buffer.from(await dl2.arrayBuffer());
    expect(dl2Bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(Buffer.compare(dl1Bytes, dl2Bytes)).not.toBe(0);

    const dl1After = await downloadPdfRoute(getRequest(`/api/invoices/${origId}/download`), ctx({ id: origId }));
    const dl1AfterBytes = Buffer.from(await dl1After.arrayBuffer());
    expect(Buffer.compare(dl1Bytes, dl1AfterBytes)).toBe(0);

    const auditActions = await AuditLog.find({ invoiceId: origId }).lean();
    expect(auditActions.some((a) => a.action === 'invoice.void')).toBe(true);
  });

  it('keeps InvoiceTable capability-driven for both Edit and Correct / Reissue', () => {
    const table = readFileSync('src/components/invoices/InvoiceTable.tsx', 'utf8');
    expect(table).toContain('{row.canEdit ? (');
    expect(table).toContain('{row.canCorrect ? (');
    expect(table).toContain('Correct / Reissue');
    expect(table).not.toContain("{row.status === 'draft' ? (");
  });
});
