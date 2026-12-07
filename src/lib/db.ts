import mongoose from 'mongoose';
import {
  PRODUCTION_DB_NAME,
  LOCAL_DB_NAME,
  extractUriDbName,
  isLoopbackMongoUri,
  isAtlasMongoUri,
  validateLocalDevDatabaseConfig,
  validateAtlasDevDatabaseConfig,
} from './local-db-guard.mjs';
import {
  isLocalDevTargetingProduction,
  isProductionReadOnlyMode,
  assertProductionWritesAllowed,
  assertScopedBulkMutation,
} from './write-guard';

export {
  PRODUCTION_DB_NAME,
  LOCAL_DB_NAME,
  extractUriDbName,
  isLoopbackMongoUri,
  isAtlasMongoUri,
  validateLocalDevDatabaseConfig,
  validateAtlasDevDatabaseConfig,
};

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

const DEFAULT_DB_NAME = PRODUCTION_DB_NAME;

/** Set to "true" to work against the production database on purpose. */
const OVERRIDE_VAR = 'MTC_ALLOW_PRODUCTION_DB';

declare global {
  // eslint-disable-next-line no-var
  var __mtcMongoose:
    | {
        conn: typeof mongoose | null;
        promise: Promise<typeof mongoose> | null;
        announced: boolean;
        listenersBound: boolean;
        readOnlyPluginBound: boolean;
      }
    | undefined;
}

const cache =
  global.__mtcMongoose ?? {
    conn: null,
    promise: null,
    announced: false,
    listenersBound: false,
    readOnlyPluginBound: false,
  };
global.__mtcMongoose = cache;

function ensureReadOnlyPlugin(): void {
  if (cache.readOnlyPluginBound) return;
  cache.readOnlyPluginBound = true;

  mongoose.plugin((schema) => {
    schema.pre('save', function () {
      assertProductionWritesAllowed('mongoose:save');
    });
    schema.pre('insertMany', function () {
      assertProductionWritesAllowed('mongoose:insertMany');
    });
    for (const op of [
      'updateOne',
      'updateMany',
      'findOneAndUpdate',
      'deleteOne',
      'deleteMany',
      'findOneAndDelete',
      'replaceOne',
    ] as const) {
      schema.pre(op, function () {
        if (op === 'deleteMany' || op === 'updateMany') {
          assertScopedBulkMutation(op, this.getFilter());
        }
        assertProductionWritesAllowed(`mongoose:${op}`);
      });
    }
  });
}

ensureReadOnlyPlugin();

export class DatabaseConfigError extends Error {}

/**
 * Raised when the database is unreachable. API routes turn this into a 503 so a
 * request fails loudly instead of silently continuing without data.
 */
export class DatabaseUnavailableError extends Error {}

/**
 * Keep `next dev` off the production database.
 *
 * `npm run dev` loads .env.local, which holds the deployment's own connection
 * details, so the default local setup points a development server -- hot
 * reload, test invoices, half-finished features -- straight at the live data.
 * Nothing warns about it, because from the application's point of view it is
 * simply correctly configured.
 *
 * So in development the database must be named deliberately, and must not be
 * the production one. Two things are refused, both loudly:
 *
 *   - no MONGODB_DB_NAME at all, which would fall back to the production name;
 *   - MONGODB_DB_NAME set to the production database.
 *
 * This checks the DATABASE, not the cluster: a development name on the
 * deployment's own cluster keeps the data apart but still spends that cluster's
 * connections. `npm run dev` (dev:isolated) is the stronger option -- a throwaway
 * in-memory MongoDB with no credentials anywhere.
 *
 * It applies to development only. A production build and the test suite, which
 * sets its own database, are untouched.
 *
 * No value is printed: the message names variables, never their contents.
 */
function assertDevelopmentIsIsolated(
  dbName: string,
  namedDeliberately: boolean,
  uriDbName: string | null,
): void {
  if (process.env.NODE_ENV !== 'development') return;
  if (process.env[OVERRIDE_VAR] === 'true') return;

  const how = [
    'Either:',
    '  - run `npm run dev` (`dev:isolated`) against your persistent local MongoDB (`mtc_invoice_generator_local`); or',
    '  - set MONGODB_DB_NAME in .env.development.local to a development database',
    `    (for example "${LOCAL_DB_NAME}" or "${PRODUCTION_DB_NAME}_dev"), which overrides .env.local in dev; or`,
    `  - set ${OVERRIDE_VAR}=true to use the production database on purpose.`,
  ].join('\n');

  if (!namedDeliberately) {
    throw new DatabaseConfigError(
      `MONGODB_DB_NAME is not set, and in development the application will not fall back to the production database "${PRODUCTION_DB_NAME}".\n${how}`,
    );
  }
  if (dbName === PRODUCTION_DB_NAME || uriDbName === PRODUCTION_DB_NAME) {
    throw new DatabaseConfigError(
      `Refusing to start a development server against the production database "${PRODUCTION_DB_NAME}".\n${how}`,
    );
  }
}

function readUri(): { uri: string; dbName: string } {
  const uri = process.env.MONGODB_URI?.trim();
  // MONGODB_DB is accepted as an alias so an older .env.local keeps working.
  const named = process.env.MONGODB_DB_NAME?.trim() || process.env.MONGODB_DB?.trim();

  if (process.env.MTC_ATLAS_DEV === 'true') {
    try {
      return validateAtlasDevDatabaseConfig({
        uri,
        dbName: named,
        expectedHost: process.env.MONGODB_ATLAS_HOST?.trim(),
      });
    } catch (err) {
      throw new DatabaseConfigError(err instanceof Error ? err.message : String(err));
    }
  }

  if (process.env.MTC_LOCAL_ONLY === 'true') {
    try {
      return validateLocalDevDatabaseConfig({ uri, dbName: named });
    } catch (err) {
      throw new DatabaseConfigError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!uri) {
    throw new DatabaseConfigError(
      'MONGODB_URI is not set. Copy .env.example to .env.local and set your MongoDB Atlas connection string.',
    );
  }
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new DatabaseConfigError('MONGODB_URI must start with "mongodb://" or "mongodb+srv://".');
  }
  const dbName = named || DEFAULT_DB_NAME;
  assertDevelopmentIsIsolated(dbName, Boolean(named), extractUriDbName(uri));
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
  if (isLocalDevTargetingProduction()) {
    // eslint-disable-next-line no-console
    console.log(
      banner([
        'Environment: Local Development',
        'MongoDB Status: CONNECTED',
        `Database: ${dbName}`,
        'Database Target: Existing Production Atlas',
        'Session Isolation: sessions_local',
        ...(isProductionReadOnlyMode() ? ['Mode: READ-ONLY (MTC_ATLAS_READ_ONLY=true)'] : []),
      ]),
    );
    return;
  }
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
        if (!isProductionReadOnlyMode()) {
          if (isLocalDevTargetingProduction()) {
            // Ensure only the isolated local session collection indexes without
            // running syncIndexes() across shared production collections.
            const { LocalSession } = await import('@/models/Session');
            await LocalSession.createIndexes();
          } else {
            await ensureIndexes();
          }
        }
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
