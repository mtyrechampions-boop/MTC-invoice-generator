import mongoose from 'mongoose';

/**
 * MongoDB connection for the MTC Invoice Generator.
 *
 * This database (`mtc_invoice_generator` by default) is deliberately separate from
 * the existing Strapi CMS and CRM databases. Nothing in this application connects
 * to either of those.
 *
 * The connection is cached on `global` so that Next's development hot reload
 * reuses one connection instead of opening a new pool on every edit, which would
 * exhaust the Atlas connection limit within minutes.
 */

const DEFAULT_DB_NAME = 'mtc_invoice_generator';

declare global {
  // eslint-disable-next-line no-var
  var __mtcMongoose:
    | {
        conn: typeof mongoose | null;
        promise: Promise<typeof mongoose> | null;
        announced: boolean;
        listenersBound: boolean;
      }
    | undefined;
}

const cache =
  global.__mtcMongoose ?? { conn: null, promise: null, announced: false, listenersBound: false };
global.__mtcMongoose = cache;

export class DatabaseConfigError extends Error {}

/**
 * Raised when the database is unreachable. API routes turn this into a 503 so a
 * request fails loudly instead of silently continuing without data.
 */
export class DatabaseUnavailableError extends Error {}

function readUri(): { uri: string; dbName: string } {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new DatabaseConfigError(
      'MONGODB_URI is not set. Copy .env.example to .env.local and set your MongoDB Atlas connection string.',
    );
  }
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new DatabaseConfigError('MONGODB_URI must start with "mongodb://" or "mongodb+srv://".');
  }
  // MONGODB_DB is accepted as an alias so an older .env.local keeps working.
  const dbName =
    process.env.MONGODB_DB_NAME?.trim() || process.env.MONGODB_DB?.trim() || DEFAULT_DB_NAME;
  return { uri, dbName };
}

/**
 * Redact credentials so a connection string is never printed or logged in full.
 * Nothing in this module logs a URI, redacted or not -- the banner names only the
 * database -- but the helper is used by error paths and is covered by a test.
 */
export function redactUri(uri: string): string {
  return uri.replace(/\/\/[^@/]*@/, '//<credentials>@');
}

const RULE = '========================================';

function banner(lines: string[]): string {
  return ['', RULE, 'MTC INVOICE GENERATOR', ...lines, RULE, ''].join('\n');
}

function announceConnected(dbName: string): void {
  if (cache.announced) return;
  cache.announced = true;
  // eslint-disable-next-line no-console
  console.log(banner(['MongoDB Status: CONNECTED', `Database: ${dbName}`]));
}

function announceFailed(dbName: string, reason: string): void {
  // eslint-disable-next-line no-console
  console.error(
    banner([
      'MongoDB Status: CONNECTION FAILED',
      'Reason: Unable to connect to MongoDB Atlas.',
      // The driver's own message, which never contains the credentials.
      `Detail: ${reason}`,
      `Database: ${dbName}`,
    ]),
  );
}

/**
 * Log the connection lifecycle once per process.
 *
 * These are events, not per-request chatter: 'connected' only fires on a real
 * (re)connection, so an ordinary API request prints nothing.
 */
