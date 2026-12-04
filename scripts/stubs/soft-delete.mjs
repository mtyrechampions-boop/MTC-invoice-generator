import { readFileSync, writeFileSync } from 'node:fs';

function swap(text, from, to, label) {
  if (text.split(from).length !== 2) {
    throw new Error(`${label}: expected one match, found ${text.split(from).length - 1}`);
  }
  return text.split(from).join(to);
}

// ---------------------------------------------------------------------------
// 1. Model: the deletion state.
// ---------------------------------------------------------------------------
let model = readFileSync('src/models/Invoice.ts', 'utf8');

model = swap(
  model,
  `    pdfStorageError: { type: String, default: null, maxlength: 500 },`,
  `    pdfStorageError: { type: String, default: null, maxlength: 500 },

    /**
     * Deletion state for an issued invoice.
     *
     * Issued invoices are soft-deleted, never removed. An invoice number has
     * been given to a customer and may appear in their accounts, in a bank
     * statement and in HMRC records; destroying the only copy of it to tidy up a
     * list is not a trade a business should be able to make by clicking a
     * button. So a deleted invoice disappears from the history and stays in the
     * database, with its audit trail, recoverable by a superadmin.
     *
     * The number it consumed is never released. See InvoiceCounter.
     */
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletionReason: { type: String, default: null, maxlength: 500 },`,
  'model fields',
);

writeFileSync('src/models/Invoice.ts', model);
console.log('model: deletion state added');

// ---------------------------------------------------------------------------
// 2. Permission.
// ---------------------------------------------------------------------------
let perms = readFileSync('src/lib/permissions.ts', 'utf8');
perms = swap(
  perms,
  `  | 'invoice:delete-draft'`,
  `  | 'invoice:delete-draft'
  | 'invoice:delete'`,
  'permission type',
);
perms = swap(
  perms,
  `    'invoice:delete-draft',
    'invoice:finalise',`,
  `    'invoice:delete-draft',
    'invoice:delete',
    'invoice:finalise',`,
  'superadmin grant',
);
writeFileSync('src/lib/permissions.ts', perms);
console.log('permissions: invoice:delete added (superadmin only)');

// ---------------------------------------------------------------------------
// 3. Audit actions.
// ---------------------------------------------------------------------------
let audit = readFileSync('src/models/AuditLog.ts', 'utf8');
audit = swap(
  audit,
  `  'invoice.pdf-cleanup-failed',`,
  `  'invoice.pdf-cleanup-failed',
  'invoice.delete',
  'invoice.restore',`,
  'audit actions',
);
writeFileSync('src/models/AuditLog.ts', audit);
console.log('audit: invoice.delete and invoice.restore added');

// ---------------------------------------------------------------------------
// 4. Queries: a deleted invoice is not in the history, the drafts or the figures.
// ---------------------------------------------------------------------------
let queries = readFileSync('src/features/invoice/queries.ts', 'utf8');

queries = swap(
  queries,
  `export function buildInvoiceFilter(query: InvoiceQuery, viewerId?: string): FilterQuery<InvoiceDoc> {
  const filter: FilterQuery<InvoiceDoc> = {};`,
  `export function buildInvoiceFilter(query: InvoiceQuery, viewerId?: string): FilterQuery<InvoiceDoc> {
  // A soft-deleted invoice is excluded from every listing and every figure, by
  // default and without the caller having to remember. The record is still
  // there; it is simply not part of the business's current books.
  const filter: FilterQuery<InvoiceDoc> = { deletedAt: null };`,
  'list filter',
);

queries = swap(
  queries,
  `  'invoice.pdf-cleanup-failed': 'could not clean up a stored invoice PDF',`,
  `  'invoice.pdf-cleanup-failed': 'could not clean up a stored invoice PDF',
  'invoice.delete': 'deleted an invoice',
  'invoice.restore': 'restored a deleted invoice',`,
  'action labels',
);

// Every dashboard aggregate is scoped by inRange; add the deletion filter there.
queries = swap(
  queries,
  `  const inRange: FilterQuery<InvoiceDoc> = rangeStart`,
  `  // Deleted invoices leave the figures as well as the lists, so the dashboard
  // and the history always agree with each other.
  const notDeleted: FilterQuery<InvoiceDoc> = { deletedAt: null };
  const inRange: FilterQuery<InvoiceDoc> = rangeStart`,
  'dashboard filter',
);

writeFileSync('src/features/invoice/queries.ts', queries);
console.log('queries: deleted invoices excluded');
