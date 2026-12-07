import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import mongoose from 'mongoose';

const cloud = vi.hoisted(() => ({
  assets: new Map<string, Buffer>(),
  failDestroy: false,
}));

vi.mock('cloudinary', async () => {
  const { createHash } = await import('node:crypto');
  const v2 = {
    config: () => undefined,
    utils: {
      private_download_url: (publicId: string) => `https://cloudinary.test/${publicId}?sig=x`,
    },
    uploader: {
      upload_stream(
        options: Record<string, unknown>,
        callback: (error: Error | null, result: unknown) => void,
      ) {
        return {
          end(bytes: Buffer) {
            const publicId = String(options.public_id);
            cloud.assets.set(publicId, Buffer.from(bytes));
            callback(null, {
              public_id: publicId,
              secure_url: `https://res.cloudinary.test/raw/authenticated/${publicId}`,
              resource_type: 'raw',
              bytes: bytes.length,
              etag: createHash('md5').update(bytes).digest('hex'),
              version: 1,
            });
          },
        };
      },
      destroy(publicId: string) {
        if (cloud.failDestroy) return Promise.resolve({ result: 'error' });
        const existed = cloud.assets.delete(publicId);
        return Promise.resolve({ result: existed ? 'ok' : 'not found' });
      },
    },
  };
  return { v2, default: { v2 } };
});

const { createSession } = await import('@/lib/auth');
const dbModule = await import('@/lib/db');
const { connectToDatabase, disconnectFromDatabase } = dbModule;
const { storePdf, deletePdf, loadPdf, PDF_BUCKET, GridFsDeletionError } = await import('@/lib/gridfs');
const { assertScopedBulkMutation } = await import('@/lib/write-guard');
const { Invoice } = await import('@/models/Invoice');
const { AuditLog } = await import('@/models/AuditLog');
const { Session } = await import('@/models/Session');
const { User } = await import('@/models/User');
const { POST: createInvoice } = await import('@/app/api/invoices/route');
const { DELETE: deleteInvoiceRoute } = await import('@/app/api/invoices/[id]/route');
const { POST: finaliseRoute } = await import('@/app/api/invoices/[id]/finalise/route');
const { POST: regeneratePdfRoute } = await import('@/app/api/invoices/[id]/pdf/route');
const { POST: restoreRoute } = await import('@/app/api/invoices/[id]/restore/route');
const { PATCH: patchUserRoute } = await import('@/app/api/users/[id]/route');
const { DELETE: revokeSessionsRoute } = await import('@/app/api/users/[id]/sessions/route');
const { closeBrowser } = await import('@/lib/pdf');
const {
  resetDatabase,
  createTestUser,
  confirmCalculationRule,
  jsonRequest,
  ctx,
  readJson,
  draftPayload,
} = await import('./helpers');

