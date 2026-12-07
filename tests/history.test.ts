import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import {
  listInvoices,
  dashboardStats,
  buildInvoiceFilter,
  toDashboardRange,
  DEFAULT_DASHBOARD_RANGE,
} from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import { resetDatabase, createTestUser, getRequest, readJson } from './helpers';
import { resetRequestContext } from './stubs/next-headers';

/**
 * The history page reads the database directly, so these tests go through
 * listInvoices rather than the HTTP route -- that is the code the page runs.
 */

type Seed = {
  number: number | null;
  status: 'draft' | 'finalised' | 'void';
  date: string;
  customer: string;
  registration: string;
  total: number;
  paid: number;
  createdBy: string;
};

async function seed(rows: Seed[]): Promise<void> {
  await connectToDatabase();
  for (const row of rows) {
    await Invoice.create({
      invoiceNumber: row.number,
      invoiceDate: new Date(`${row.date}T00:00:00.000Z`),
      status: row.status,
      customerDetails: { name: row.customer, address: '1 Street' },
      vehicleDetails: { registrationNumber: row.registration, vehicleModel: '', colour: '' },
      items: [{ partNumber: 'P', description: 'D', quantity: '1', pricePence: row.total, valuePence: row.total, grossPence: row.total }],
      totalAmountPence: row.total,
      totalValuePence: row.total,
      totalTaxPence: 0,
      amountPaidPence: row.paid,
      balanceDuePence: row.total - row.paid,
      createdBy: row.createdBy,
      pdfFileId: row.status === 'finalised' ? undefined : null,
    });
  }
}

function query(params: Record<string, string> = {}) {
  return invoiceQuerySchema.parse(params);
}

let alice: string;
let bob: string;

