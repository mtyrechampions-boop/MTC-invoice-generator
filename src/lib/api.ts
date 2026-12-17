import 'server-only';
import { NextResponse } from 'next/server';
import { ZodError, type ZodType, type ZodTypeDef } from 'zod';
import { AuthError } from '@/lib/permissions';
import { InvoiceServiceError } from '@/features/invoice/service';
import { CustomerServiceError } from '@/features/customer/service';
import { EmailServiceError } from '@/features/email/service';
import { HistoricalInvoiceServiceError } from '@/features/historical-invoice/service';
import { CalculationError } from '@/features/calculations/engine';
import { MoneyError } from '@/lib/money';
import { DatabaseConfigError, DatabaseUnavailableError } from '@/lib/db';
import { WriteBlockedError } from '@/lib/write-guard';
import { fieldErrors } from '@/lib/validation';

/**
 * Shared API plumbing.
 *
 * The important rule here is that internal failures never reach the browser
 * verbatim: a Mongo error can carry a connection string, a stack trace can carry
 * filesystem paths. Known error types are translated into a safe message; anything
 * unrecognised is logged server-side and reported as a generic 500.
 */

export interface ApiErrorBody {
  error: string;
  fields?: Record<string, string>;
}

export function ok<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data as object, { status });
}

export function fail(message: string, status = 400, fields?: Record<string, string>) {
  const body: ApiErrorBody = { error: message };
  if (fields) body.fields = fields;
  return NextResponse.json(body, { status });
}

export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof ZodError) {
    return fail('Please correct the highlighted fields.', 422, fieldErrors(err));
  }
  if (err instanceof AuthError) {
    return fail(err.message, err.status);
  }
  if (err instanceof InvoiceServiceError) {
    return fail(err.message, err.status);
  }
  if (err instanceof CustomerServiceError) {
    return fail(err.message, err.status);
  }
  if (err instanceof EmailServiceError) {
    return fail(err.message, err.status);
  }
  if (err instanceof HistoricalInvoiceServiceError) {
    const body: ApiErrorBody & Record<string, unknown> = {
      error: err.message,
      ...(err.details ?? {}),
    };
    return NextResponse.json(body, { status: err.status });
  }
  if (err instanceof CalculationError || err instanceof MoneyError) {
    return fail(err.message, 400);
  }
  if (
    err instanceof WriteBlockedError ||
    (err instanceof Error && err.name === 'WriteBlockedError')
  ) {
    return fail(err.message, 403);
  }
  if (err instanceof DatabaseUnavailableError) {
    // eslint-disable-next-line no-console
    console.error('[mtc-invoice-generator] database unavailable:', err.message);
    // 503, not 500: the request is fine, the dependency is not. Nothing silently
    // continues without the database.
    return fail('The database is currently unavailable. Please try again shortly.', 503);
  }
  if (err instanceof DatabaseConfigError) {
    // eslint-disable-next-line no-console
    console.error('[mtc-invoice-generator] configuration error:', err.message);
    return fail('The application is not configured correctly. Contact your administrator.', 500);
  }

  // eslint-disable-next-line no-console
  console.error('[mtc-invoice-generator] unhandled API error:', err);
  return fail('Something went wrong. Please try again.', 500);
}

/**
 * Parse and validate a JSON body, rejecting anything malformed.
 *
 * Note the three type parameters. A schema's input and output types differ as
 * soon as it transforms -- moneyString accepts "1,000.00" and yields "1000.00" --
 * and the single-parameter ZodSchema<T> alias collapses the two, which makes
 * callers see the raw input shape instead of the validated one.
 */
export async function parseBody<Out, Def extends ZodTypeDef, In>(
  request: Request,
  schema: ZodType<Out, Def, In>,
): Promise<Out> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ZodError([
      { code: 'custom', path: ['_'], message: 'The request body must be valid JSON.' },
    ]);
  }
  return schema.parse(raw);
}

export function parseQuery<Out, Def extends ZodTypeDef, In>(
  request: Request,
  schema: ZodType<Out, Def, In>,
): Out {
  const url = new URL(request.url);
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  return schema.parse(params);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence: reject a state-changing request that did not come from this site.
 *
 * The session cookie is SameSite=Lax, which already stops a cross-site POST from
 * carrying it. This is the second layer, for the cases Lax does not cover (a
 * same-site subdomain, a browser that handles Lax loosely) and it costs one
 * header comparison.
 *
 * The check is on Origin, falling back to Referer. A request with neither is
 * allowed through only when it is not a browser form post: fetch() from our own
 * pages always sends Origin, and server-to-server callers (the test suite, curl)
 * are not subject to CSRF because they carry no ambient cookie.
 */
function sameOrigin(request: Request): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

  const source = request.headers.get('origin') ?? request.headers.get('referer');
  if (!source) return true; // Not a browser-driven cross-site form post.

  let sourceHost: string;
  try {
    sourceHost = new URL(source).host;
  } catch {
    return false; // A malformed Origin is not something to trust.
  }

  // Compare against the host the request actually arrived on, so the check keeps
  // working behind a proxy and on any deployment domain without configuration.
  const forwardedHost = request.headers.get('x-forwarded-host');
  const host = forwardedHost ?? request.headers.get('host') ?? new URL(request.url).host;

  if (sourceHost === host) return true;

  // APP_URL is accepted too, for a deployment that terminates TLS somewhere that
  // rewrites Host without setting X-Forwarded-Host.
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl) {
    try {
      if (new URL(appUrl).host === sourceHost) return true;
    } catch {
      // A misconfigured APP_URL must not make the check pass.
    }
  }
  return false;
}

/** Wrap a route handler so no unexpected throw escapes as an HTML error page. */
export function route<Args extends unknown[]>(
  handler: (request: Request, ...args: Args) => Promise<NextResponse>,
) {
  return async (request: Request, ...args: Args): Promise<NextResponse> => {
    try {
      if (!sameOrigin(request)) {
        return fail('This request did not come from the application.', 403);
      }
      return await handler(request, ...args);
    } catch (err) {
      /**
       * A rejected payload is logged, by field, before the 422 goes out.
       *
       * Validation failures were the only error class here that left no trace
       * on the server: a 500 logs, a 503 logs, a 422 just answered the browser
       * and vanished. That is the one you most need a record of, because the
       * browser is somebody else's -- diagnosing a rejected figure on a
       * deployment meant asking the person at the counter to open the Network
       * tab and read JSON back.
       *
       * Field PATHS and the validation messages only. Never the values: those
       * are the customer's name, address and e-mail, and a log is the wrong
       * place for them.
       */
      if (err instanceof ZodError) {
        try {
          const { pathname } = new URL(request.url);
          // eslint-disable-next-line no-console
          console.warn(
            `[mtc-invoice-generator] 422 ${request.method} ${pathname} rejected:`,
            JSON.stringify(fieldErrors(err)),
          );
        } catch {
          // A log must never be the reason a request fails.
        }
      }
      return toErrorResponse(err);
    }
  };
}
