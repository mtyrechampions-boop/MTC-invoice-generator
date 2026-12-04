import { TABLE, itemsAreaCapacity } from './template-geometry';
import type { RenderItem } from './types';

/**
 * Deterministic pagination for the items table.
 *
 * Chromium's own page-break handling is not reliable enough for a document that
 * must reproduce a fixed design: it will happily split a row, orphan the totals
 * block, or emit a trailing blank page. So pages are composed here instead, and
 * each page is rendered as its own fixed-size A4 box.
 *
 * Row heights are estimated from how many wrapped lines the Part Number and
 * Description cells need. The estimate is deliberately conservative (it rounds
 * character capacity down), because over-estimating a row costs at worst a little
 * white space, while under-estimating would push content past the footer.
 */

/**
 * Average glyph advance as a fraction of font size, for the bundled geometric
 * sans at 10 pt. Measured across the lowercase alphabet plus digits; rounded up
 * so the derived characters-per-line is a lower bound.
 */
const AVG_CHAR_WIDTH_RATIO = 0.56;

function charsPerLine(columnWidth: number, fontSize: number): number {
  const usable = columnWidth - TABLE.cellPaddingX * 2;
  return Math.max(4, Math.floor(usable / (fontSize * AVG_CHAR_WIDTH_RATIO)));
}

/** Count wrapped lines for `text`, breaking on whitespace where it can. */
export function wrappedLineCount(text: string, capacity: number): number {
  const trimmed = (text ?? '').trim();
  if (trimmed === '') return 1;

  let lines = 0;
  for (const paragraph of trimmed.split(/\r?\n/)) {
    if (paragraph.trim() === '') {
      lines += 1;
      continue;
    }
    let used = 0;
    let linesForParagraph = 1;
    for (const word of paragraph.split(/\s+/)) {
      // A single word longer than the line wraps inside itself.
      const wordLines = Math.ceil(word.length / capacity);
      if (wordLines > 1) {
        if (used > 0) linesForParagraph += 1;
        linesForParagraph += wordLines - 1;
        used = word.length % capacity || capacity;
        continue;
      }
      const needed = used === 0 ? word.length : used + 1 + word.length;
      if (needed > capacity) {
        linesForParagraph += 1;
        used = word.length;
      } else {
        used = needed;
      }
    }
    lines += linesForParagraph;
  }
  return Math.max(1, lines);
}

const partColumn = TABLE.columns[0]!;
const descriptionColumn = TABLE.columns[1]!;

/** Height in points that one item row will occupy. */
export function estimateRowHeight(item: RenderItem): number {
  const partLines = wrappedLineCount(
    item.partNumber,
    charsPerLine(partColumn.width, TABLE.fontSize),
  );
  const descriptionLines = wrappedLineCount(
    item.description,
    charsPerLine(descriptionColumn.width, TABLE.fontSize),
  );
  const lines = Math.max(1, partLines, descriptionLines);
  // Item rows carry no vertical padding of their own -- the items area has a
  // single cellPaddingY at the top and the rows then stack on the line grid, so
  // a row is exactly its wrapped line count. See ItemsTable in InvoiceDocument.
  return lines * TABLE.itemLineHeight;
}

/**
 * Height actually available to item lines inside an items area of `areaHeight`,
 * allowing for the area's top padding.
 */
function rowCapacity(areaHeight: number): number {
  return areaHeight - TABLE.cellPaddingY;
}

export interface InvoicePage {
  pageNumber: number;
  isFirstPage: boolean;
  items: RenderItem[];
  /** The three totals rows are drawn on exactly one page. */
  showTotals: boolean;
  /** Height the open items area should be drawn at on this page. */
  itemsAreaHeight: number;
}

/**
 * Split items across pages.
 *
 * The common case -- an invoice whose items fit beside the totals on page one --
 * produces a single page whose items area is exactly the template's 228.4 pt, so
 * a short invoice is pixel-identical to the blank original.
 */
export function paginateInvoice(items: RenderItem[]): InvoicePage[] {
  const heights = items.map(estimateRowHeight);
  const total = heights.reduce((a, b) => a + b, 0);

  const singlePageCapacity = rowCapacity(itemsAreaCapacity(true, true));
  if (total <= singlePageCapacity) {
    return [
      {
        pageNumber: 1,
        isFirstPage: true,
        items,
        showTotals: true,
        itemsAreaHeight: TABLE.itemsMinHeight,
      },
    ];
  }

  // Multi-page: fill each page's full items area, then place the totals block on
  // the last page if it still fits there, otherwise on a page of its own.
  const pages: InvoicePage[] = [];
  let index = 0;
  let pageNumber = 1;

  while (index < items.length) {
    const isFirstPage = pageNumber === 1;
    const areaHeight = itemsAreaCapacity(isFirstPage, false);
    const capacity = rowCapacity(areaHeight);
    const pageItems: RenderItem[] = [];
    let used = 0;

    while (index < items.length) {
      const h = heights[index]!;
      // Always place at least one row, even if a single row is taller than the page.
      if (pageItems.length > 0 && used + h > capacity) break;
      pageItems.push(items[index]!);
      used += h;
      index += 1;
    }

    pages.push({
      pageNumber,
      isFirstPage,
      items: pageItems,
      showTotals: false,
      itemsAreaHeight: areaHeight,
    });
    pageNumber += 1;
  }

  const last = pages[pages.length - 1]!;
  const lastUsed = last.items.reduce((sum, item) => sum + estimateRowHeight(item), 0);
  const areaWithTotals = itemsAreaCapacity(last.isFirstPage, true);
  const capacityWithTotals = rowCapacity(areaWithTotals);

  if (lastUsed <= capacityWithTotals) {
    last.showTotals = true;
    last.itemsAreaHeight = areaWithTotals;
  } else {
    pages.push({
      pageNumber: pageNumber,
      isFirstPage: false,
      items: [],
      showTotals: true,
      itemsAreaHeight: 0,
    });
  }

  return pages;
}
