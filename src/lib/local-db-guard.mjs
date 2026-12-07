export const PRODUCTION_DB_NAME = 'mtc_invoice_generator';
export const LOCAL_DB_NAME = 'mtc_invoice_generator_local';
export const LOCAL_DEFAULT_URI = `mongodb://127.0.0.1:27017/${LOCAL_DB_NAME}`;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Extract the database name from a MongoDB URI path, or null if omitted.
 */
export function extractUriDbName(uri) {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!/^mongodb(\+srv)?:\/\//.test(trimmed)) return null;
  const withoutScheme = trimmed.replace(/^mongodb(\+srv)?:\/\//, '');
  const slashIndex = withoutScheme.indexOf('/');
  if (slashIndex === -1) return null;
  const pathAndQuery = withoutScheme.slice(slashIndex + 1);
  const dbPart = pathAndQuery.split('?')[0]?.trim() ?? '';
  return dbPart.length > 0 ? decodeURIComponent(dbPart) : null;
}

/**
 * Extract hostnames from a MongoDB URI authority without ever returning
 * credentials or query parameters.
 */
export function extractUriHosts(uri) {
  if (typeof uri !== 'string') return [];
  const trimmed = uri.trim();
  const match = /^mongodb(\+srv)?:\/\//.exec(trimmed);
  if (!match) return [];

  const afterScheme = trimmed.slice(match[0].length);
  const slashIndex = afterScheme.indexOf('/');
  const queryIndex = afterScheme.indexOf('?');
  let end = afterScheme.length;
  if (slashIndex !== -1) end = Math.min(end, slashIndex);
  if (queryIndex !== -1) end = Math.min(end, queryIndex);

  let authority = afterScheme.slice(0, end);
  const atIndex = authority.lastIndexOf('@');
  if (atIndex !== -1) {
    authority = authority.slice(atIndex + 1);
  }
  if (!authority) return [];

  const hosts = authority.split(',').map((h) => h.trim()).filter(Boolean);
  const hostnames = [];

  for (const hostPort of hosts) {
    let hostname = hostPort;
    if (hostPort.startsWith('[')) {
      const closeBracket = hostPort.indexOf(']');
      if (closeBracket === -1) return [];
      hostname = hostPort.slice(0, closeBracket + 1);
      const rest = hostPort.slice(closeBracket + 1);
      if (rest && !/^:\d+$/.test(rest)) return [];
    } else {
      const colonIndex = hostPort.lastIndexOf(':');
      if (colonIndex !== -1) {
        const portPart = hostPort.slice(colonIndex + 1);
        if (!/^\d+$/.test(portPart)) return [];
        hostname = hostPort.slice(0, colonIndex);
      }
    }
    if (!hostname) return [];
    hostnames.push(hostname.toLowerCase());
  }

  return hostnames;
}

/**
 * Return true only if `uri` is a standard `mongodb://` URI whose every host
 * resolves explicitly to a loopback address (never `mongodb+srv://`, never a
 * remote host).
 */
export function isLoopbackMongoUri(uri) {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (!trimmed.startsWith('mongodb://')) return false;

  const hostnames = extractUriHosts(trimmed);
  if (hostnames.length === 0) return false;

  return hostnames.every((h) => LOOPBACK_HOSTS.has(h));
}

/**
 * Return true if `uri` is a valid non-loopback MongoDB Atlas / remote cluster URI.
 */
export function isAtlasMongoUri(uri) {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (!/^mongodb(\+srv)?:\/\//.test(trimmed)) return false;

  const hostnames = extractUriHosts(trimmed);
  if (hostnames.length === 0) return false;

  if (hostnames.some((h) => LOOPBACK_HOSTS.has(h))) {
    return false;
  }

  if (trimmed.startsWith('mongodb+srv://')) {
    return hostnames.length === 1 && hostnames[0].includes('.');
  }

  return true;
}

/**
 * Strictly validate local-only development configuration.
 *
 * Refuses:
 *  - missing or non-`mongodb://` URIs (including `mongodb+srv://`),
 *  - any non-loopback / remote MongoDB host,
 *  - missing dbName, the production dbName (`mtc_invoice_generator`), or any
 *    dbName other than `mtc_invoice_generator_local`,
 *  - a URI path database name that disagrees with `mtc_invoice_generator_local`.
 *
 * Never echoes the URI or any credentials in error messages.
 */
export function validateLocalDevDatabaseConfig({ uri = '', dbName = '' } = {}) {
  const cleanUri = typeof uri === 'string' ? uri.trim() : '';
  const cleanDb = typeof dbName === 'string' ? dbName.trim() : '';

  if (!cleanUri) {
    throw new Error(
      'Local MongoDB URI is missing. Set MONGODB_URI to mongodb://127.0.0.1:27017/mtc_invoice_generator_local.',
    );
  }
  if (!cleanUri.startsWith('mongodb://')) {
    throw new Error(
      'Local development requires a standard "mongodb://" URI on a loopback host (mongodb+srv:// and remote clusters are refused).',
    );
  }
  if (!isLoopbackMongoUri(cleanUri)) {
    throw new Error(
      'Refusing to start local development against a non-loopback MongoDB host. Use 127.0.0.1 or localhost.',
    );
  }
  if (!cleanDb) {
    throw new Error(
      `MONGODB_DB_NAME is not set. Local development requires "${LOCAL_DB_NAME}".`,
    );
  }
  if (cleanDb === PRODUCTION_DB_NAME) {
    throw new Error(
      `Refusing to use the production database "${PRODUCTION_DB_NAME}" in local development. Use "${LOCAL_DB_NAME}".`,
    );
  }
  if (cleanDb !== LOCAL_DB_NAME) {
    throw new Error(
      `Local development requires database "${LOCAL_DB_NAME}", received "${cleanDb}".`,
    );
  }

  const uriDb = extractUriDbName(cleanUri);
  if (uriDb && uriDb !== LOCAL_DB_NAME) {
    throw new Error(
      `Local MongoDB URI specifies database "${uriDb}", which does not match "${LOCAL_DB_NAME}".`,
    );
  }

  return { uri: cleanUri, dbName: cleanDb };
}

/**
 * Strictly validate local development configuration targeting the existing
 * production MongoDB Atlas cluster (`mtc_invoice_generator`).
 *
 * Refuses:
 *  - missing or non-MongoDB URIs,
 *  - any loopback / local MongoDB URI (never silently falls back to local),
 *  - a host mismatch if `expectedHost` is explicitly configured,
 *  - any database name other than `mtc_invoice_generator`,
 *  - a URI path database name that conflicts with `mtc_invoice_generator`.
 *
 * Never echoes the URI or any credentials in error messages.
 */
export function validateAtlasDevDatabaseConfig({ uri = '', dbName = '', expectedHost = '' } = {}) {
  const cleanUri = typeof uri === 'string' ? uri.trim() : '';
  const cleanDb = typeof dbName === 'string' ? dbName.trim() : '';
  const cleanExpectedHost = typeof expectedHost === 'string' ? expectedHost.trim().toLowerCase() : '';

  if (!cleanUri) {
    throw new Error(
      'MONGODB_URI is missing. Configure your MongoDB Atlas connection string in .env.local or pass MONGODB_URI.',
    );
  }
  if (!/^mongodb(\+srv)?:\/\//.test(cleanUri)) {
    throw new Error('MONGODB_URI must start with "mongodb://" or "mongodb+srv://".');
  }
  if (!isAtlasMongoUri(cleanUri)) {
    throw new Error(
      'Refusing local/loopback MongoDB fallback: Atlas target mode requires the remote MongoDB Atlas cluster URI.',
    );
  }

  if (cleanExpectedHost) {
    const hosts = extractUriHosts(cleanUri);
    const matches = hosts.every(
      (h) => h === cleanExpectedHost || h.endsWith(`.${cleanExpectedHost}`),
    );
    if (!matches) {
      throw new Error(
        `Configured MongoDB URI host does not match expected Atlas host "${cleanExpectedHost}".`,
      );
    }
  }

  if (!cleanDb) {
    throw new Error(
      `MONGODB_DB_NAME is not set. Atlas target mode requires "${PRODUCTION_DB_NAME}".`,
    );
  }
  if (cleanDb !== PRODUCTION_DB_NAME) {
    throw new Error(
      `Atlas target mode requires exact database "${PRODUCTION_DB_NAME}", received "${cleanDb}".`,
    );
  }

  const uriDb = extractUriDbName(cleanUri);
  if (uriDb && uriDb !== PRODUCTION_DB_NAME) {
    throw new Error(
      `MongoDB URI specifies database "${uriDb}", which does not match "${PRODUCTION_DB_NAME}".`,
    );
  }

  return { uri: cleanUri, dbName: cleanDb };
}
