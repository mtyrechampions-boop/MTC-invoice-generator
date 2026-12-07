import 'server-only';
import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import { InitialSetup, INITIAL_SETUP_LATCH } from '@/models/InitialSetup';

/**
 * Is first-time administrator registration still open?
 *
 * Two conditions, and both have to hold:
 *
 *  - the InitialSetup latch has not been written. This is the authoritative one:
 *    once setup has completed, registration is closed for good, even if every
 *    user is later removed from the database.
 *  - no user accounts exist. This catches an installation seeded from the command
 *    line before the latch existed, so an older database cannot be re-registered.
 *
 * This is only a pre-check for display and for a clean error message. The
 * guarantee that exactly one administrator can ever be registered comes from the
 * unique index on the latch, claimed inside POST /api/auth/register.
 *
 * It lives in lib/ rather than in the route module because a Next route file may
 * export only its handlers and route config.
 */
export async function isRegistrationOpen(): Promise<boolean> {
  await connectToDatabase();
  const [latched, hasUser] = await Promise.all([
    InitialSetup.exists({ latch: INITIAL_SETUP_LATCH }),
    // Use exists() rather than estimatedDocumentCount(): WiredTiger collection
    // metadata can report a stale non-zero count after deletions or restarts
    // even when zero user documents exist.
    User.exists({}),
  ]);
  return !latched && !hasUser;
}
