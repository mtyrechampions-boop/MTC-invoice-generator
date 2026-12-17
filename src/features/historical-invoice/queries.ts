import 'server-only';
import type { FilterQuery } from 'mongoose';
import { connectToDatabase } from '@/lib/db';
import {
  HistoricalInvoice,
  type HistoricalInvoiceDoc,
} from '@/models/HistoricalInvoice';
import { User } from '@/models/User';
import type {
  HistoricalInvoiceDto,
  HistoricalInvoiceListResult,
  HistoricalOverviewStats,
} from './types';
import type { z } from 'zod';
import type { historicalInvoiceQuerySchema } from './validation';

export type HistoricalInvoiceQuery = z.infer<typeof historicalInvoiceQuerySchema>;

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function serializeHistoricalInvoices(
  docs: Array<
    HistoricalInvoiceDoc | (Omit<HistoricalInvoiceDoc, '_id'> & { _id: unknown })
  >,
): Promise<HistoricalInvoiceDto[]> {
  const userIds = Array.from(
    new Set(docs.map((d) => String(d.uploadedBy)).filter(Boolean)),
  );
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } }, { name: 1 }).lean()
    : [];
  const nameById = new Map(users.map((u) => [String(u._id), u.name]));

  return docs.map((d) => ({
    id: String(d._id),
    invoiceNumber: d.invoiceNumber ?? null,
    invoiceNumberNumeric: d.invoiceNumberNumeric ?? null,
    invoiceDate: d.invoiceDate ? new Date(d.invoiceDate).toISOString() : null,
    customerName: d.customerName ?? '',
    customerEmail: d.customerEmail ?? '',
    customerAddress: d.customerAddress ?? '',
    vehicleRegistration: d.vehicleRegistration ?? '',
    vehicleModel: d.vehicleModel ?? '',
    description: d.description ?? '',
    totalAmount: d.totalAmount ?? null,
    amountPaid: d.amountPaid ?? null,
    balanceDue: d.balanceDue ?? null,
    totalAmountPence: d.totalAmountPence ?? null,
    amountPaidPence: d.amountPaidPence ?? null,
    balanceDuePence: d.balanceDuePence ?? null,
    currency: d.currency ?? 'GBP',
    originalFilename: d.originalFilename,
    fileHash: d.fileHash,
    fileSize: d.fileSize,
    uploadedBy: String(d.uploadedBy),
    uploadedByName: nameById.get(String(d.uploadedBy)) ?? 'Unknown user',
    uploadedAt: new Date(d.uploadedAt).toISOString(),
    importedBy: d.importedBy ? String(d.importedBy) : null,
    importedAt: d.importedAt ? new Date(d.importedAt).toISOString() : null,
    extractionStatus: d.extractionStatus,
    reviewStatus: d.reviewStatus,
    missingFields: d.missingFields ?? [],
    suspiciousReasons: d.suspiciousReasons ?? [],
    duplicateConflict: {
      hasDuplicateInvoiceNumber: Boolean(d.duplicateConflict?.hasDuplicateInvoiceNumber),
      hasDuplicateFileHash: Boolean(d.duplicateConflict?.hasDuplicateFileHash),
      matchingHistoricalId: d.duplicateConflict?.matchingHistoricalId
        ? String(d.duplicateConflict.matchingHistoricalId)
        : null,
      matchingGeneratedInvoiceId: d.duplicateConflict?.matchingGeneratedInvoiceId
        ? String(d.duplicateConflict.matchingGeneratedInvoiceId)
        : null,
      reason: d.duplicateConflict?.reason ?? null,
    },
    notes: d.notes ?? '',
  }));
}

