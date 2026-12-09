import { TABLE, itemsAreaCapacity } from './template-geometry';
import { wrappedLineCount } from './text-metrics';
import type { RenderItem } from './types';

/**
 * Deterministic pagination for the items table.
 *
 * Chromium's own page-break handling is not reliable enough for a document that
 * must reproduce a fixed design: it will happily split a row, orphan the totals
 * block, or emit a trailing blank page. So pages are composed here instead, and
 * each page is rendered as its own fixed-size A4 box.
 *
 * Row heights come from the real advance widths of the bundled font (see
 * text-metrics.ts), measured over the actual text of the Part Number and
 * Description cells. They used to come from an "average character width"
 * constant, which was wrong often enough to matter: a seven-line invoice that
 * fitted comfortably on one page was estimated as too tall, so it was split and
 * the totals block was pushed onto a second page on its own.
 *
 * The measurement still errs upward -- text-metrics inflates every width by 2%
 * and ignores kerning, which only ever pulls text in -- because over-estimating
 * a row costs a little white space, while under-estimating would push the table
 * past the footer.
 */

const indexColumn = TABLE.columns[0]!;
const partColumn = TABLE.columns[1]!;
const descriptionColumn = TABLE.columns[2]!;

/** The width text actually wraps within, inside a column's two cell margins. */
function textWidth(columnWidth: number): number {
  return columnWidth - TABLE.cellPaddingX * 2;
}

/**
 * Height in points that one item row will occupy, including its own padding and
 * the hairline beneath it.
 *
 * The hairline is counted on every row although the last one does not draw it,
 * which leaves the estimate 0.5 pt conservative per page -- the safe direction.
 */
export function estimateRowHeight(item: RenderItem, itemNumber = 1): number {
  const indexLines = wrappedLineCount(
    String(itemNumber),
    TABLE.fontSize,
    textWidth(indexColumn.width),
  );
  const partLines = wrappedLineCount(
    item.partNumber,
    TABLE.fontSize,
    textWidth(partColumn.width),
  );
  const descriptionLines = wrappedLineCount(
    item.description,
    TABLE.fontSize,
    textWidth(descriptionColumn.width),
  );
  const lines = Math.max(1, indexLines, partLines, descriptionLines);
  return (
    lines * TABLE.itemLineHeight + TABLE.rowPaddingY * 2 + TABLE.rowRuleWidth
  );
}

/**
 * Height actually available to item rows inside an items area of `areaHeight`,
 * allowing for the area's top padding.
 */
function rowCapacity(areaHeight: number): number {
  return areaHeight - TABLE.itemsAreaPaddingTop;
}

export interface InvoicePage {
  pageNumber: number;
  isFirstPage: boolean;
  items: RenderItem[];
  /**
   * The invoice-wide number of this page's first item, counting from 1.
   *
   * Numbering is a property of the invoice, not of the page: item 12 is item 12
   * whether it is printed on page one or page two.
   */
  firstItemNumber: number;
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
 * a short invoice keeps the shape of the blank original.
 */
export function paginateInvoice(items: RenderItem[]): InvoicePage[] {
  const heights = items.map((item, i) => estimateRowHeight(item, i + 1));
  const total = heights.reduce((a, b) => a + b, 0);

  const singlePageCapacity = rowCapacity(itemsAreaCapacity(true, true));
  if (total <= singlePageCapacity) {
    return [
      {
        pageNumber: 1,
        isFirstPage: true,
        items,
        firstItemNumber: 1,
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
    const firstItemNumber = index + 1;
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
      firstItemNumber,
      showTotals: false,
      itemsAreaHeight: areaHeight,
    });
    pageNumber += 1;
  }

  const last = pages[pages.length - 1]!;
  const lastUsed = last.items.reduce(
    (sum, item, i) => sum + estimateRowHeight(item, last.firstItemNumber + i),
    0,
  );
  const areaWithTotals = itemsAreaCapacity(last.isFirstPage, true);
  const capacityWithTotals = rowCapacity(areaWithTotals);

  if (lastUsed <= capacityWithTotals) {
    last.showTotals = true;
    last.itemsAreaHeight = areaWithTotals;
    return pages;
  }

  /**
   * The totals do not fit under the last page's items, so they start a page --
   * and the last item goes with them.
   *
   * A final page carrying nothing but TOTAL AMOUNT, BALANCE PAID and BALANCE
   * DUE under an empty column header reads as a different document that has
   * lost its invoice, and that is what this produced before: a seven-line job
   * filled page one exactly, and page two was three totals rows on their own.
   * Carrying the last item across keeps the totals attached to the table they
   * total. Exactly one item moves -- enough to make the page a continuation of
   * the invoice, few enough that page one is not left looking half empty.
   */
  const continuation: InvoicePage = {
    pageNumber: pageNumber,
    isFirstPage: false,
    items: [],
    firstItemNumber: items.length + 1,
    showTotals: true,
    itemsAreaHeight: itemsAreaCapacity(false, true),
  };

  if (last.items.length > 1) {
    const carried = last.items.pop()!;
    const carriedHeight = estimateRowHeight(
      carried,
      last.firstItemNumber + last.items.length,
    );
    // Only if it genuinely fits beside the totals; a single row taller than the
    // continuation page would be worse off there than where it is.
    if (carriedHeight <= rowCapacity(continuation.itemsAreaHeight)) {
      continuation.items = [carried];
      continuation.firstItemNumber = last.firstItemNumber + last.items.length;
    } else {
      last.items.push(carried);
    }
  }

  pages.push(continuation);
  return pages;
}
