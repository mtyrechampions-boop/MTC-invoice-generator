import 'server-only';
import { Types } from 'mongoose';
import { connectToDatabase } from '@/lib/db';
import { Customer } from '@/models/Customer';
import { Vehicle, normaliseRegistration } from '@/models/Vehicle';
import { Invoice } from '@/models/Invoice';
import { invoiceNumberLabel } from '@/features/invoice/invoice-number';
import { normalisePhone } from '@/models/Customer';
import type { z } from 'zod';
import type { customerQuerySchema, vehicleQuerySchema } from '@/lib/validation';

/**
 * Reads for the customer module.
 *
 * THE FINANCIAL RULE, STATED ONCE
 *
 * Every money figure here covers finalised invoices that have not been deleted,
 * and nothing else -- the same scope `dashboardStats` uses, down to flooring a
 * credit balance at zero so an overpayment on one invoice is not netted against
 * another's debt. Drafts are not money owed to anybody and a voided invoice has
 * been withdrawn from the books; counting either would make a customer's totals
 * disagree with the dashboard, and a figure that disagrees with the figure
 * beside it is worse than one that is merely wrong, because neither can be
 * trusted afterwards.
 *
 * The invoice *list* on a profile is a different question and shows drafts and
 * voids too, each labelled with its status, because the user is asking "what
 * has happened with this customer" rather than "what do they owe". The totals
 * are computed by their own aggregation rather than summed from that list, so
 * the two cannot drift.
 *
 * NO N+1
 *
 * The directory pages first and aggregates afterwards, so each page performs a
 * fixed number of queries whatever the size of the collection, and the lookups
 * run against at most one page of customers rather than all of them.
 */

const MONEY_SCOPE = { status: 'finalised', deletedAt: null } as const;

export interface CustomerFinancials {
  invoiceCount: number;
  totalInvoicedPence: number;
  totalReceivedPence: number;
  totalOutstandingPence: number;
  latestInvoiceDate: Date | null;
}

export interface CustomerListRow extends CustomerFinancials {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  isActive: boolean;
  vehicleCount: number;
}

export interface CustomerPage {
  rows: CustomerListRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** The aggregation that produces a customer's figures, shared by list and profile. */
function financialsLookup() {
  return {
    $lookup: {
      from: 'invoices',
      let: { cid: '$_id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$customerId', '$$cid'] }, ...MONEY_SCOPE } },
        {
          $group: {
            _id: null,
            invoiceCount: { $sum: 1 },
            totalInvoicedPence: { $sum: '$totalAmountPence' },
            totalReceivedPence: { $sum: '$amountPaidPence' },
            totalOutstandingPence: { $sum: { $max: ['$balanceDuePence', 0] } },
            latestInvoiceDate: { $max: '$invoiceDate' },
          },
        },
      ],
      as: 'fin',
    },
  };
}

function vehicleCountLookup() {
  return {
    $lookup: {
      from: 'vehicles',
      let: { cid: '$_id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$customerId', '$$cid'] }, archivedAt: null } },
        { $count: 'n' },
      ],
      as: 'veh',
    },
  };
}

/** Flatten the two lookups into plain numbers, with zero for "no invoices yet". */
const PROJECT_ROW = {
  $project: {
    _id: 1,
    name: 1,
    phone: 1,
    email: 1,
    address: 1,
    isActive: 1,
    vehicleCount: { $ifNull: [{ $first: '$veh.n' }, 0] },
    invoiceCount: { $ifNull: [{ $first: '$fin.invoiceCount' }, 0] },
    totalInvoicedPence: { $ifNull: [{ $first: '$fin.totalInvoicedPence' }, 0] },
    totalReceivedPence: { $ifNull: [{ $first: '$fin.totalReceivedPence' }, 0] },
    totalOutstandingPence: { $ifNull: [{ $first: '$fin.totalOutstandingPence' }, 0] },
    latestInvoiceDate: { $ifNull: [{ $first: '$fin.latestInvoiceDate' }, null] },
  },
};

