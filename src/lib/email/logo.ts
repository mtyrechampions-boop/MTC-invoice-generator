import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The Mobile Tyre Champions roundel, carried inside the message.
 *
 * WHY THE LOGO TRAVELS WITH THE E-MAIL INSTEAD OF BEING LINKED
 * ===========================================================
 *
 * A linked logo needs a public https origin, and this application does not
 * reliably have one: APP_URL is http://localhost:3000 in development, and an
 * e-mail client cannot reach that. The template used to fall back to the
 * company name set in type, so in practice the logo never appeared at all.
 *
 * An attachment with a Content-ID is referenced from the HTML as
 * `cid:mtc-logo` and needs no server, no origin and no public hosting. It
 * works offline, it works behind Gmail's image proxy, it cannot break when a
 * deployment moves, and it leaks nothing: a remote image discloses to the
 * sender that the message was opened and from roughly where, which an invoice
 * has no business doing.
 *
 * The cost is about 10 KB on each message and the chance that Outlook lists it
 * alongside the PDF. That is a fair trade for a logo that is actually there.
 *
 * THIS IS THE PROJECT'S OWN LOGO
 *
 * public/assets/mtc-logo-128.png is the original roundel at 128px, the same
 * file the sidebar and the browser tab use. Nothing here draws, recreates or
 * substitutes a logo.
 */

/** The Content-ID the template references as `cid:mtc-logo`. */
export const LOGO_CID = 'mtc-logo';

/** 128px: twice the 56px the e-mail displays, so it stays sharp on a retina screen. */
const LOGO_FILE = 'mtc-logo-128.png';

export interface BrandLogoAttachment {
  filename: string;
  content: Buffer;
  contentId: string;
}

/**
 * Read once, keep for the life of the process.
 *
 * A promise rather than a buffer, so two sends starting at the same moment
 * share one read instead of racing. A failure is not cached: it resolves to
 * null and the next send tries again.
 */
let cached: Promise<BrandLogoAttachment | null> | null = null;

async function read(): Promise<BrandLogoAttachment | null> {
  try {
    const content = await readFile(join(process.cwd(), 'public', 'assets', LOGO_FILE));
    if (content.byteLength === 0) return null;
    return { filename: LOGO_FILE, content, contentId: LOGO_CID };
  } catch {
    // A missing logo must never stop an invoice going out. The template is
    // written to fall back to the company name in type.
    return null;
  }
}

/**
 * The logo attachment, or null when the file cannot be read.
 *
 * Callers pass the result straight to the transport and set `logoCid` on the
 * template model only when it is non-null, so the two can never disagree about
 * whether there is an image to point at.
 */
export function brandLogoAttachment(): Promise<BrandLogoAttachment | null> {
  if (!cached) {
    cached = read().then((result) => {
      if (!result) cached = null;
      return result;
    });
  }
  return cached;
}

/**
 * The same logo as a data: URI, for the browser preview.
 *
 * No browser resolves a `cid:` URL, so the preview cannot point at the inline
 * attachment the way a mail client does. A data URI of the identical file
 * keeps the preview honest: same bytes, same dimensions, same markup around
 * it, only the way the image is reached differs -- which is exactly the
 * difference that exists between a sent message and a preview anyway.
 *
 * Null when the file cannot be read, and the preview then shows the same
 * typeset fallback a logo-less message would.
 */
export async function brandLogoDataUri(): Promise<string | null> {
  const logo = await brandLogoAttachment();
  if (!logo) return null;
  return `data:image/png;base64,${logo.content.toString('base64')}`;
}
