/**
 * The e-mail delivery statuses, and nothing else.
 *
 * WHY THESE DO NOT LIVE ON THE MODEL
 * ==================================
 *
 * They did, and it put Mongoose in the browser bundle. A badge is a client
 * component, the badge needs the labels, the labels were exported from
 * src/models/EmailDelivery.ts, and importing one value from that file drags in
 * the whole model -- which then evaluates `models.EmailDelivery` against a
 * `models` that does not exist outside Node. The page compiled, the build
 * passed, the tests passed, and the history table threw
 * "Cannot read properties of undefined (reading 'EmailDelivery')" in the
 * browser.
 *
 * So the vocabulary lives here, with no imports at all, and both sides take it
 * from the same place: the schema enumerates its values from these constants,
 * and the UI labels them from the same list. There is still one definition,
 * and it is one a browser can load.
 */

export const EMAIL_DELIVERY_STATUSES = [
  'pending',
  'sent',
  'delivered',
  'delayed',
  'failed',
  'bounced',
  'complained',
] as const;

export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

/**
 * Automatic delivery on finalisation, a person pressing Send, or an
 * administrator testing the system on themselves.
 *
 * WHY 'admin-test' IS A KIND AND NOT A FLAG
 * =========================================
 *
 * Because every figure that counts customer delivery has to exclude it, and a
 * boolean beside the kind would be a second thing to remember. One field, three
 * values, and a query that forgets to exclude test traffic is a query that is
 * visibly wrong rather than quietly inflated.
 *
 * A test row is not a customer delivery in any sense: it may carry a fictional
 * invoice, it is addressed to whoever asked for it, and it never counts towards
 * what the business sent its customers.
 */
export const EMAIL_DELIVERY_KINDS = ['automatic', 'manual', 'admin-test'] as const;
export type EmailDeliveryKind = (typeof EMAIL_DELIVERY_KINDS)[number];

/** The kinds that represent a real invoice going to a real customer. */
export const CUSTOMER_EMAIL_KINDS: EmailDeliveryKind[] = ['automatic', 'manual'];

/** The label the UI shows for each kind. */
export const EMAIL_KIND_LABELS: Record<EmailDeliveryKind, string> = {
  automatic: 'Automatic',
  manual: 'Manual resend',
  'admin-test': 'Admin test',
};

/** Statuses that mean the message is out of our hands and went somewhere. */
export const EMAIL_SUCCESS_STATUSES: EmailDeliveryStatus[] = ['sent', 'delivered'];
/** Statuses that mean it did not arrive, and somebody should look. */
export const EMAIL_FAILURE_STATUSES: EmailDeliveryStatus[] = ['failed', 'bounced', 'complained'];

/** The label the UI shows for each status. */
export const EMAIL_STATUS_LABELS: Record<EmailDeliveryStatus, string> = {
  pending: 'Pending',
  sent: 'Sent',
  delivered: 'Delivered',
  delayed: 'Delayed',
  failed: 'Failed',
  bounced: 'Bounced',
  complained: 'Marked as spam',
};
