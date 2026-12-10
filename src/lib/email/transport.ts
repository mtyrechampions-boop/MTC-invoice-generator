import 'server-only';
import { Resend } from 'resend';

/**
 * The one place this application talks to an e-mail provider.
 *
 * WHY THERE IS A SEAM HERE AT ALL
 * ===============================
 *
 * Every other integration in this codebase could be tested by pointing it at a
 * throwaway instance. E-mail cannot: a test that gets this wrong does not fail,
 * it sends a real invoice to a real customer, and there is no way to take that
 * back. So the network call lives behind a function pointer that the test suite
 * replaces with an in-memory recorder before anything else runs.
 *
 * That makes "no automated test ever sends an e-mail" a property of the
 * structure rather than a rule somebody has to remember. It is also why the
 * default transport refuses outright when it is not configured, instead of
 * quietly doing nothing: a silent no-op is indistinguishable from a successful
 * send, and this module's whole job is never to claim a message went out when
 * it did not.
 *
 * None of the variables read here are NEXT_PUBLIC_, so the key cannot reach the
 * browser bundle. It is never logged, never returned from a route, and never
 * put in an error message -- `EmailTransportError` carries only text that is
 * safe to show a user.
 */

export class EmailTransportError extends Error {
  /** True when retrying later, unchanged, could plausibly succeed. */
  readonly retryable: boolean;
  /** Which of the known failure shapes this is, for the UI and for tests. */
  readonly kind: 'not-configured' | 'rejected' | 'network' | 'too-large';

  constructor(message: string, kind: EmailTransportError['kind'], retryable: boolean) {
    super(message);
    this.name = 'EmailTransportError';
    this.kind = kind;
    this.retryable = retryable;
  }
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  /**
   * A Content-ID, for an image the HTML references as `cid:<id>`.
   *
   * Set only for the brand logo. An attachment with one is an inline part of
   * the message rather than a document the reader is meant to open, which is
   * what lets the logo appear without a public URL to load it from.
   */
  contentId?: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

export interface EmailSendResult {
  /** The provider's message id. The only key a webhook can be matched on. */
  id: string;
}

export type EmailTransport = (message: EmailMessage) => Promise<EmailSendResult>;

/**
 * Resend's documented attachment ceiling for the whole message, 40 MB.
 *
 * Checked before the request rather than after, so an oversized invoice is
 * recorded as a clear, specific failure instead of whatever the provider
 * happens to return for a body that large.
 */
export const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024;

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim());
}

/** The From header, as Resend wants it: `Name <address>` or a bare address. */
export function emailFromHeader(): string {
  const address = process.env.RESEND_FROM_EMAIL?.trim() ?? '';
  const name = process.env.RESEND_FROM_NAME?.trim();
  return name ? `${name} <${address}>` : address;
}

let client: Resend | null = null;
let clientKey: string | null = null;

/**
 * Where the SDK sends its requests. Resend's own API unless told otherwise.
 *
 * RESEND_BASE_URL exists so the browser verification script can point the
 * REAL transport -- the real SDK, the real HTTP request, the real base64
 * attachment -- at a stub listening on 127.0.0.1, and so exercise the whole
 * path end to end without a message leaving the machine.
 *
 * It is a URL and not a mode flag, and that distinction is the safety
 * property: there is no value of this variable that makes the application
 * pretend to send while quietly dropping messages. Set it wrongly in
 * production and sends fail loudly, are recorded as failures and can be
 * retried. A boolean 'test mode' would have failed silently and reported
 * success, which is the one thing this module may never do.
 */
function baseUrl(): string | undefined {
  const url = process.env.RESEND_BASE_URL?.trim();
  return url ? url : undefined;
}

function resendClient(): Resend {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) {
    throw new EmailTransportError(
      'E-mail is not configured, so the invoice could not be sent. Set RESEND_API_KEY and RESEND_FROM_EMAIL, then send it again.',
      'not-configured',
      true,
    );
  }
  // Rebuild if the key or the base URL changed under us, which happens in
  // tests, in the verification script and on a hot reload.
  const fingerprint = `${key}|${baseUrl() ?? ''}`;
  if (!client || clientKey !== fingerprint) {
    const url = baseUrl();
    client = url ? new Resend(key, { baseUrl: url }) : new Resend(key);
    clientKey = fingerprint;
  }
  return client;
}