async function gridFsDb() {
  const conn = await connectToDatabase();
  const db = conn.connection.db!;
  return {
    db,
    files: db.collection(`${PDF_BUCKET}.files`),
    chunks: db.collection(`${PDF_BUCKET}.chunks`),
  };
}

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
  const { files, chunks } = await gridFsDb();
  await Promise.all([files.deleteMany({}), chunks.deleteMany({})]);
  cloud.assets.clear();
  cloud.failDestroy = false;
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.CLOUDINARY_API_KEY = 'test-key';
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('Database deletion & GridFS audit suite (isolated in-memory DB)', () => {
  it('1 & 2. handles invoice deletion cleanly with and without an associated PDF', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@audit.test' });
    await createSession(String(admin._id));

    // Draft with no PDF -> hard deleted
    const d1 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftNoPdfId } = await readJson<{ id: string }>(d1);
    const delDraftNoPdf = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftNoPdfId}`, {}, 'DELETE'),
      ctx({ id: draftNoPdfId }),
    );
    expect(delDraftNoPdf.status).toBe(200);
    expect(await Invoice.findById(draftNoPdfId)).toBeNull();

    // Draft somehow carrying an attached GridFS file -> hard delete also purges GridFS files + chunks
    const d2 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftWithPdfId } = await readJson<{ id: string }>(d2);
    const fileId = await storePdf('MTC-Draft.pdf', Buffer.from('%PDF-1.4\nDraft'), {
      invoiceNumber: 0,
      invoiceId: draftWithPdfId,
      generatedBy: String(admin._id),
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });
    await Invoice.updateOne({ _id: draftWithPdfId }, { $set: { pdfFileId: fileId } });

    const { files, chunks } = await gridFsDb();
    expect(await files.countDocuments({ _id: fileId })).toBe(1);
    expect(await chunks.countDocuments({ files_id: fileId })).toBe(1);

    const delDraftWithPdf = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftWithPdfId}`, {}, 'DELETE'),
      ctx({ id: draftWithPdfId }),
    );
    expect(delDraftWithPdf.status).toBe(200);
    expect(await Invoice.findById(draftWithPdfId)).toBeNull();
    expect(await files.countDocuments({ _id: fileId })).toBe(0);
    expect(await chunks.countDocuments({ files_id: fileId })).toBe(0);

    // Finalised invoice with PDF -> soft delete keeps Invoice doc & GridFS files/chunks, removes Cloudinary
    const d3 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: issuedId } = await readJson<{ id: string }>(d3);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${issuedId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: issuedId }),
    );
    const issued = await Invoice.findById(issuedId).lean();
    expect(issued?.pdfFileId).toBeTruthy();
    const publicId = issued!.pdfStorage!.publicId!;
    expect(cloud.assets.has(publicId)).toBe(true);

    const delIssued = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${issuedId}`, { reason: 'Audit test delete' }, 'DELETE'),
      ctx({ id: issuedId }),
    );
    expect(delIssued.status).toBe(200);

    const afterDel = await Invoice.findById(issuedId).lean();
    expect(afterDel?.deletedAt).toBeTruthy();
    expect(afterDel?.pdfFileId).toEqual(issued!.pdfFileId);
    expect(afterDel?.pdfStorage).toBeNull();
    expect(cloud.assets.has(publicId)).toBe(false);
    expect(await files.countDocuments({ _id: issued!.pdfFileId! })).toBe(1);
    expect(await chunks.countDocuments({ files_id: issued!.pdfFileId! })).toBeGreaterThanOrEqual(1);
  });

  it('3. deletes multi-chunk GridFS files completely across invoicePdfs.files and invoicePdfs.chunks', async () => {
    // GridFS default chunkSizeBytes is 255 KB (~261,120 bytes); create > 600 KB -> 3 chunks
    const multiChunkPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(650 * 1024, 0x41)]);
    const fileId = await storePdf('MTC-MultiChunk.pdf', multiChunkPdf, {
      invoiceNumber: 1099,
      invoiceId: new mongoose.Types.ObjectId().toHexString(),
      generatedBy: 'audit',
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });

    const { files, chunks } = await gridFsDb();
    expect(await files.countDocuments({ _id: fileId })).toBe(1);
    expect(await chunks.countDocuments({ files_id: fileId })).toBe(3);

    const outcome = await deletePdf(fileId);
    expect(outcome).toEqual({ status: 'deleted', orphanedChunksRemoved: 0 });
    expect(await files.countDocuments({ _id: fileId })).toBe(0);
    expect(await chunks.countDocuments({ files_id: fileId })).toBe(0);

    // Repeating deletion on an already-missing ID is idempotent
    const repeatOutcome = await deletePdf(fileId);
    expect(repeatOutcome).toEqual({ status: 'already-missing' });

    // Invalid IDs fail loudly before touching MongoDB
    await expect(deletePdf('not-a-valid-objectid')).rejects.toMatchObject({
      name: 'GridFsDeletionError',
      category: 'invalid-id',
    });
  });

  it('3b. cleans up exact orphaned chunks when GridFS metadata is missing and protects shared references', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-orphan@audit.test' });
    await createSession(String(admin._id));

    const multiChunkPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(650 * 1024, 0x42)]);
    const orphanFileId = await storePdf('MTC-Orphan.pdf', multiChunkPdf, {
      invoiceNumber: 1100,
      invoiceId: new mongoose.Types.ObjectId().toHexString(),
      generatedBy: 'audit',
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });
    const unrelatedFileId = await storePdf('MTC-Unrelated.pdf', Buffer.from('%PDF-1.4\nKeep'), {
      invoiceNumber: 1101,
      invoiceId: new mongoose.Types.ObjectId().toHexString(),
      generatedBy: 'audit',
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });

    const { files, chunks } = await gridFsDb();
    // Simulate missing metadata doc while 3 binary chunks remain
    await files.deleteOne({ _id: orphanFileId });
    expect(await chunks.countDocuments({ files_id: orphanFileId })).toBe(3);

    const cleanupOutcome = await deletePdf(orphanFileId);
    expect(cleanupOutcome).toEqual({
      status: 'orphaned-chunks-cleaned',
      orphanedChunksRemoved: 3,
    });
    expect(await chunks.countDocuments({ files_id: orphanFileId })).toBe(0);
    // Unrelated files & chunks remain untouched
    expect(await files.countDocuments({ _id: unrelatedFileId })).toBe(1);
    expect(await chunks.countDocuments({ files_id: unrelatedFileId })).toBe(1);

    // Protect against deleting a file (or its orphaned chunks) if another invoice references it
    const otherRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: otherInvId } = await readJson<{ id: string }>(otherRes);
    await Invoice.updateOne({ _id: otherInvId }, { $set: { pdfFileId: unrelatedFileId } });

    const sharedOutcome = await deletePdf(unrelatedFileId);
    expect(sharedOutcome).toEqual({
      status: 'skipped-shared-reference',
      referencingInvoiceId: otherInvId,
    });
    expect(await files.countDocuments({ _id: unrelatedFileId })).toBe(1);
    expect(await chunks.countDocuments({ files_id: unrelatedFileId })).toBe(1);

    // Even if draft B somehow shared that fileId, deleting draft B leaves the shared PDF intact for otherInvId
    const draftBRes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftBId } = await readJson<{ id: string }>(draftBRes);
    await Invoice.updateOne({ _id: draftBId }, { $set: { pdfFileId: unrelatedFileId } });
    const delDraftB = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftBId}`, {}, 'DELETE'),
      ctx({ id: draftBId }),
    );
    expect(delDraftB.status).toBe(200);
    expect(await files.countDocuments({ _id: unrelatedFileId })).toBe(1);
    expect(await chunks.countDocuments({ files_id: unrelatedFileId })).toBe(1);
  });

  it('4 & 5. blocks invoice deletion on GridFS or connection failures, logs audit failure, and allows safe retry', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@audit.test' });
    await createSession(String(admin._id));

    // A. Cloudinary delete failure stops softDeleteInvoice safely without marking deletedAt
    const d1 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: issuedId } = await readJson<{ id: string }>(d1);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${issuedId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: issuedId }),
    );
    cloud.failDestroy = true;
    const failedSoftDel = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${issuedId}`, {}, 'DELETE'),
      ctx({ id: issuedId }),
    );
    expect(failedSoftDel.status).toBe(503);
    expect((await Invoice.findById(issuedId).lean())!.deletedAt).toBeNull();
    cloud.failDestroy = false;

    // B. GridFS bucket deletion failure propagates, blocks draft deletion, logs audit, and succeeds on retry
    const d2 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftId } = await readJson<{ id: string }>(d2);
    const pdfFileId = await storePdf('MTC-FailThenRetry.pdf', Buffer.from('%PDF-1.4\nTest'), {
      invoiceNumber: 0,
      invoiceId: draftId,
      generatedBy: String(admin._id),
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });
    await Invoice.updateOne({ _id: draftId }, { $set: { pdfFileId } });

    const gfsProto = mongoose.mongo.GridFSBucket.prototype;
    vi.spyOn(gfsProto, 'delete').mockRejectedValueOnce(new Error('Simulated GridFS bucket failure'));
    const delDraftFailed = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftId}`, {}, 'DELETE'),
      ctx({ id: draftId }),
    );
    expect(delDraftFailed.status).toBe(503);
    // Draft record and GridFS file are both preserved on cleanup failure
    expect(await Invoice.findById(draftId)).not.toBeNull();
    const { files, chunks } = await gridFsDb();
    expect(await files.countDocuments({ _id: pdfFileId })).toBe(1);
    expect(await AuditLog.countDocuments({ invoiceId: draftId, action: 'invoice.pdf-cleanup-failed' })).toBe(1);

    // Retry succeeds cleanly once storage recovers
    const retryRes = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftId}`, {}, 'DELETE'),
      ctx({ id: draftId }),
    );
    expect(retryRes.status).toBe(200);
    expect(await Invoice.findById(draftId)).toBeNull();
    expect(await files.countDocuments({ _id: pdfFileId })).toBe(0);
    expect(await chunks.countDocuments({ files_id: pdfFileId })).toBe(0);
    expect(await AuditLog.countDocuments({ invoiceId: draftId, action: 'invoice.draft-delete' })).toBe(1);

    // C. Connection failure during deletePdf throws GridFsDeletionError('connection-failure')
    const connFailId = new mongoose.Types.ObjectId();
    vi.spyOn(gfsProto, 'find').mockImplementationOnce(() => {
      throw Object.assign(new Error('ECONNREFUSED 127.0.0.1:27017'), { name: 'MongoNetworkError' });
    });
    await expect(deletePdf(connFailId)).rejects.toMatchObject({
      name: 'GridFsDeletionError',
      category: 'connection-failure',
    });
    expect(GridFsDeletionError).toBeDefined();

    // D. Invoice DB failure after deleteDraft's purgeInvoicePdf leaves draft doc untouched (no stale delete audit log)
    const d3 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: failDbId } = await readJson<{ id: string }>(d3);
    vi.spyOn(Invoice.prototype, 'deleteOne').mockRejectedValueOnce(new Error('Simulated DB write drop'));
    const dbErrRes = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${failDbId}`, {}, 'DELETE'),
      ctx({ id: failDbId }),
    );
    expect(dbErrRes.status).toBe(500);
    expect(await Invoice.findById(failDbId)).not.toBeNull();
    expect(await AuditLog.countDocuments({ invoiceId: failDbId, action: 'invoice.draft-delete' })).toBe(0);
  });

  it('6 & 7. detects orphaned GridFS revisions and chunks whose files metadata is missing', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@audit.test' });
    await createSession(String(admin._id));

    const d = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(d);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    const rev1Id = (await Invoice.findById(id).lean())!.pdfFileId!;

    // Regenerate PDF -> creates revision 2, leaving revision 1 unreferenced by Invoice.pdfFileId
    const regenRes = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(regenRes.status).toBe(200);
    const rev2Id = (await Invoice.findById(id).lean())!.pdfFileId!;
    expect(String(rev2Id)).not.toBe(String(rev1Id));

    const { files, chunks } = await gridFsDb();
    const activeIds = new Set(
      (await Invoice.find({ pdfFileId: { $ne: null } }).select('pdfFileId').lean()).map((i) =>
        String(i.pdfFileId),
      ),
    );
    const allFiles = await files.find({}).toArray();
    const unreferenced = allFiles.filter((f) => !activeIds.has(String(f._id)));
    expect(unreferenced.map((f) => String(f._id))).toEqual([String(rev1Id)]);

    // Simulate missing GridFS metadata: remove files entry for rev1Id without deleting chunks
    await files.deleteOne({ _id: rev1Id });
    const fileIdSet = new Set((await files.find({}).toArray()).map((f) => String(f._id)));
    const chunkGroups = await chunks
      .aggregate([{ $group: { _id: '$files_id', count: { $sum: 1 } } }])
      .toArray();
    const orphanedChunkGroups = chunkGroups.filter((g) => !fileIdSet.has(String(g._id)));
    expect(orphanedChunkGroups.map((g) => String(g._id))).toEqual([String(rev1Id)]);

    // loadPdf fails cleanly when files metadata is missing
    await expect(loadPdf(rev1Id)).rejects.toThrow();
  });

  it('8, 9, 10, 11, 12, 13. verifies user deactivation/session revocation, audit preservation, RBAC, idempotency, and bulk delete filter safety', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@audit.test' });
    const empA = await createTestUser({ role: 'employee', email: 'empa@audit.test' });
    const empB = await createTestUser({ role: 'employee', email: 'empb@audit.test' });

    // Create sessions for both employees
    await createSession(String(empA._id));
    await createSession(String(empB._id));
    expect(await Session.countDocuments({ userId: empA._id, revokedAt: null })).toBe(1);
    expect(await Session.countDocuments({ userId: empB._id, revokedAt: null })).toBe(1);

    // Employee A creates draft + Employee B creates draft
    await createSession(String(empA._id));
    const draftARes = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftAId } = await readJson<{ id: string }>(draftARes);

    // 10. Employee B cannot delete Employee A's draft, cannot revoke sessions, cannot restore
    await createSession(String(empB._id));
    const empBDelDraftA = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftAId}`, {}, 'DELETE'),
      ctx({ id: draftAId }),
    );
    expect(empBDelDraftA.status).toBe(403);
    const empBRevoke = await revokeSessionsRoute(
      jsonRequest(`/api/users/${empA._id}/sessions`, undefined, 'DELETE'),
      ctx({ id: String(empA._id) }),
    );
    expect(empBRevoke.status).toBe(403);

    // Finalise Employee A's draft as Superadmin, then verify Employee cannot soft-delete or restore
    await createSession(String(admin._id));
    await finaliseRoute(
      jsonRequest(`/api/invoices/${draftAId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: draftAId }),
    );
    await createSession(String(empA._id));
    const empDelIssued = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftAId}`, {}, 'DELETE'),
      ctx({ id: draftAId }),
    );
    expect(empDelIssued.status).toBe(403);

    // 11 & 12. Superadmin soft-deletes & repeats -> first 200, repeat 409; restore -> 200
    await createSession(String(admin._id));
    const firstDel = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftAId}`, { reason: 'Duplicate entry' }, 'DELETE'),
      ctx({ id: draftAId }),
    );
    expect(firstDel.status).toBe(200);
    const secondDel = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftAId}`, {}, 'DELETE'),
      ctx({ id: draftAId }),
    );
    expect(secondDel.status).toBe(409);

    const empRestore = await (async () => {
      await createSession(String(empA._id));
      return restoreRoute(jsonRequest(`/api/invoices/${draftAId}/restore`), ctx({ id: draftAId }));
    })();
    expect(empRestore.status).toBe(403);

    await createSession(String(admin._id));
    const adminRestore = await restoreRoute(
      jsonRequest(`/api/invoices/${draftAId}/restore`),
      ctx({ id: draftAId }),
    );
    expect(adminRestore.status).toBe(200);

    // 8 & 9. User deactivation revokes empA's sessions without deleting User, Invoices, or AuditLogs
    const empBSessionsBefore = await Session.countDocuments({ userId: empB._id, revokedAt: null });
    const deactRes = await patchUserRoute(
      jsonRequest(`/api/users/${empA._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(empA._id) }),
    );
    expect(deactRes.status).toBe(200);
    expect(await User.findById(empA._id)).not.toBeNull();
    expect(await Session.countDocuments({ userId: empA._id, revokedAt: null })).toBe(0);
    expect(await Session.countDocuments({ userId: empB._id, revokedAt: null })).toBe(empBSessionsBefore);
    expect(String((await Invoice.findById(draftAId).lean())!.createdBy)).toBe(String(empA._id));
    expect(await AuditLog.countDocuments({ targetUserId: empA._id, action: 'user.deactivate' })).toBe(1);
    expect(await AuditLog.countDocuments({ invoiceId: draftAId, action: 'invoice.delete' })).toBe(1);

    // Repeated session revocation is safe and idempotent (revoked: 0)
    const repeatRevoke = await revokeSessionsRoute(
      jsonRequest(`/api/users/${empA._id}/sessions`, undefined, 'DELETE'),
      ctx({ id: String(empA._id) }),
    );
    expect(repeatRevoke.status).toBe(200);
    expect((await readJson<{ revoked: number }>(repeatRevoke)).revoked).toBe(0);

    // 13. Bulk deletion filter validation outside test environment
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => assertScopedBulkMutation('deleteMany', {})).toThrow();
    expect(() => assertScopedBulkMutation('deleteMany', null)).toThrow();
    expect(() => assertScopedBulkMutation('deleteMany', { key: { $in: ['a'] } })).not.toThrow();
  });
});
