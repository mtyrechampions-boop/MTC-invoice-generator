import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Tests run against a real MongoDB started in-process, as a single-node replica
 * set so that transactions behave exactly as they do on MongoDB Atlas. Mocking
 * the database would not exercise the atomic counter or the unique index, which
 * are the two things most worth testing.
 */
let replSet: MongoMemoryReplSet | undefined;

export async function setup() {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  process.env.MONGODB_URI = replSet.getUri();
  process.env.MONGODB_DB_NAME = 'mtc_invoice_generator_test';
  process.env.SESSION_SECRET = 'test-session-secret-at-least-32-characters-long';
  // SESSION_TTL_HOURS is left unset on purpose, so the tests measure the real
  // default the application ships with (eight hours).
  delete process.env.SESSION_TTL_HOURS;
  return { MONGODB_URI: process.env.MONGODB_URI };
}

export async function teardown() {
  await replSet?.stop();
}
