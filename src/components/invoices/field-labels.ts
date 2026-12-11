/**
 * Turning a validation field path into something an employee can act on.
 *
 * The API reports a rejected field by its path in the payload -- `items.0.price`,
 * `customer.email`, `vehicle.registrationNumber` -- because that is what the
 * schema knows. Printed as-is it tells the person at the counter nothing: there
 * is no "items.0" on their screen, there is a first line with a price in it.
 *
 * So the path is translated once, here, and the editor shows the translation.
 * This is the difference between "the invoice would not calculate" and "Line 1
 * price: enter a valid amount" -- which is the difference between a support call
 * and the invoice being issued.
 */

const FIELDS: Record<string, string> = {
  invoiceDate: 'Invoice date',
  amountPaid: 'Amount paid',
  items: 'Invoice lines',
  customerId: 'Linked customer',
  vehicleId: 'Linked vehicle',
  'customer.name': 'Customer name',
  'customer.address': 'Customer address',
  'customer.email': 'Customer e-mail',
  'vehicle.registrationNumber': 'Registration number',
  'vehicle.vehicleModel': 'Vehicle model',
  'vehicle.colour': 'Vehicle colour',
};

/** The per-line fields, named as the column headings name them. */
const LINE_FIELDS: Record<string, string> = {
  partNumber: 'part number',
  description: 'description',
  quantity: 'quantity',
  price: 'price',
  grossOverride: 'gross',
  vatRateBasisPoints: 'VAT rate',
};

/**
 * A human label for a validation field path, or null when the path is not a
 * field the user can see -- `_`, which the API uses for an error about the whole
 * request, and anything unrecognised. A null label means the message is shown on
 * its own rather than with a misleading heading in front of it.
 */
export function fieldLabel(path: string): string | null {
  if (!path || path === '_') return null;
  if (FIELDS[path]) return FIELDS[path];

  // items.<index>.<field> -- the index is zero-based in the payload and
  // one-based on the screen, which is the whole reason this exists.
  const line = /^items\.(\d+)\.(\w+)$/.exec(path);
  if (line) {
    const human = LINE_FIELDS[line[2]];
    const number = Number(line[1]) + 1;
    return human ? `Line ${number} ${human}` : `Line ${number}`;
  }

  return null;
}

/**
 * One sentence naming every field the server rejected, ready to show.
 *
 * Returns '' for an empty map, so the caller can fall back to whatever generic
 * message it already had rather than printing an empty banner.
 */
export function describeFieldErrors(fields: Record<string, string> | undefined | null): string {
  if (!fields) return '';
  return Object.entries(fields)
    .map(([path, message]) => {
      const label = fieldLabel(path);
      return label ? `${label}: ${message}` : message;
    })
    .join(' ');
}
