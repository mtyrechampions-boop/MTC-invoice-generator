/**
 * TEXT MEASUREMENT FOR THE INVOICE TEMPLATE
 * =========================================
 *
 * The template is composed, not flowed: pages are split here rather than by
 * Chromium, and several boxes size themselves to the text they hold. Both need
 * to know how wide a string is BEFORE a browser has laid it out, which means
 * the font's own advance widths have to be available to plain Node.
 *
 * The tables below are advance widths in 1/1000 em, read out of Chromium with
 * `measureText` at 1000 px -- see docs/TEMPLATE-AUDIT.md. They cover every
 * printable ASCII character plus the few non-ASCII ones the template can meet
 * (£, en and em dash, é, non-breaking space).
 *
 * Each width is the LARGER of the two faces this document is actually set in.
 * FONT.body asks for Century Gothic first and falls back to the bundled URW
 * Gothic, so a Windows machine with Office installed renders the preview in
 * Century Gothic while a Linux server renders the PDF in URW Gothic -- and
 * Century Gothic is 5-20% wider, glyph for glyph. Measuring only the bundled
 * face would have under-estimated every row on the machines that have the other
 * one, which is the direction that pushes a table past the footer. Taking the
 * maximum makes the estimate safe under either, at the cost of a little white
 * space on the server.
 *
 * This replaces an "average character width" guess, which was wrong in both
 * directions: it over-estimated ordinary descriptions, which pushed invoices
 * onto a second page and orphaned the totals block there, and it would
 * under-estimate a line of wide capitals, which would have run the table past
 * the footer.
 *
 * Kerning is not modelled. URW Gothic's kern pairs move a line by well under
 * 1% and always inward, so ignoring them keeps the estimate on the safe side.
 *
 * On a Windows machine the preview may use the licensed Century Gothic, which
 * URW Gothic clones; its advances differ by a fraction of a percent. SAFETY is
 * applied to every measurement to absorb that and any kerning difference.
 */

/** Widths are inflated by this much, so a wrap estimate errs towards a taller row. */
const SAFETY = 1.01;

/** Width used for a character not in the table -- wider than any common glyph. */
const FALLBACK_WIDTH = 1000;

type WidthTable = Map<string, number>;

function table(groups: Array<[number, string]>): WidthTable {
  const map = new Map<string, number>();
  for (const [width, chars] of groups) {
    for (const ch of chars) map.set(ch, width);
  }
  return map;
}

/** Regular weight: max(Century Gothic, URW Gothic Book). */
const REGULAR = table([
  [197.8, "'"],
  [276.9, ' ,.'],
  [277.8, ':;ijl'],
  [279.8, ' '],
  [333, '!-Ifr'],
  [338.9, 't'],
  [351.1, '[]'],
  [369.1, '()'],
  [377.9, '`'],
  [389.2, 's'],
  [408.2, '"'],
  [437, '/'],
  [443.8, 'z'],
  [480, '{}'],
  [481.9, 'J'],
  [500, '*_x–'],
  [502, 'k'],
  [536.1, 'y'],
  [554.2, '$0123456789v£'],
  [556.2, 'FS'],
  [590.8, '?'],
  [591.8, 'P'],
  [605, '\\'],
  [606, '+<=>~'],
  [607.9, 'u'],
  [609.9, 'hn'],
  [610.8, 'ELTZ'],
  [647, 'c'],
  [649.9, 'eé'],
  [654.8, 'o'],
  [667, 'BR'],
  [671.9, '^|'],
  [672.9, 'g'],
  [682.1, 'bpq'],
  [683.1, 'a'],
  [685.1, 'd'],
  [720.2, '#'],
  [722.2, 'HKUVXY'],
  [739.7, 'AN'],
  [744.1, 'D'],
  [777.8, '&'],
  [813, 'C'],
  [831.1, 'w'],
  [833, '%'],
  [869.1, 'O'],
  [871.1, 'Q'],
  [872.1, 'G'],
  [918.9, 'M'],
  [920.9, '@'],
  [938, 'm'],
  [960, 'W'],
  [1000, '—'],
]);

