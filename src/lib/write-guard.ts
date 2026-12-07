import { PRODUCTION_DB_NAME } from './local-db-guard.mjs';

export class WriteBlockedError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = 'WriteBlockedError';
  }
}

/**
 * True when running local `next dev` (NODE_ENV=development) against the
 * production database name (`mtc_invoice_generator`).
 */
export function isLocalDevTargetingProduction(): boolean {
  const dbName =
    process.env.MONGODB_DB_NAME?.trim() ||
    process.env.MONGODB_DB?.trim() ||
    PRODUCTION_DB_NAME;

  return (
    process.env.NODE_ENV === 'development' &&
    dbName === PRODUCTION_DB_NAME &&
    (process.env.MTC_ATLAS_DEV === 'true' ||
      process.env.MTC_ALLOW_PRODUCTION_DB === 'true')
  );
}

/**
 * Explicit opt-out flag (`MTC_ATLAS_READ_ONLY=true`) for read-only inspection.
 * By default, authorized local development has full application-level
 * read/write access governed by normal role-based authentication and
 * permissions.
 */
export function isProductionWriteApproved(): boolean {
  return process.env.MTC_ATLAS_READ_ONLY !== 'true';
}

/**
 * True only when `MTC_ATLAS_READ_ONLY=true` is explicitly set in local dev.
 */
export function isProductionReadOnlyMode(): boolean {
  return isLocalDevTargetingProduction() && process.env.MTC_ATLAS_READ_ONLY === 'true';
}

/**
 * Enforce the optional read-only boundary before executing any database or
 * external storage write operation.
 */
export function assertProductionWritesAllowed(operation: string): void {
  if (isProductionReadOnlyMode()) {
    throw new WriteBlockedError(
      `Business write operations are disabled because MTC_ATLAS_READ_ONLY=true (${operation}).`,
    );
  }
}

/**
 * Refuse collection-wide `deleteMany({})` or `updateMany({})` outside the test
 * suite so accidental unscoped bulk mutations can never wipe production data.
 */
export function assertScopedBulkMutation(
  operation: 'deleteMany' | 'updateMany',
  filter: unknown,
): void {
  if (process.env.NODE_ENV === 'test') return;
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    throw new WriteBlockedError(
      `Refusing unscoped mongoose:${operation} without an explicit filter.`,
    );
  }
  if (Object.keys(filter as Record<string, unknown>).length === 0) {
    throw new WriteBlockedError(
      `Refusing collection-wide mongoose:${operation} with an empty filter.`,
    );
  }
}

/**
 * Prevent CLI maintenance, migration, and seeding scripts from modifying the
 * production database unless explicitly authorized with
 * `MTC_ALLOW_MAINTENANCE_SCRIPT=true`. Dry-run / read-only modes remain allowed.
 */
export function assertMaintenanceScriptAllowed(scriptName: string, isDryRun = false): void {
  if (isDryRun) return;
  assertProductionWritesAllowed(`script:${scriptName}`);
  const dbName =
    process.env.MONGODB_DB_NAME?.trim() ||
    process.env.MONGODB_DB?.trim() ||
    PRODUCTION_DB_NAME;
  if (
    dbName === PRODUCTION_DB_NAME &&
    process.env.MTC_ALLOW_MAINTENANCE_SCRIPT !== 'true'
  ) {
    throw new WriteBlockedError(
      `Maintenance/migration script "${scriptName}" targeting "${PRODUCTION_DB_NAME}" is disabled unless MTC_ALLOW_MAINTENANCE_SCRIPT=true is explicitly set.`,
    );
  }
}

/**
 * Background workers and scheduled jobs remain disabled whenever
 * MTC_DISABLE_WORKERS=true or read-only mode is active.
 */
export function areBackgroundWorkersDisabled(): boolean {
  return process.env.MTC_DISABLE_WORKERS === 'true' || isProductionReadOnlyMode();
}