/**
 * The real transport: the official Resend SDK.
 *
 * The SDK returns `{ data, error }` rather than throwing on a rejected request,
 * so both shapes are turned into the same two outcomes this application
 * understands -- an id, or an EmailTransportError with a message fit to show a
 * user. An id that comes back empty is treated as a failure: without it a
 * webhook could never be matched to this attempt, so the attempt could never be
 * confirmed, and recording it as sent would be a claim we cannot stand behind.
 */
export const resendTransport: EmailTransport = async (message) => {
  if (!process.env.RESEND_FROM_EMAIL?.trim()) {
    throw new EmailTransportError(
      'E-mail is not configured, so the invoice could not be sent. Set RESEND_API_KEY and RESEND_FROM_EMAIL, then send it again.',
      'not-configured',
      true,
    );
  }

  const total = (message.attachments ?? []).reduce((sum, a) => sum + a.content.byteLength, 0);
  if (total > MAX_ATTACHMENT_BYTES) {
    throw new EmailTransportError(
      'The invoice PDF is too large to send by e-mail. Download it and send it manually.',
      'too-large',
      false,
    );
  }

  let response: Awaited<ReturnType<Resend['emails']['send']>>;
  try {
    response = await resendClient().emails.send({
      from: emailFromHeader(),
      to: [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      attachments: (message.attachments ?? []).map((a) => ({
        filename: a.filename,
        content: a.content.toString('base64'),
        // Resend treats an attachment carrying a content_id as an inline part,
        // which is how `cid:mtc-logo` in the HTML resolves to the image.
        ...(a.contentId ? { content_id: a.contentId } : {}),
      })),
    });
  } catch {
    // Deliberately not interpolating the thrown value: a provider error can
    // carry a request URL, and this message is shown in a browser.
    throw new EmailTransportError(
      'The e-mail service could not be reached. The invoice is issued and stored; try sending it again.',
      'network',
      true,
    );
  }

  if (response.error) {
    throw new EmailTransportError(
      `The e-mail service refused the message: ${safeProviderMessage(response.error.message)}`,
      'rejected',
      false,
    );
  }
  const id = response.data?.id;
  if (!id) {
    throw new EmailTransportError(
      'The e-mail service accepted the message but returned no reference, so delivery cannot be confirmed.',
      'rejected',
      true,
    );
  }
  return { id };
};

/**
 * Trim a provider message to something safe to put on a page.
 *
 * Length-capped and stripped of anything that looks like a URL or a key, on the
 * principle that an error string from someone else's service is untrusted input
 * when it is about to be rendered.
 */
function safeProviderMessage(message: string | undefined): string {
  if (!message) return 'no reason given';
  return message
    .replace(/https?:\/\/\S+/g, '[link removed]')
    .replace(/re_[A-Za-z0-9_-]{6,}/g, '[key removed]')
    .slice(0, 200);
}

let active: EmailTransport = resendTransport;

/**
 * Replace the transport. For tests, and for the verification scripts.
 *
 * Returns the previous one so a caller can put it back.
 */
export function setEmailTransport(transport: EmailTransport): EmailTransport {
  const previous = active;
  active = transport;
  return previous;
}

export function resetEmailTransport(): void {
  active = resendTransport;
}

export function sendEmail(message: EmailMessage): Promise<EmailSendResult> {
  return active(message);
}

/**
 * A transport that records instead of sending.
 *
 * Used by the test suite and by the browser verification script, so both can
 * exercise the entire path -- template, attachment, history, status, webhook --
 * with no network and no possibility of reaching a real address.
 */
export function createMemoryTransport(options: { fail?: EmailTransportError } = {}) {
  const sent: Array<EmailMessage & { id: string }> = [];
  let counter = 0;

  const transport: EmailTransport = async (message) => {
    if (options.fail) throw options.fail;
    const total = (message.attachments ?? []).reduce((sum, a) => sum + a.content.byteLength, 0);
    if (total > MAX_ATTACHMENT_BYTES) {
      throw new EmailTransportError(
        'The invoice PDF is too large to send by e-mail. Download it and send it manually.',
        'too-large',
        false,
      );
    }
    counter += 1;
    const id = `memory-${counter}-${Date.now()}`;
    sent.push({ ...message, id });
    return { id };
  };

  return { transport, sent };
}