export async function getHistoricalOverviewStats(): Promise<HistoricalOverviewStats> {
  await connectToDatabase();

  const [counts, importedMoney] = await Promise.all([
    HistoricalInvoice.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$reviewStatus', count: { $sum: 1 } } },
    ]),
    HistoricalInvoice.aggregate<{
      _id: null;
      totalInvoicedPence: number;
      totalPaidPence: number;
      totalOutstandingPence: number;
    }>([
      { $match: { reviewStatus: 'imported' } },
      {
        $group: {
          _id: null,
          totalInvoicedPence: { $sum: { $ifNull: ['$totalAmountPence', 0] } },
          totalPaidPence: { $sum: { $ifNull: ['$amountPaidPence', 0] } },
          totalOutstandingPence: {
            $sum: {
              $max: [0, { $ifNull: ['$balanceDuePence', 0] }],
            },
          },
        },
      },
    ]),
  ]);

  const byStatus = new Map(counts.map((c) => [c._id, c.count]));
  const totalImported = byStatus.get('imported') ?? 0;
  const manualReviewCount = byStatus.get('review-required') ?? 0;
  const duplicateFlaggedCount = byStatus.get('duplicate') ?? 0;
  const readyCount = byStatus.get('ready') ?? 0;

  return {
    totalImported,
    pendingReviewCount: readyCount + manualReviewCount + duplicateFlaggedCount,
    duplicateFlaggedCount,
    manualReviewCount,
    totalInvoicedPence: importedMoney[0]?.totalInvoicedPence ?? 0,
    totalPaidPence: importedMoney[0]?.totalPaidPence ?? 0,
    totalOutstandingPence: importedMoney[0]?.totalOutstandingPence ?? 0,
  };
}

export async function listPendingHistoricalInvoices(): Promise<HistoricalInvoiceDto[]> {
  await connectToDatabase();
  const docs = await HistoricalInvoice.find({
    reviewStatus: { $in: ['ready', 'review-required', 'duplicate'] },
  })
    .sort({ uploadedAt: -1 })
    .limit(100)
    .lean();
  return serializeHistoricalInvoices(docs);
}

export function buildImportedHistoricalFilter(
  query: Partial<HistoricalInvoiceQuery>,
): FilterQuery<HistoricalInvoiceDoc> {
  const filter: FilterQuery<HistoricalInvoiceDoc> = {
    reviewStatus: 'imported',
  };

  const search = query.search?.trim();
  if (search) {
    const safe = escapeRegex(search.toLowerCase());
    const safeNoPrefix = escapeRegex(search.toLowerCase().replace(/^#/, ''));
    const safeReg = escapeRegex(search.toLowerCase().replace(/\s+/g, ''));
    const or: FilterQuery<HistoricalInvoiceDoc>[] = [
      { searchInvoiceNumber: { $regex: safeNoPrefix } },
      { searchCustomerName: { $regex: safe } },
      { searchRegistration: { $regex: safeReg } },
      { description: { $regex: escapeRegex(search), $options: 'i' } },
    ];
    const asNumber = Number(search.replace(/^#/, ''));
    if (Number.isInteger(asNumber) && asNumber > 0) {
      or.push({ invoiceNumberNumeric: asNumber });
    }
    filter.$or = or;
  }

  const dateFilter: Record<string, Date> = {};
  if (query.from) dateFilter.$gte = new Date(`${query.from}T00:00:00.000Z`);
  if (query.to) dateFilter.$lte = new Date(`${query.to}T23:59:59.999Z`);
  if (Object.keys(dateFilter).length > 0) {
    filter.invoiceDate = dateFilter;
  }

  switch (query.payment) {
    case 'paid':
      filter.totalAmountPence = { $gt: 0 };
      filter.balanceDuePence = { $lte: 0 };
      break;
    case 'partially-paid':
      filter.amountPaidPence = { $gt: 0 };
      filter.balanceDuePence = { $gt: 0 };
      break;
    case 'outstanding':
      filter.balanceDuePence = { $gt: 0 };
      break;
    default:
      break;
  }

  return filter;
}

export async function listImportedHistoricalInvoices(
  query: HistoricalInvoiceQuery,
): Promise<HistoricalInvoiceListResult> {
  await connectToDatabase();
  const filter = buildImportedHistoricalFilter(query);
  const sortField = query.sort === 'invoiceDate' ? 'invoiceDate' : 'uploadedAt';
  const sortDir = query.dir === 'asc' ? 1 : -1;

  const [total, docs] = await Promise.all([
    HistoricalInvoice.countDocuments(filter),
    HistoricalInvoice.find(filter)
      .sort({ [sortField]: sortDir, _id: -1 })
      .skip((query.page - 1) * query.pageSize)
      .limit(query.pageSize)
      .lean(),
  ]);

  return {
    rows: await serializeHistoricalInvoices(docs),
    total,
    page: query.page,
    pageSize: query.pageSize,
    pageCount: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}
