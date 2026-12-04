import { readFileSync, writeFileSync } from 'node:fs';

function swap(text, from, to, label) {
  if (text.split(from).length !== 2) {
    throw new Error(`${label}: expected one match, found ${text.split(from).length - 1}`);
  }
  return text.split(from).join(to);
}

// ---------------------------------------------------------------------------
// 1. The schema. A closed set of sortable fields, not a field name from the URL.
// ---------------------------------------------------------------------------
let v = readFileSync('src/lib/validation.ts', 'utf8');
v = swap(
  v,
  `  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),`,
  `  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
  /**
   * Sorting. An enum rather than a field name, because a sort key taken from a
   * URL and handed to the database is a way to read or order by fields the
   * caller was never meant to touch. Anything unrecognised falls back to the
   * default rather than erroring: a bad sort link should still show the list.
   */
  sort: z
    .enum(['date', 'number', 'customer', 'total', 'balance', 'status', 'created', 'updated'])
    .default('date')
    .catch('date'),
  dir: z.enum(['asc', 'desc']).default('desc').catch('desc'),`,
  'schema',
);
writeFileSync('src/lib/validation.ts', v);
console.log('validation: sort and dir added');

// ---------------------------------------------------------------------------
// 2. The query applies it.
// ---------------------------------------------------------------------------
let q = readFileSync('src/features/invoice/queries.ts', 'utf8');

q = swap(
  q,
  `export async function listInvoices(`,
  `/**
 * Turn a validated sort key into a Mongo sort document.
 *
 * Each sort ends with a tie-breaker so paging is stable: without one, two
 * invoices with the same date can swap places between page 1 and page 2 and a
 * row can appear twice or not at all. \`_id\` is the tie-breaker because it is
 * unique and always present.
 */
function sortStage(
  sort: InvoiceQuery['sort'],
  dir: InvoiceQuery['dir'],
): Record<string, 1 | -1> {
  const d: 1 | -1 = dir === 'asc' ? 1 : -1;
  switch (sort) {
    case 'number':
      return { invoiceNumber: d, createdAt: d, _id: d };
    case 'customer':
      return { 'customerDetails.name': d, _id: d };
    case 'total':
      return { totalAmountPence: d, _id: d };
    case 'balance':
      return { balanceDuePence: d, _id: d };
    case 'status':
      return { status: d, invoiceDate: -1, _id: -1 };
    case 'created':
      return { createdAt: d, _id: d };
    case 'updated':
      return { updatedAt: d, _id: d };
    case 'date':
    default:
      // The default the list has always used: newest invoice first, and a
      // draft (which has no number) ordered by when it was created.
      return { invoiceDate: d, invoiceNumber: d, createdAt: d, _id: d };
  }
}

export async function listInvoices(`,
  'sortStage',
);

q = swap(
  q,
  `    Invoice.find(filter)
      // Finalised invoices sort by number; drafts have none, so createdAt breaks the tie.
      .sort({ invoiceDate: -1, invoiceNumber: -1, createdAt: -1 })`,
  `    Invoice.find(filter)
      .sort(sortStage(query.sort, query.dir))`,
  'sort application',
);

q = swap(
  q,
  `      createdById: String(d.createdBy),`,
  `      createdById: String(d.createdBy),
      updatedAtISO: new Date((d.updatedAt ?? d.createdAt) as unknown as Date).toISOString(),`,
  'updatedAt mapping',
);

writeFileSync('src/features/invoice/queries.ts', q);
console.log('queries: sorting applied, updatedAt mapped');

// ---------------------------------------------------------------------------
// 3. The row type.
// ---------------------------------------------------------------------------
let t = readFileSync('src/features/invoice/types.ts', 'utf8');
t = swap(
  t,
  `  createdById: string;`,
  `  createdById: string;
  /** Last change, which is what matters on a draft someone is still working on. */
  updatedAtISO: string;`,
  'row type',
);
writeFileSync('src/features/invoice/types.ts', t);
console.log('types: updatedAtISO added');