beforeEach(async () => {
  await resetDatabase();
  const a = await createTestUser({ name: 'Alice', email: 'alice@example.com' });
  const b = await createTestUser({ name: 'Bob', email: 'bob@example.com', role: 'superadmin' });
  alice = String(a._id);
  bob = String(b._id);
  await createSession(alice);

  await seed([
    { number: 1021, status: 'finalised', date: '2026-01-15', customer: 'Acme Haulage Ltd.', registration: 'AB12 CDE', total: 24_000, paid: 24_000, createdBy: alice },
    { number: 1022, status: 'finalised', date: '2026-02-20', customer: 'Bravo Logistics', registration: 'XY99 ZZZ', total: 50_000, paid: 20_000, createdBy: alice },
    { number: 1023, status: 'finalised', date: '2026-03-05', customer: 'Charlie Cabs', registration: 'CD34 EFG', total: 12_550, paid: 0, createdBy: bob },
    { number: 1024, status: 'void', date: '2026-03-10', customer: 'Delta Deliveries', registration: 'EF56 GHI', total: 99_900, paid: 0, createdBy: bob },
    { number: null, status: 'draft', date: '2026-03-12', customer: 'Echo Engineering', registration: 'GH78 IJK', total: 7_500, paid: 0, createdBy: alice },
    { number: null, status: 'draft', date: '2026-03-13', customer: '', registration: '', total: 0, paid: 0, createdBy: bob },
  ]);
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('search', () => {
  it('finds an invoice by number, with or without the hash', async () => {
    const plain = await listInvoices(query({ search: '1022' }), alice);
    expect(plain.rows.map((r) => r.invoiceNumber)).toEqual([1022]);

    const hashed = await listInvoices(query({ search: '#1022' }), alice);
    expect(hashed.rows.map((r) => r.invoiceNumber)).toEqual([1022]);
  });

  it('finds by customer name, case-insensitively and on a partial', async () => {
    const exact = await listInvoices(query({ search: 'Acme Haulage Ltd.' }), alice);
    expect(exact.total).toBe(1);

    const partial = await listInvoices(query({ search: 'acme' }), alice);
    expect(partial.rows[0]!.customerName).toBe('Acme Haulage Ltd.');

    const shouty = await listInvoices(query({ search: 'BRAVO' }), alice);
    expect(shouty.rows[0]!.customerName).toBe('Bravo Logistics');
  });

  it('finds by registration, ignoring spaces and case', async () => {
    for (const term of ['AB12 CDE', 'ab12cde', 'AB12CDE', 'ab12 cde']) {
      const found = await listInvoices(query({ search: term }), alice);
      expect(found.rows.map((r) => r.invoiceNumber), term).toEqual([1021]);
    }
  });

  it('returns nothing for a term that matches nothing', async () => {
    const none = await listInvoices(query({ search: 'no-such-customer' }), alice);
    expect(none.total).toBe(0);
    expect(none.rows).toEqual([]);
  });

  it('treats regex metacharacters as literal text', async () => {
    // '.' must not match any character, and these must not throw or hang.
    const dot = await listInvoices(query({ search: 'Acme Haulage Ltd.' }), alice);
    expect(dot.total).toBe(1);

    for (const term of ['.*', 'a.me', '(', '[', '\\', '^Acme', 'Acme$', 'a{1,10000}']) {
      const res = await listInvoices(query({ search: term }), alice);
      expect(res.total, term).toBe(0);
    }
  });
});

describe('filters', () => {
  it('filters by status', async () => {
    expect((await listInvoices(query({ status: 'finalised' }), alice)).total).toBe(3);
    expect((await listInvoices(query({ status: 'draft' }), alice)).total).toBe(2);
    expect((await listInvoices(query({ status: 'void' }), alice)).total).toBe(1);
    expect((await listInvoices(query({ status: 'all' }), alice)).total).toBe(6);
  });

  it('filters by payment state', async () => {
    const paid = await listInvoices(query({ payment: 'paid' }), alice);
    expect(paid.rows.map((r) => r.invoiceNumber)).toEqual([1021]);

    const part = await listInvoices(query({ payment: 'partially-paid' }), alice);
    expect(part.rows.map((r) => r.invoiceNumber)).toEqual([1022]);

    const outstanding = await listInvoices(query({ payment: 'outstanding' }), alice);
    expect(outstanding.total).toBeGreaterThanOrEqual(3);
    expect(outstanding.rows.every((r) => r.balanceDuePence > 0)).toBe(true);
  });

  it('filters by a date range, inclusive at both ends', async () => {
    const range = await listInvoices(query({ from: '2026-02-20', to: '2026-03-05' }), alice);
    expect(range.rows.map((r) => r.invoiceNumber).sort()).toEqual([1022, 1023]);

    const singleDay = await listInvoices(query({ from: '2026-01-15', to: '2026-01-15' }), alice);
    expect(singleDay.total).toBe(1);
  });

  it('filters by month and year', async () => {
    const march = await listInvoices(query({ month: '3', year: '2026' }), alice);
    expect(march.total).toBe(4);

    const year = await listInvoices(query({ year: '2026' }), alice);
    expect(year.total).toBe(6);

    const empty = await listInvoices(query({ year: '2025' }), alice);
    expect(empty.total).toBe(0);
  });

  it('restricts to the viewer when asked', async () => {
    const mine = await listInvoices(query({ mine: 'true' }), alice);
    expect(mine.total).toBe(3);
    expect(mine.rows.every((r) => r.createdByName === 'Alice')).toBe(true);

    // 'false' must mean false. Boolean('false') is true, which is why the schema
    // parses it explicitly rather than coercing.
    const all = await listInvoices(query({ mine: 'false' }), alice);
    expect(all.total).toBe(6);
  });

  it('combines filters', async () => {
    const combined = await listInvoices(
      query({ status: 'finalised', payment: 'outstanding', year: '2026' }),
      alice,
    );
    expect(combined.rows.map((r) => r.invoiceNumber).sort()).toEqual([1022, 1023]);
  });

  it('builds a filter containing only plain values', () => {
    const filter = buildInvoiceFilter(query({ search: 'acme', status: 'finalised' }), alice);
    expect(filter.status).toBe('finalised');
    expect(JSON.stringify(filter)).not.toContain('$where');
    expect(JSON.stringify(filter)).not.toContain('$function');
  });
});

describe('ordering and pagination', () => {
  it('lists newest invoice date first', async () => {
    const page = await listInvoices(query({ status: 'all' }), alice);
    const dates = page.rows.map((r) => r.invoiceDateISO);
    const sorted = [...dates].sort().reverse();
    expect(dates).toEqual(sorted);
  });

  it('pages without dropping or repeating a row', async () => {
    const first = await listInvoices(query({ status: 'all', page: '1', pageSize: '5' }), alice);
    expect(first.rows).toHaveLength(5);
    expect(first.total).toBe(6);
    expect(first.pageCount).toBe(2);

    const second = await listInvoices(query({ status: 'all', page: '2', pageSize: '5' }), alice);
    expect(second.rows).toHaveLength(1);

    const ids = [...first.rows, ...second.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(6);
  });

  it('returns an empty page past the end rather than failing', async () => {
    const far = await listInvoices(query({ status: 'all', page: '99', pageSize: '5' }), alice);
    expect(far.rows).toEqual([]);
    expect(far.total).toBe(6);
  });

  it('rejects an out-of-range page size instead of trying to serve it', () => {
    expect(() => invoiceQuerySchema.parse({ pageSize: '1000000' })).toThrow();
    expect(() => invoiceQuerySchema.parse({ pageSize: '1' })).toThrow();
    expect(() => invoiceQuerySchema.parse({ page: '0' })).toThrow();
    expect(query({ pageSize: '100' }).pageSize).toBe(100);
    expect(query({}).pageSize).toBe(25);
  });

  it('names the employee who created each invoice', async () => {
    const page = await listInvoices(query({ status: 'all' }), alice);
    const names = new Set(page.rows.map((r) => r.createdByName));
    expect(names).toContain('Alice');
    expect(names).toContain('Bob');
  });
});

describe('dashboard statistics', () => {
  it('comes from the data, with voided invoices out of the money totals', async () => {
    const stats = await dashboardStats();

    // The headline count is finalised invoices only -- the same population the
    // money figures cover. Drafts and voids are reported separately.
    expect(stats.totalInvoices).toBe(3);
    expect(stats.totalDrafts).toBe(2);
    expect(stats.totalVoided).toBe(1);

    // 240.00 + 500.00 + 125.50 = 865.50; the 999.00 void one is excluded.
    expect(stats.totalInvoicedPence).toBe(86_550);
    expect(stats.totalPaidPence).toBe(44_000);
    expect(stats.totalOutstandingPence).toBe(42_550);
  });

  it('splits issued invoices into paid, partially paid and unpaid', async () => {
    const stats = await dashboardStats();

    // #1021 settled, #1022 part paid, #1023 nothing received. The void one and
    // the two drafts are not in this population at all.
    expect(stats.paidCount).toBe(1);
    expect(stats.partiallyPaidCount).toBe(1);
    expect(stats.unpaidCount).toBe(1);
    expect(stats.paidCount + stats.partiallyPaidCount + stats.unpaidCount).toBe(
      stats.totalInvoices,
    );

    // Every record of every status, so the figures can be reconciled.
    expect(stats.totalRecords).toBe(6);
  });

  it('reports monthly totals from the invoice dates, oldest month first', async () => {
    const stats = await dashboardStats();
    // The seeded invoices are dated in 2026, which may be outside the rolling
    // 12-month window depending on when the suite runs, so the assertions are
    // about shape and internal consistency rather than fixed months.
    expect(Array.isArray(stats.monthly)).toBe(true);

    // Oldest first: a chart reads left to right, and the UI reverses the array
    // for the table beneath it.
    const months = stats.monthly.map((m) => m.month);
    expect(months).toEqual([...months].sort());
    for (const m of stats.monthly) {
      expect(m.month).toMatch(/^[0-9]{4}-[0-9]{2}$/);
      expect(m.count).toBeGreaterThanOrEqual(0);
    }

    // Whatever falls inside the window must be a subset of the headline totals.
    const windowed = stats.monthly.reduce((sum, m) => sum + m.count, 0);
    expect(windowed).toBeLessThanOrEqual(stats.totalInvoices);
  });

  it('fills the months in the window that have no invoices', async () => {
    // A month with no invoices is a real reading. Dropping it would silently
    // compress the chart's axis and misrepresent the shape of the series, so
    // the window is always returned whole.
    const stats = await dashboardStats('12m');
    expect(stats.monthly).toHaveLength(12);
    expect(stats.monthly.some((m) => m.count === 0)).toBe(true);
    expect(stats.rangeKey).toBe('12m');
    expect(stats.rangeLabel).toBe('Last 12 months');
    expect(stats.rangeStartISO).not.toBeNull();
  });

  it('narrows every figure to the chosen window, and reconciles within it', async () => {
    const [three, all] = await Promise.all([dashboardStats('3m'), dashboardStats('all')]);

    expect(three.monthly).toHaveLength(3);
    expect(all.rangeStartISO).toBeNull();

    // A narrower window can never hold more than a wider one.
    expect(three.totalInvoices).toBeLessThanOrEqual(all.totalInvoices);
    expect(three.totalInvoicedPence).toBeLessThanOrEqual(all.totalInvoicedPence);

    // Within a window the statuses account for every record in it.
    for (const stats of [three, all]) {
      expect(stats.totalRecords).toBe(
        stats.totalInvoices + stats.totalDrafts + stats.totalVoided,
      );
      expect(stats.paidCount + stats.partiallyPaidCount + stats.unpaidCount).toBe(
        stats.totalInvoices,
      );
    }
  });

  it('falls back to the default window rather than trusting an unknown value', async () => {
    // The API passes a query parameter through this, so an unexpected value
    // must not reach the aggregation.
    expect(toDashboardRange('6m')).toBe('6m');
    expect(toDashboardRange('nonsense')).toBe(DEFAULT_DASHBOARD_RANGE);
    expect(toDashboardRange(undefined)).toBe(DEFAULT_DASHBOARD_RANGE);
    expect(toDashboardRange({ $ne: null })).toBe(DEFAULT_DASHBOARD_RANGE);
  });

  it('stamps the time the figures were read, so the UI can show their age', async () => {
    const stats = await dashboardStats();
    const age = Date.now() - new Date(stats.generatedAtISO).getTime();
    expect(age).toBeGreaterThanOrEqual(0);
    expect(age).toBeLessThan(10_000);
  });

  it('passes the range through the API and narrows what it returns', async () => {
    // The dashboard sends ?range=..., so the route has to honour it -- and has
    // to fall back rather than pass an unknown value to the aggregation.
    const { GET } = await import('@/app/api/dashboard/route');

    const twelve = await readJson<{ stats: { rangeKey: string; monthly: unknown[] } }>(
      await GET(getRequest('/api/dashboard?range=12m')),
    );
    expect(twelve.stats.rangeKey).toBe('12m');
    expect(twelve.stats.monthly).toHaveLength(12);

    const three = await readJson<{ stats: { rangeKey: string; monthly: unknown[] } }>(
      await GET(getRequest('/api/dashboard?range=3m')),
    );
    expect(three.stats.rangeKey).toBe('3m');
    expect(three.stats.monthly).toHaveLength(3);

    const junk = await readJson<{ stats: { rangeKey: string } }>(
      await GET(getRequest('/api/dashboard?range[$ne]=null')),
    );
    expect(junk.stats.rangeKey).toBe(DEFAULT_DASHBOARD_RANGE);
  });

  it('reports zeroes on an empty database rather than throwing', async () => {
    await Invoice.deleteMany({});
    const stats = await dashboardStats();
    expect(stats.totalInvoices).toBe(0);
    expect(stats.totalInvoicedPence).toBe(0);
    expect(stats.totalOutstandingPence).toBe(0);
    expect(stats.invoicesThisMonth).toBe(0);
    expect(stats.paidCount).toBe(0);
    expect(stats.partiallyPaidCount).toBe(0);
    expect(stats.unpaidCount).toBe(0);
    expect(stats.totalRecords).toBe(0);
    // The window is still reported in full, every month at zero: the dashboard
    // draws an empty chart rather than no chart.
    expect(stats.monthly).toHaveLength(12);
    expect(stats.monthly.every((m) => m.count === 0 && m.invoicedPence === 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Sorting. The headings in the history table drive these through the URL.
// ---------------------------------------------------------------------------

describe('sorting', () => {
  it('defaults to the newest invoice first, with or without a sort in the URL', async () => {
    const withoutSort = await listInvoices(query(), alice);
    const explicit = await listInvoices(query({ sort: 'date', dir: 'desc' }), alice);
    expect(withoutSort.rows.map((r) => r.id)).toEqual(explicit.rows.map((r) => r.id));
    // The most recent record is the 13 March draft.
    expect(withoutSort.rows[0].invoiceDateISO.startsWith('2026-03-13')).toBe(true);
  });

  it('sorts by total, by balance and by customer, in both directions', async () => {
    const highest = await listInvoices(query({ sort: 'total', dir: 'desc' }), alice);
    expect(highest.rows[0].totalAmountPence).toBe(99_900);
    const lowest = await listInvoices(query({ sort: 'total', dir: 'asc' }), alice);
    expect(lowest.rows[0].totalAmountPence).toBe(0);

    const owed = await listInvoices(query({ sort: 'balance', dir: 'desc' }), alice);
    expect(owed.rows[0].balanceDuePence).toBe(99_900);

    const byName = await listInvoices(query({ sort: 'customer', dir: 'asc' }), alice);
    // The nameless draft sorts first ascending; the named ones follow in order.
    const names = byName.rows.map((r) => r.customerName).filter((n) => n !== '');
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it('sorts by invoice number, keeping drafts together at the unnumbered end', async () => {
    const byNumber = await listInvoices(query({ sort: 'number', dir: 'desc' }), alice);
    const numbered = byNumber.rows.map((r) => r.invoiceNumber).filter((n) => n !== null);
    expect(numbered).toEqual([1024, 1023, 1022, 1021]);
  });

  it('pages a sorted list without losing or repeating a row', async () => {
    // The tie-breaker in every sort is what this checks: page 2 must continue
    // where page 1 stopped, not reshuffle.
    // 5 is the smallest page the schema allows, and there are 6 seeded rows.
    const first = await listInvoices(query({ sort: 'total', dir: 'desc', pageSize: '5', page: '1' }), alice);
    const second = await listInvoices(query({ sort: 'total', dir: 'desc', pageSize: '5', page: '2' }), alice);

    const ids = [...first.rows, ...second.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
    // And the two pages together are still in order.
    const totals = [...first.rows, ...second.rows].map((r) => r.totalAmountPence);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
  });

  it('falls back to the default order rather than failing on a bad sort key', async () => {
    // A hand-edited or stale link must not break the page, and must certainly
    // not reach the database as a field name.
    const hostile = await listInvoices(
      query({ sort: 'customerDetails.address', dir: 'sideways' }),
      alice,
    );
    const normal = await listInvoices(query(), alice);
    expect(hostile.rows.map((r) => r.id)).toEqual(normal.rows.map((r) => r.id));
  });

  it('reports when each row was last edited', async () => {
    const rows = await listInvoices(query(), alice);
    for (const row of rows.rows) {
      expect(Number.isNaN(Date.parse(row.updatedAtISO))).toBe(false);
      expect(Date.parse(row.updatedAtISO)).toBeGreaterThanOrEqual(Date.parse(row.createdAtISO) - 1000);
    }
  });
});

// ---------------------------------------------------------------------------
// The dashboard itself: that the page loads at all, and that what it draws is
// read from the database every time.
// ---------------------------------------------------------------------------

describe('the dashboard', () => {
  type Payload = {
    stats: { totalInvoicedPence: number; totalRecords: number; rangeKey: string };
    recent: Array<{ id: string; canEdit: boolean; canDelete: boolean; createdById: string }>;
    activity: unknown[];
    canViewActivity: boolean;
    nextInvoiceNumber: number;
  };

  const load = async () => {
    const { GET } = await import('@/app/api/dashboard/route');
    return GET(getRequest('/api/dashboard'));
  };

  it('loads its page module without throwing', async () => {
    /**
     * The cheapest guard against the failure that actually happened: a server
     * component that threw at module scope -- a named import that no longer
     * existed -- which reaches the browser as "Internal Server Error" with
     * nothing wrong in any route or query test. Importing the module runs its
     * top level and everything it pulls in.
     */
    const page = await import('@/app/dashboard/page');
    expect(typeof page.default).toBe('function');
  });

  it('answers a signed-in user with every section the page draws', async () => {
    const res = await load();
    expect(res.status).toBe(200);

    const body = await readJson<Payload>(res);
    expect(typeof body.stats.totalInvoicedPence).toBe('number');
    expect(Array.isArray(body.recent)).toBe(true);
    expect(body.recent.length).toBeGreaterThan(0);
    expect(Array.isArray(body.activity)).toBe(true);
    expect(typeof body.canViewActivity).toBe('boolean');
    expect(Number.isInteger(body.nextInvoiceNumber)).toBe(true);
  });

  it('sends the recent rows the same capability flags the history rows carry', async () => {
    // The dashboard draws the same table component, so a row that arrives
    // without these would lose its Edit and Delete buttons there -- or, worse,
    // be drawn with buttons the viewer may not use.
    const body = await readJson<Payload>(await load());

    for (const row of body.recent) {
      expect(typeof row.canEdit).toBe('boolean');
      expect(typeof row.canDelete).toBe('boolean');
    }

    // Alice is the signed-in employee. Her own draft is editable; Bob's is not,
    // though she can see it.
    const hers = body.recent.find((r) => r.createdById === alice && r.canEdit);
    const his = body.recent.filter((r) => r.createdById === bob);
    expect(hers).toBeDefined();
    expect(his.length).toBeGreaterThan(0);
    expect(his.every((r) => r.canEdit === false)).toBe(true);
  });

  it('refuses an anonymous visitor instead of rendering the figures', async () => {
    resetRequestContext();
    const res = await load();
    expect(res.status).toBe(401);

    const text = await res.text();
    expect(text).not.toContain('Acme Haulage');
    expect(text).not.toContain('Bravo Logistics');
  });

  it('reads its figures afresh rather than reporting a fixed total', async () => {
    /**
     * The standing rule is that no dashboard number is hardcoded. This proves
     * it the only way that cannot be faked: add an invoice and watch every
     * figure that should move, move by exactly the right amount.
     */
    const before = (await readJson<Payload>(await load())).stats;

    await seed([
      {
        number: 1025, status: 'finalised', date: '2026-03-20',
        customer: 'Foxtrot Freight', registration: 'KL90 MNO',
        total: 10_000, paid: 0, createdBy: alice,
      },
    ]);

    const after = (await readJson<Payload>(await load())).stats;
    expect(after.totalInvoicedPence).toBe(before.totalInvoicedPence + 10_000);
    expect(after.totalRecords).toBe(before.totalRecords + 1);
  });
});
