import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { route } from '@/lib/api';
import { applyEmailEvent } from '@/features/email/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Delivery events from Resend.
 *
 * THIS IS THE ONLY UNAUTHENTICATED ENDPOINT THAT WRITES
 * =====================================================
 *
 * It has to be: Resend has no session and cannot be given one. What takes the
 * place of a session is the signature, and the rules that follow from that are
 * strict.
 *
 *   1. THE RAW BODY IS VERIFIED BEFORE IT IS PARSED. The signature covers the
 *      exact bytes that were sent; parsing first and re-serialising would
 *      compare a signature against a different string. So the body is read as
 *      text, verified, and only then treated as JSON.
 *
 *   2. NO SECRET, NO ENTRY. An unset RESEND_WEBHOOK_SECRET is not a reason to
 *      accept the request -- it is a reason to refuse every request, because an
 *      endpoint that writes on an unverified payload is an open endpoint.
 *
 *   3. IT CAN ONLY MOVE A DELIVERY STATUS. There is no path from here to an
 *      invoice's figures, its status, its PDF or its number. The worst a
 *      perfectly forged event could do is mislabel one e-mail attempt.
 *
 *   4. A REPLAY CHANGES NOTHING. The event id is recorded on the delivery and
 *      an event already seen is dropped, so the at-least-once delivery that
 *      every webhook provider offers cannot double-count anything.
 *
 * It answers 200 to anything it has verified, including an event it does not
 * recognise and an event about a message this application has no record of.
 * A non-2xx reply makes Resend retry, and retrying will not make an unknown
 * event known -- it would only produce a queue that never drains.
 */

export const POST = route(async (request): Promise<NextResponse> => {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    // Deliberately 503 rather than 500: nothing is wrong with the request, the
    // receiver is simply not configured to trust anything yet.
    return NextResponse.json({ error: 'Webhooks are not configured.' }, { status: 503 });
  }

  const payload = await request.text();

  /**
   * The three signed headers, under both their names.
   *
   * Resend signs with the Standard Webhooks scheme, whose headers were
   * originally `svix-*` and are being renamed to `webhook-*`. Both are read
   * so that a rename at the far end does not silently start rejecting every
   * event -- a failure that would look exactly like an attack.
   */
  const header = (a: string, b: string) => request.headers.get(a) ?? request.headers.get(b) ?? '';
  const id = header('svix-id', 'webhook-id');
  const timestamp = header('svix-timestamp', 'webhook-timestamp');
  const signature = header('svix-signature', 'webhook-signature');

  if (!id || !timestamp || !signature) {
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 401 });
  }

  let event: { type?: string; data?: { email_id?: string }; created_at?: string };
  try {
    event = new Resend(process.env.RESEND_API_KEY?.trim() || 'unused').webhooks.verify({
      payload,
      headers: { id, timestamp, signature },
      webhookSecret: secret,
    }) as typeof event;
  } catch {
    // No detail in the reply. A verification failure is either a bug at the far
    // end or somebody probing, and neither should be told which.
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 401 });
  }
  /**
   * The event's own id is what makes a replay harmless.
   *
   * It is covered by the signature, so it cannot be altered to force the
   * same event through twice, and the delivery records every id it has
   * already applied. Every webhook provider delivers at least once; this is
   * what stops that becoming a double count.
   */
  const messageId = event.data?.email_id;
  if (!event.type || !messageId) return NextResponse.json({ ok: true, outcome: 'ignored' });

  const at = event.created_at ? new Date(event.created_at) : new Date();
  const outcome = await applyEmailEvent({
    id,
    type: event.type,
    messageId,
    at: Number.isNaN(at.getTime()) ? new Date() : at,
  });

  return NextResponse.json({ ok: true, outcome });
});