/** Bold weight: max(Century Gothic Bold, URW Gothic Demi). Every label uses it. */
const BOLD = table([
  [277.8, "'il"],
  [279.8, ' ,. '],
  [333, '!:;[]fjt'],
  [379.9, '()'],
  [389.2, 'I'],
  [394, '{}'],
  [419.9, '-`'],
  [439.9, 's'],
  [443.8, 'r'],
  [460, '/z'],
  [500, '*J_–'],
  [555.2, '"'],
  [556.2, 'S'],
  [560.1, '$0123456789?vx£'],
  [580.1, 'ky'],
  [600.1, '#+<=>^hnu|~'],
  [610.8, 'FP'],
  [640.1, '\\ceoé'],
  [660.2, 'abdgpq'],
  [667, 'BELTZ'],
  [722.2, 'DRUVXY'],
  [739.7, 'AN'],
  [777.8, 'HK'],
  [779.8, 'C'],
  [799.8, 'w'],
  [833, '&'],
  [839.8, 'GOQ'],
  [930.2, '@'],
  [939.9, 'm'],
  [943.8, 'M'],
  [1000, '%W—'],
]);

// An ordinary space and a non-breaking space are set to the widest reading of
// either, so a line is never measured short because of the one it happens to use.
for (const t of [REGULAR, BOLD]) {
  const widest = Math.max(t.get(' ') ?? 0, t.get(' ') ?? 0);
  t.set(' ', widest);
  t.set(' ', widest);
}

/** Width of `text` in points at `fontSize`, in the given weight. */
export function measureText(text: string, fontSize: number, bold = false): number {
  const widths = bold ? BOLD : REGULAR;
  let em = 0;
  for (const ch of text) em += widths.get(ch) ?? FALLBACK_WIDTH;
  return (em / 1000) * fontSize * SAFETY;
}

/** One piece of a line that may be set in a different weight from its neighbours. */
export interface TextRun {
  text: string;
  bold?: boolean;
}

export function measureRuns(runs: TextRun[], fontSize: number): number {
  return runs.reduce((sum, run) => sum + measureText(run.text, fontSize, run.bold), 0);
}

/**
 * How many lines `runs` take when wrapped to `maxWidth`.
 *
 * Greedy, breaking on whitespace and inside a word that is longer than the line
 * on its own -- which is how `overflow-wrap: break-word` behaves. Explicit
 * newlines in the text start a new line, matching `white-space: pre-wrap` on the
 * address block.
 */
export function wrappedLines(runs: TextRun[], fontSize: number, maxWidth: number): number {
  if (maxWidth <= 0) return 1;

  // Flatten to (word, bold) pairs, keeping hard line breaks as their own token.
  const tokens: Array<{ text: string; bold: boolean; isBreak: boolean }> = [];
  for (const run of runs) {
    const parts = run.text.split(/(\r?\n)/);
    for (const part of parts) {
      if (part === '') continue;
      if (/^\r?\n$/.test(part)) {
        tokens.push({ text: '', bold: !!run.bold, isBreak: true });
        continue;
      }
      for (const word of part.split(/[ \t]+/)) {
        if (word === '') continue;
        tokens.push({ text: word, bold: !!run.bold, isBreak: false });
      }
    }
  }
  if (tokens.length === 0) return 1;

  let lines = 1;
  let used = 0;
  for (const token of tokens) {
    if (token.isBreak) {
      lines += 1;
      used = 0;
      continue;
    }
    const wordWidth = measureText(token.text, fontSize, token.bold);
    const spaceWidth = used === 0 ? 0 : measureText(' ', fontSize, token.bold);

    if (wordWidth > maxWidth) {
      // Longer than a whole line: it breaks inside itself, character by character.
      if (used > 0) {
        lines += 1;
        used = 0;
      }
      for (const ch of token.text) {
        const chWidth = measureText(ch, fontSize, token.bold);
        if (used > 0 && used + chWidth > maxWidth) {
          lines += 1;
          used = 0;
        }
        used += chWidth;
      }
      continue;
    }

    if (used + spaceWidth + wordWidth > maxWidth) {
      lines += 1;
      used = wordWidth;
    } else {
      used += spaceWidth + wordWidth;
    }
  }
  return Math.max(1, lines);
}

/** Convenience for plain, single-weight text. */
export function wrappedLineCount(text: string, fontSize: number, maxWidth: number, bold = false): number {
  return wrappedLines([{ text: text ?? '', bold }], fontSize, maxWidth);
}

/**
 * The largest size at or below `preferred` (stepping down to `minimum`) at which
 * `runs` fit on `maxLines` lines of `maxWidth`. Used by the vehicle and customer
 * boxes, where an unusually long value must shrink rather than spill over a rule.
 */
export function fitFontSize(
  runs: TextRun[],
  maxWidth: number,
  maxLines: number,
  preferred: number,
  minimum: number,
  step = 0.5,
): number {
  let size = preferred;
  while (size > minimum) {
    if (wrappedLines(runs, size, maxWidth) <= maxLines) return size;
    size = Math.round((size - step) * 100) / 100;
  }
  return minimum;
}