type CustomerQuery = z.infer<typeof customerQuerySchema>;

/**
 * The customer directory.
 *
 * A search term is matched against the customer's name, their phone number and
 * the registration of any vehicle they own. The registration arm is resolved
 * first, into a set of customer ids, rather than joined: one indexed query on
 * vehicles is cheaper than a lookup across every customer, and it keeps the
 * main filter a plain indexed `$or`.
 */
export async function listCustomers(query: CustomerQuery): Promise<CustomerPage> {
  await connectToDatabase();

  const filter: Record<string, unknown> = {};
  if (!query.includeArchived) filter.isActive = true;

  const search = query.search?.trim();
  if (search) {
    const name = escapeRegex(search.toLowerCase());
    const phone = normalisePhone(search);
    const registration = normaliseRegistration(search);

    const or: Record<string, unknown>[] = [{ searchName: { $regex: name } }];
    // Only when the term could be a phone number at all, so "AB12" does not
    // run a phone match on the digits inside it and return half the book.
    if (phone.length >= 3) or.push({ searchPhone: { $regex: phone } });

    if (registration.length >= 2) {
      const owners = await Vehicle.find({ registrationNormalised: { $regex: `^${escapeRegex(registration)}` } })
        .select('customerId')
        .limit(500)
        .lean();
      if (owners.length > 0) {
        or.push({ _id: { $in: owners.map((v) => v.customerId) } });
      }
    }
    filter.$or = or;
  }

  const sortStage = customerSort(query.sort, query.dir);
  const skip = (query.page - 1) * query.pageSize;

  const [rows, total] = await Promise.all([
    Customer.aggregate([
      { $match: filter },
      // Name and creation order can be sorted before the lookups, so only one
      // page is ever enriched. The money sorts cannot, because the value being
      // sorted on does not exist until the lookup has run.
      ...(sortStage.needsFinancials
        ? [financialsLookup(), vehicleCountLookup(), PROJECT_ROW, { $sort: sortStage.sort }, { $skip: skip }, { $limit: query.pageSize }]
        : [{ $sort: sortStage.sort }, { $skip: skip }, { $limit: query.pageSize }, financialsLookup(), vehicleCountLookup(), PROJECT_ROW]),
    ]),
    Customer.countDocuments(filter),
  ]);

  return {
    rows: rows.map(toRow),
    total,
    page: query.page,
    pageSize: query.pageSize,
    pageCount: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

function customerSort(sort: CustomerQuery['sort'], dir: CustomerQuery['dir']) {
  const d = dir === 'asc' ? 1 : -1;
  switch (sort) {
    case 'created':
      return { sort: { createdAt: d, _id: 1 } as Record<string, 1 | -1>, needsFinancials: false };
    case 'invoiced':
      return { sort: { totalInvoicedPence: d, _id: 1 } as Record<string, 1 | -1>, needsFinancials: true };
    case 'outstanding':
      return { sort: { totalOutstandingPence: d, _id: 1 } as Record<string, 1 | -1>, needsFinancials: true };
    case 'latest':
      return { sort: { latestInvoiceDate: d, _id: 1 } as Record<string, 1 | -1>, needsFinancials: true };
    default:
      return { sort: { searchName: d, _id: 1 } as Record<string, 1 | -1>, needsFinancials: false };
  }
}

function toRow(doc: Record<string, unknown>): CustomerListRow {
  return {
    id: String(doc._id),
    name: String(doc.name ?? ''),
    phone: String(doc.phone ?? ''),
    email: String(doc.email ?? ''),
    address: String(doc.address ?? ''),
    isActive: Boolean(doc.isActive),
    vehicleCount: Number(doc.vehicleCount ?? 0),
    invoiceCount: Number(doc.invoiceCount ?? 0),
    totalInvoicedPence: Number(doc.totalInvoicedPence ?? 0),
    totalReceivedPence: Number(doc.totalReceivedPence ?? 0),
    totalOutstandingPence: Number(doc.totalOutstandingPence ?? 0),
    latestInvoiceDate: (doc.latestInvoiceDate as Date | null) ?? null,
  };
}

/** One customer's figures, on the same rule as the directory and the dashboard. */
export async function customerFinancials(customerId: string): Promise<CustomerFinancials> {
  await connectToDatabase();
  const [row] = await Invoice.aggregate<CustomerFinancials & { _id: null }>([
    { $match: { customerId: new Types.ObjectId(customerId), ...MONEY_SCOPE } },
    {
      $group: {
        _id: null,
        invoiceCount: { $sum: 1 },
        totalInvoicedPence: { $sum: '$totalAmountPence' },
        totalReceivedPence: { $sum: '$amountPaidPence' },
        totalOutstandingPence: { $sum: { $max: ['$balanceDuePence', 0] } },
        latestInvoiceDate: { $max: '$invoiceDate' },
      },
    },
  ]);
  return {
    invoiceCount: row?.invoiceCount ?? 0,
    totalInvoicedPence: row?.totalInvoicedPence ?? 0,
    totalReceivedPence: row?.totalReceivedPence ?? 0,
    totalOutstandingPence: row?.totalOutstandingPence ?? 0,
    latestInvoiceDate: row?.latestInvoiceDate ?? null,
  };
}

export interface InvoiceHistoryRow {
  id: string;
  invoiceNumber: number | null;
  /** '15-12-26-1035', '#1024', or null for a draft. What the row prints. */
  invoiceNumberLabel: string | null;
  invoiceDate: Date;
  status: string;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  registrationNumber: string;
}

/**
 * A customer's invoices, newest first.
 *
 * Soft-deleted invoices are excluded, exactly as they are from the history
 * page. Drafts and voids are included and labelled: the question this list
 * answers is what has happened with this customer, and a voided invoice is
 * part of that story even though it is not part of the money.
 */
export async function customerInvoices(
  customerId: string,
  { page = 1, pageSize = 25 } = {},
): Promise<{ rows: InvoiceHistoryRow[]; total: number; page: number; pageCount: number }> {
  await connectToDatabase();
  const filter = { customerId: new Types.ObjectId(customerId), deletedAt: null };
  const [docs, total] = await Promise.all([
    Invoice.find(filter)
      .select(
        'invoiceNumber invoiceNumberFormatted invoiceDate status totalAmountPence amountPaidPence balanceDuePence vehicleDetails',
      )
      .sort({ invoiceDate: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    Invoice.countDocuments(filter),
  ]);
  return {
    rows: docs.map(toHistoryRow),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/** The same list, for one vehicle. */
export async function vehicleInvoices(
  vehicleId: string,
  { page = 1, pageSize = 25 } = {},
): Promise<{ rows: InvoiceHistoryRow[]; total: number; page: number; pageCount: number }> {
  await connectToDatabase();
  const filter = { vehicleId: new Types.ObjectId(vehicleId), deletedAt: null };
  const [docs, total] = await Promise.all([
    Invoice.find(filter)
      .select(
        'invoiceNumber invoiceNumberFormatted invoiceDate status totalAmountPence amountPaidPence balanceDuePence vehicleDetails',
      )
      .sort({ invoiceDate: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean(),
    Invoice.countDocuments(filter),
  ]);
  return {
    rows: docs.map(toHistoryRow),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}

function toHistoryRow(d: Record<string, unknown>): InvoiceHistoryRow {
  const vehicle = (d.vehicleDetails ?? {}) as { registrationNumber?: string };
  return {
    id: String(d._id),
    invoiceNumber: (d.invoiceNumber as number | null) ?? null,
    invoiceNumberLabel: invoiceNumberLabel({
      invoiceNumber: (d.invoiceNumber as number | null) ?? null,
      invoiceNumberFormatted: (d.invoiceNumberFormatted as string | null) ?? null,
    }),
    invoiceDate: d.invoiceDate as Date,
    status: String(d.status ?? ''),
    totalAmountPence: Number(d.totalAmountPence ?? 0),
    amountPaidPence: Number(d.amountPaidPence ?? 0),
    balanceDuePence: Number(d.balanceDuePence ?? 0),
    registrationNumber: vehicle.registrationNumber ?? '',
  };
}

export interface VehicleRow {
  id: string;
  customerId: string;
  customerName?: string;
  registrationNumber: string;
  vehicleModel: string;
  colour: string;
  archivedAt: Date | null;
  invoiceCount: number;
}

/** A customer's vehicles, with how many invoices each has been on. */
export async function customerVehicles(
  customerId: string,
  { includeArchived = false } = {},
): Promise<VehicleRow[]> {
  await connectToDatabase();
  const match: Record<string, unknown> = { customerId: new Types.ObjectId(customerId) };
  if (!includeArchived) match.archivedAt = null;

  const rows = await Vehicle.aggregate([
    { $match: match },
    { $sort: { archivedAt: 1, registrationNormalised: 1 } },
    {
      $lookup: {
        from: 'invoices',
        let: { vid: '$_id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$vehicleId', '$$vid'] }, deletedAt: null } },
          { $count: 'n' },
        ],
        as: 'inv',
      },
    },
    {
      $project: {
        customerId: 1,
        registrationNumber: 1,
        vehicleModel: 1,
        colour: 1,
        archivedAt: 1,
        invoiceCount: { $ifNull: [{ $first: '$inv.n' }, 0] },
      },
    },
  ]);

  return rows.map((r) => ({
    id: String(r._id),
    customerId: String(r.customerId),
    registrationNumber: String(r.registrationNumber ?? ''),
    vehicleModel: String(r.vehicleModel ?? ''),
    colour: String(r.colour ?? ''),
    archivedAt: (r.archivedAt as Date | null) ?? null,
    invoiceCount: Number(r.invoiceCount ?? 0),
  }));
}

type VehicleQuery = z.infer<typeof vehicleQuerySchema>;

/**
 * Search vehicles by registration, across customers.
 *
 * Every match is returned with its owner, archived ones included when asked
 * for, because a registration genuinely can appear against more than one
 * customer once a vehicle changes hands. Choosing between them is the user's
 * job and the UI shows them the owner so they can; picking one here would be
 * guessing on their behalf.
 */
export async function searchVehicles(query: VehicleQuery): Promise<{ rows: VehicleRow[]; total: number }> {
  await connectToDatabase();
  const match: Record<string, unknown> = {};
  if (!query.includeArchived) match.archivedAt = null;
  if (query.customerId) match.customerId = new Types.ObjectId(query.customerId);

  const term = normaliseRegistration(query.search ?? '');
  if (term) match.registrationNormalised = { $regex: `^${escapeRegex(term)}` };

  const [rows, total] = await Promise.all([
    Vehicle.aggregate([
      { $match: match },
      { $sort: { registrationNormalised: 1, _id: 1 } },
      { $skip: (query.page - 1) * query.pageSize },
      { $limit: query.pageSize },
      {
        $lookup: {
          from: 'customers',
          localField: 'customerId',
          foreignField: '_id',
          as: 'customer',
        },
      },
      {
        $project: {
          customerId: 1,
          registrationNumber: 1,
          vehicleModel: 1,
          colour: 1,
          archivedAt: 1,
          customerName: { $ifNull: [{ $first: '$customer.name' }, ''] },
        },
      },
    ]),
    Vehicle.countDocuments(match),
  ]);

  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      customerId: String(r.customerId),
      customerName: String(r.customerName ?? ''),
      registrationNumber: String(r.registrationNumber ?? ''),
      vehicleModel: String(r.vehicleModel ?? ''),
      colour: String(r.colour ?? ''),
      archivedAt: (r.archivedAt as Date | null) ?? null,
      invoiceCount: 0,
    })),
    total,
  };
}

/** Escape a user's search term so it cannot act as a regular expression. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
