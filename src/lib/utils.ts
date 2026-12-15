import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** DD/MM/YYYY — the format used on the original Word invoice. */
export function formatInvoiceDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** YYYY-MM-DD for <input type="date">, read in UTC to avoid timezone drift. */
export function toDateInputValue(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/** Parse a YYYY-MM-DD input as midnight UTC, so the printed date never shifts. */
export function fromDateInputValue(value: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return new Date(NaN);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

export function todayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

export function formatDateTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(d);
}

/**
 * The name the stored file is held under: MTC-Invoice-1021.pdf.
 *
 * Keyed on the SEQUENCE, not on the issued identifier, and deliberately so.
 * This is a storage key -- it names bytes already in GridFS, next to the
 * Cloudinary public id built from the same number -- and renaming what is
 * already stored is not something a formatting change gets to do. What the
 * customer sees when they save the file is pdfDownloadFilename().
 */
export function pdfFilename(invoiceNumber: number): string {
  return `MTC-Invoice-${invoiceNumber}.pdf`;
}

/**
 * The name a download or an e-mail attachment arrives under:
 * MTC-Invoice-15-12-26-1035.pdf, or MTC-Invoice-1024.pdf for an invoice
 * issued before the format existed.
 *
 * Takes the label, strips the '#' a legacy label carries (a hash in a filename
 * is a fragment delimiter in a URL and an awkward character in a shell), and
 * keeps nothing else that could travel: anything outside digits, letters and
 * dashes is dropped, so no value reaching here can put a path separator or a
 * quote into a Content-Disposition header.
 */
export function pdfDownloadFilename(label: string | null): string {
  const safe = (label ?? '').replace(/[^0-9A-Za-z-]/g, '');
  return safe ? `MTC-Invoice-${safe}.pdf` : 'MTC-Invoice.pdf';
}

/**
 * A file size a person can read at a glance.
 *
 * Binary units (1 KB here means 1024 bytes), because that is what the operating
 * system will say when they look at the downloaded file, and a figure that
 * disagrees with the file manager invites a bug report.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
