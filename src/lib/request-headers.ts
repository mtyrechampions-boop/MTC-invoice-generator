/**
 * Names shared between the middleware (edge runtime) and server components.
 *
 * Kept in their own module with no dependencies, because middleware cannot
 * import anything that pulls in Mongoose, and a server component should not
 * import the middleware module itself.
 */

/** The session cookie. Opaque token; the server stores only its hash. */
export const SESSION_COOKIE = 'mtc_session';

/**
 * The request path, forwarded by middleware because a server component cannot
 * read it. Our own header name on purpose: Next's internal path headers are
 * undocumented and have changed between releases, and a client cannot forge
 * this one because middleware overwrites it on every matched request.
 */
export const PATHNAME_HEADER = 'x-mtc-pathname';
