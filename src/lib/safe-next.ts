/**
 * WHERE A SIGN-IN IS ALLOWED TO SEND SOMEONE
 * ==========================================
 *
 * The middleware puts the page an anonymous visitor was heading for into
 * `?next=` on the sign-in URL, and the sign-in form navigates there afterwards.
 * That parameter is in the address bar, so it is attacker-supplied: a crafted
 * link such as
 *
 *   /login?next=https://not-really-mtc.example/sign-in
 *
 * would, with a naive `router.replace(next)`, use our own sign-in page as the
 * hop in a phishing chain -- the victim sees the real domain, signs in, and is
 * handed to a page that is not ours.
 *
 * So the value is not sanitised, it is *validated*: anything that is not a plain
 * in-application dashboard path is discarded in favour of /dashboard. Rejecting
 * rather than repairing is the point. There is no partial credit for a hostile
 * destination, and a rewrite rule ("strip the host and keep the path") is the
 * kind of thing that gets outwitted by the next encoding trick.
 *
 * This lives in its own module, with no imports, because two different runtimes
 * need to agree about it: the sign-in form in the browser, and the tests. It is
 * a pure function of a string, which is the only reason that agreement is
 * cheap to verify.
 */

/** The destination used whenever the requested one is not acceptable. */
export const DEFAULT_NEXT_PATH = '/dashboard';

/**
 * The post-sign-in destination for a `next` parameter, or /dashboard.
 *
 * Accepted: a path beginning `/dashboard`, optionally with a query string or
 * fragment -- the shape the middleware itself writes.
 *
 * Rejected, in every case by falling back to /dashboard:
 *   - an absolute URL, with any scheme, including `javascript:` and `data:`;
 *   - a protocol-relative `//host`, which a browser resolves as another origin;
 *   - the backslash forms `/\host` and `\\host`, which some browsers normalise
 *     to the protocol-relative one;
 *   - any path outside /dashboard, so the parameter cannot be used to steer
 *     someone to an unexpected part of the application either;
 *   - a value carrying a control character or a newline, which could be used to
 *     split a header or smuggle a second value.
 */
export function safeNextPath(value: string | null | undefined): string {
  if (!value) return DEFAULT_NEXT_PATH;

  // A control character has no business in a path, and CR/LF in particular are
  // the ingredients of a header-splitting attempt.
  if (/[\u0000-\u001f\u007f]/.test(value)) return DEFAULT_NEXT_PATH;

  // Must be a path on this origin: one leading slash, and the second character
  // must not turn it into an authority. '//evil.com' and '/\evil.com' both do.
  if (!value.startsWith('/')) return DEFAULT_NEXT_PATH;
  if (value.startsWith('//') || value.startsWith('/\\')) return DEFAULT_NEXT_PATH;

  /**
   * And it must be a dashboard page.
   *
   * The boundary is checked, not just the prefix: '/dashboard-elsewhere' starts
   * with '/dashboard' but is a different route, so only '/dashboard' exactly or
   * '/dashboard' followed by a separator is accepted.
   */
  if (value === DEFAULT_NEXT_PATH) return value;
  if (/^\/dashboard[/?#]/.test(value)) return value;

  return DEFAULT_NEXT_PATH;
}
