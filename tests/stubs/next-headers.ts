/**
 * In-memory stand-in for `next/headers`.
 *
 * The real `cookies()` and `headers()` only work inside a request. Stubbing them
 * lets the tests drive the actual route handlers -- the same code that runs in
 * production, including its permission checks -- instead of testing a
 * reimplementation of them.
 *
 * The store is module-level and therefore shared across a test file, which is
 * what we want: it behaves like one browser holding one cookie jar. Call
 * `resetRequestContext()` between tests.
 */

export interface StubCookie {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

const cookieJar = new Map<string, StubCookie>();
const headerBag = new Map<string, string>();

export const cookieStore = {
  get(name: string): StubCookie | undefined {
    return cookieJar.get(name);
  },
  getAll(): StubCookie[] {
    return [...cookieJar.values()];
  },
  has(name: string): boolean {
    return cookieJar.has(name);
  },
  set(
    name: string | { name: string; value: string },
    value?: string,
    options?: Record<string, unknown>,
  ): void {
    if (typeof name === 'object') {
      cookieJar.set(name.name, { name: name.name, value: name.value });
      return;
    }
    cookieJar.set(name, { name, value: value ?? '', options });
  },
  /**
   * Next's own cookie store takes either a name or an options object carrying
   * the path the cookie was set with, and the application uses the latter so
   * that a cookie scoped to a basePath is actually removed. The stub has to
   * accept both forms or it would report a successful delete as a failure.
   */
  delete(name: string | { name: string; path?: string; domain?: string }): void {
    cookieJar.delete(typeof name === 'string' ? name : name.name);
  },
};

export const headerStore = {
  get(name: string): string | null {
    return headerBag.get(name.toLowerCase()) ?? null;
  },
  has(name: string): boolean {
    return headerBag.has(name.toLowerCase());
  },
  set(name: string, value: string): void {
    headerBag.set(name.toLowerCase(), value);
  },
  entries(): IterableIterator<[string, string]> {
    return headerBag.entries();
  },
  forEach(fn: (value: string, key: string) => void): void {
    headerBag.forEach(fn);
  },
};

export async function cookies() {
  return cookieStore;
}

export async function headers() {
  return headerStore;
}

export function draftMode() {
  return { isEnabled: false, enable() {}, disable() {} };
}

// ------------------------------------------------------------------ test API

/** Forget the cookie jar and headers — a fresh anonymous browser. */
export function resetRequestContext(): void {
  cookieJar.clear();
  headerBag.clear();
}

/** The session cookie the handlers set, so a test can inspect or forge it. */
export function getCookie(name: string): string | undefined {
  return cookieJar.get(name)?.value;
}

export function setCookie(name: string, value: string): void {
  cookieJar.set(name, { name, value });
}

export function setHeader(name: string, value: string): void {
  headerStore.set(name, value);
}