function bindConnectionListeners(dbName: string): void {
  if (cache.listenersBound) return;
  cache.listenersBound = true;

  const conn = mongoose.connection;

  conn.on('disconnected', () => {
    // eslint-disable-next-line no-console
    console.warn(
      banner(['MongoDB Status: DISCONNECTED', 'The driver will retry automatically.']),
    );
    // A later reconnection should announce itself.
    cache.announced = false;
  });

  conn.on('reconnected', () => {
    // eslint-disable-next-line no-console
    console.log(banner(['MongoDB Status: RECONNECTED', `Database: ${dbName}`]));
    cache.announced = true;
  });

  conn.on('error', (err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(
      `[mtc-invoice-generator] MongoDB error: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
}

export async function connectToDatabase(): Promise<typeof mongoose> {
  if (cache.conn && cache.conn.connection.readyState === 1) return cache.conn;

  if (!cache.promise) {
    const { uri, dbName } = readUri();

    mongoose.set('strictQuery', true);

    /**
     * NOTE ON NoSQL INJECTION
     * -----------------------
     * `mongoose.set('sanitizeFilter', true)` is deliberately NOT used globally.
     * It wraps every field value containing a `$` key in `$eq`, which breaks
     * legitimate operators as well as injected ones -- `{ expiresAt: { $gt: now } }`
     * becomes `{ expiresAt: { $eq: { $gt: now } } }` and throws a CastError. A
     * global setting that has to be worked around with `mongoose.trusted()` at
     * every real operator is one missed call away from a broken query in
     * production.
     *
     * Injection is closed off at the boundary instead, which is where it belongs:
     *
     *  - Every request body and query string is parsed by a Zod schema whose
     *    fields are strings, numbers, booleans and enums only (src/lib/validation.ts).
     *    A `{ "$ne": null }` payload fails validation with a 422 and never reaches
     *    a query.
     *  - Filters are built by our own code from those validated primitives,
     *    never by spreading a request body into a filter object.
     *  - User text that becomes a regular expression is escaped first.
     *  - `sanitizeFilter` IS applied per query at the few places where a value
     *    from the client is used directly as a filter value, as a second line of
     *    defence.
     *
     * tests/security.test.ts exercises all of this with real injection payloads.
     */
    mongoose.set('sanitizeFilter', false);

    bindConnectionListeners(dbName);

    cache.promise = mongoose
      .connect(uri, {
        dbName,
        serverSelectionTimeoutMS: 10_000,
        maxPoolSize: 10,
        retryWrites: true,
      })
      .then(async (m) => {
        // Only announce once the driver has actually confirmed the connection.
        announceConnected(dbName);
        await ensureIndexes();
        return m;
      })
      .catch((err: unknown) => {
        // Clear the cached promise so the next request retries rather than
        // replaying this rejection for the lifetime of the process.
        cache.promise = null;
        const message = err instanceof Error ? err.message : String(err);
        announceFailed(dbName, message);
        throw new DatabaseUnavailableError(`Could not connect to MongoDB: ${message}`);
      });
  }

  cache.conn = await cache.promise;
  return cache.conn;
}

/**
 * Build every index declared on the models. Called once per process after the
 * first successful connection.
 */
async function ensureIndexes(): Promise<void> {
  const { User } = await import('@/models/User');
  const { Invoice } = await import('@/models/Invoice');
  const { InvoiceCounter } = await import('@/models/InvoiceCounter');
  const { CompanySettings } = await import('@/models/CompanySettings');
  const { AuditLog } = await import('@/models/AuditLog');
  const { Session } = await import('@/models/Session');
  const { LoginAttempt } = await import('@/models/LoginAttempt');
  const { InitialSetup } = await import('@/models/InitialSetup');

  await Promise.all([
    User.syncIndexes(),
    Invoice.syncIndexes(),
    InvoiceCounter.syncIndexes(),
    CompanySettings.syncIndexes(),
    AuditLog.syncIndexes(),
    Session.syncIndexes(),
    LoginAttempt.syncIndexes(),
    // The unique index here is what makes first-run registration race-safe, so
    // it must exist before the first request can reach the handler.
    InitialSetup.syncIndexes(),
  ]);
}

export async function disconnectFromDatabase(): Promise<void> {
  if (cache.conn) {
    await cache.conn.disconnect();
    cache.conn = null;
    cache.promise = null;
    cache.announced = false;
  }
}

/** True when the deployment is configured against a replica set, which transactions need. */
export async function supportsTransactions(): Promise<boolean> {
  try {
    const conn = await connectToDatabase();
    const admin = conn.connection.db?.admin();
    if (!admin) return false;
    const info = await admin.command({ hello: 1 });
    return Boolean(info.setName || info.msg === 'isdbgrid');
  } catch {
    return false;
  }
}
