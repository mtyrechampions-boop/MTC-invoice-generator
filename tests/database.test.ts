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
