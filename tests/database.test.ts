import { describe, it, expect, vi, afterEach } from 'vitest';
import { redactUri } from '@/lib/db';

/**
 * The MongoDB connection banners are a stated requirement, so they are tested
 * rather than eyeballed. Each case loads a fresh copy of the module with
 * vi.resetModules(), because the real module caches its connection -- and its
 * "already announced" flag -- on globalThis for the life of the process.
 */

const RULE = '========================================';

function captureConsole() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  const spies = [
    vi.spyOn(console, 'log').mockImplementation(record),
    vi.spyOn(console, 'warn').mockImplementation(record),
    vi.spyOn(console, 'error').mockImplementation(record),
  ];
  return {
    text: () => lines.join('\n'),
    restore: () => spies.forEach((s) => s.mockRestore()),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('connection banner', () => {
  it('reports a successful connection, naming the database', async () => {
    vi.resetModules();
    const captured = captureConsole();
    try {
      const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
      await connectToDatabase();
      await disconnectFromDatabase();
    } finally {
      captured.restore();
    }

    const text = captured.text();
    expect(text).toContain(RULE);
    expect(text).toContain('MTC INVOICE GENERATOR');
    expect(text).toContain('MongoDB Status: CONNECTED');
    expect(text).toContain(`Database: ${process.env.MONGODB_DB_NAME}`);
  });

  it('does not repeat the banner on every call', async () => {
    vi.resetModules();
    const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
    await connectToDatabase();

    const captured = captureConsole();
    try {
      // What an API request does: the connection is already up, so there must be
      // no further output.
      await connectToDatabase();
      await connectToDatabase();
      await connectToDatabase();
    } finally {
      captured.restore();
    }

    expect(captured.text()).not.toContain('MongoDB Status');
    await disconnectFromDatabase();
  });

  it('reports a failed connection without printing the connection string', async () => {
    vi.resetModules();
    // Port 1 on the loopback interface refuses immediately, so this fails fast
    // and deterministically without reaching the network.
    vi.stubEnv('MONGODB_URI', 'mongodb://invoice_user:sup3rSecret@127.0.0.1:1/?directConnection=true');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    const captured = captureConsole();
    let thrown: unknown;
    try {
      const { connectToDatabase, DatabaseUnavailableError } = await import('@/lib/db');
      try {
        await connectToDatabase();
      } catch (err) {
        thrown = err;
        expect(err).toBeInstanceOf(DatabaseUnavailableError);
      }
    } finally {
      captured.restore();
    }

    expect(thrown).toBeTruthy();

    const text = captured.text();
    expect(text).toContain(RULE);
    expect(text).toContain('MTC INVOICE GENERATOR');
    expect(text).toContain('MongoDB Status: CONNECTION FAILED');
    expect(text).toContain('Reason: Unable to connect to MongoDB Atlas.');
    expect(text).toContain('Database: mtc_invoice_generator');

    // The whole point: no credentials, no connection string.
    expect(text).not.toContain('sup3rSecret');
    expect(text).not.toContain('invoice_user');
    expect(text).not.toContain('mongodb://');
  }, 60_000);

  it('refuses to start without a connection string, and says what to do', async () => {
    vi.resetModules();
    vi.stubEnv('MONGODB_URI', '');

    const { connectToDatabase, DatabaseConfigError } = await import('@/lib/db');
    await expect(connectToDatabase()).rejects.toBeInstanceOf(DatabaseConfigError);
  });

  it('rejects a connection string that is not a MongoDB URI', async () => {
    vi.resetModules();
    vi.stubEnv('MONGODB_URI', 'postgres://localhost/invoices');

    const { connectToDatabase, DatabaseConfigError } = await import('@/lib/db');
    await expect(connectToDatabase()).rejects.toBeInstanceOf(DatabaseConfigError);
  });
});

describe('a development server cannot open the production database', () => {
  /**
   * `npm run dev` loads .env.local, which is the deployment's own
   * configuration, so the default local setup points a development server at
   * the live invoice data with nothing to say so. The connection module refuses
   * that in development; these tests pin both halves of the refusal and the
   * fact that it stays out of the way everywhere else.
   *
   * Each case stubs NODE_ENV, because the guard is deliberately development-only
   * -- a production build and this suite must be untouched by it.
   */
  const PRODUCTION_DB = 'mtc_invoice_generator';

  async function connectWith(env: Record<string, string>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const db = await import('@/lib/db');
    return { db, attempt: () => db.connectToDatabase() };
  }

  it('refuses when the database is not named, rather than falling back to production', async () => {
    const { db, attempt } = await connectWith({ NODE_ENV: 'development', MONGODB_DB_NAME: '', MONGODB_DB: '' });
    await expect(attempt()).rejects.toBeInstanceOf(db.DatabaseConfigError);
  });

  it('refuses when the database named IS the production one', async () => {
    const { db, attempt } = await connectWith({ NODE_ENV: 'development', MONGODB_DB_NAME: PRODUCTION_DB });
    await expect(attempt()).rejects.toBeInstanceOf(db.DatabaseConfigError);
  });

  it('says how to fix it, and names no connection string', async () => {
    const { attempt } = await connectWith({ NODE_ENV: 'development', MONGODB_DB_NAME: PRODUCTION_DB });

    const message = await attempt().then(() => '', (e: unknown) => (e instanceof Error ? e.message : String(e)));

    // The three ways out, by name, so the message is actionable on its own.
    expect(message).toContain('dev:isolated');
    expect(message).toContain('.env.development.local');
    expect(message).toContain('MTC_ALLOW_PRODUCTION_DB');
    // And nothing that could carry a credential.
    expect(message).not.toContain('mongodb://');
    expect(message).not.toContain('mongodb+srv://');
    expect(message).not.toContain('@');
  });

  it('allows a development database of its own', async () => {
    const { db, attempt } = await connectWith({
      NODE_ENV: 'development',
      MONGODB_DB_NAME: `${PRODUCTION_DB}_dev`,
    });
    await expect(attempt()).resolves.toBeTruthy();
    await db.disconnectFromDatabase();
  });

  it('allows the production database when asked for it deliberately', async () => {
    // The escape hatch exists because reading live data is sometimes the job.
    // It has to be set by hand, for that session, and is in no committed file.
    const { db, attempt } = await connectWith({
      NODE_ENV: 'development',
      MONGODB_DB_NAME: PRODUCTION_DB,
      MTC_ALLOW_PRODUCTION_DB: 'true',
    });
    await expect(attempt()).resolves.toBeTruthy();
    await db.disconnectFromDatabase();
  });

  it('leaves production and this test suite alone', async () => {
    for (const nodeEnv of ['production', 'test']) {
      const { db, attempt } = await connectWith({ NODE_ENV: nodeEnv, MONGODB_DB_NAME: PRODUCTION_DB });
      await expect(attempt()).resolves.toBeTruthy();
      await db.disconnectFromDatabase();
    }
  });
});

describe('redactUri', () => {
  it('removes the credentials from an Atlas connection string', () => {
    const redacted = redactUri(
      'mongodb+srv://invoice_user:sup3rSecret@cluster0.abcde.mongodb.net/db?retryWrites=true',
    );
    expect(redacted).not.toContain('sup3rSecret');
    expect(redacted).not.toContain('invoice_user');
    expect(redacted).toContain('<credentials>');
    expect(redacted).toContain('cluster0.abcde.mongodb.net');
  });

  it('leaves a credential-free string alone', () => {
    expect(redactUri('mongodb://127.0.0.1:27017/db')).toBe('mongodb://127.0.0.1:27017/db');
  });
});

describe('persistent local MongoDB configuration guard', () => {
  it('accepts loopback URIs targeting mtc_invoice_generator_local', async () => {
    const { validateLocalDevDatabaseConfig, isLoopbackMongoUri, extractUriDbName, LOCAL_DB_NAME } =
      await import('@/lib/db');

    expect(isLoopbackMongoUri('mongodb://127.0.0.1:27017/mtc_invoice_generator_local')).toBe(true);
    expect(isLoopbackMongoUri('mongodb://localhost:27017/mtc_invoice_generator_local')).toBe(true);
    expect(isLoopbackMongoUri('mongodb://[::1]:27017/mtc_invoice_generator_local')).toBe(true);
    expect(extractUriDbName('mongodb://127.0.0.1:27017/mtc_invoice_generator_local?retryWrites=true')).toBe(
      LOCAL_DB_NAME,
    );

    expect(
      validateLocalDevDatabaseConfig({
        uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator_local',
        dbName: LOCAL_DB_NAME,
      }),
    ).toEqual({
      uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator_local',
      dbName: LOCAL_DB_NAME,
    });
  });

  it('rejects Atlas/SRV, remote hosts, production dbName, and mismatched URI dbNames', async () => {
    const { validateLocalDevDatabaseConfig, isLoopbackMongoUri } = await import('@/lib/db');

    expect(isLoopbackMongoUri('mongodb+srv://cluster0.example.mongodb.net/mtc_invoice_generator_local')).toBe(
      false,
    );
    expect(isLoopbackMongoUri('mongodb://10.0.0.5:27017/mtc_invoice_generator_local')).toBe(false);
    expect(isLoopbackMongoUri('mongodb://127.0.0.1:27017,remote.example:27017/mtc_invoice_generator_local')).toBe(
      false,
    );

    const badCases = [
      { uri: '', dbName: 'mtc_invoice_generator_local' },
      { uri: 'mongodb+srv://user:pass@cluster.mongodb.net/mtc_invoice_generator_local', dbName: 'mtc_invoice_generator_local' },
      { uri: 'mongodb://db.example.com:27017/mtc_invoice_generator_local', dbName: 'mtc_invoice_generator_local' },
      { uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator', dbName: 'mtc_invoice_generator' },
      { uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator', dbName: 'mtc_invoice_generator_local' },
      { uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator_local', dbName: 'mtc_invoice_generator_dev' },
      { uri: 'mongodb://127.0.0.1:27017/mtc_invoice_generator_local', dbName: '' },
    ];

    for (const c of badCases) {
      expect(() => validateLocalDevDatabaseConfig(c)).toThrow();
    }
  });

  it('enforces MTC_LOCAL_ONLY even if MTC_ALLOW_PRODUCTION_DB is set', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MTC_LOCAL_ONLY', 'true');
    vi.stubEnv('MTC_ALLOW_PRODUCTION_DB', 'true');
    vi.stubEnv('MONGODB_URI', 'mongodb://127.0.0.1:27017/mtc_invoice_generator');
    vi.stubEnv('MONGODB_DB_NAME', 'mtc_invoice_generator');

    const { connectToDatabase, DatabaseConfigError } = await import('@/lib/db');
    await expect(connectToDatabase()).rejects.toBeInstanceOf(DatabaseConfigError);
  });
});
