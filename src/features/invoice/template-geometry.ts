/**
 * GEOMETRY OF THE ORIGINAL MTC WORD INVOICE
 * =========================================
 *
 * Every number here was measured from the supplied `INVOICE MTC 1 (1) 5.docx`
 * after rendering it through Microsoft Word to PDF and rasterising at 300 dpi.
 * See docs/TEMPLATE-AUDIT.md for the measurement method and the raw figures.
 *
 * All values are PostScript points (1 pt = 1/72 in). A4 is 595 x 842.5 pt.
 *
 * Values named `...InkTop` are the measured top of the *ink* -- the top of a
 * capital letter -- not a CSS box top. InvoiceDocument converts between the two.
 *
 * Do not "tidy" these numbers. They are deliberately not round because the
 * original is not round, and the output is diffed against Word's own rendering
 * by `npm run verify:template`.
 */

export const PAGE = {
  width: 595,
  height: 842.5,
  marginLeft: 51,
  marginRight: 51,
  marginTop: 24,
  marginBottom: 14,
  contentWidth: 493,
} as const;

export const COLOURS = {
  /** Every piece of text in the original is this grey (w:color 404040). */
  ink: '#404040',
  rule: '#000000',
  page: '#ffffff',
} as const;

export const FONT = {
  /**
   * Century Gothic is the document font. It ships with Windows/Office but is NOT
   * licensed for redistribution, so URW Gothic -- the freely licensed ITC Avant
   * Garde clone that Century Gothic itself derives from -- is bundled as the
   * fallback and is what a Linux server will use. See docs/OPEN-QUESTIONS.md.
   */
  body: "'Century Gothic', 'URW Gothic', 'Questrial', 'Didact Gothic', 'Trebuchet MS', sans-serif",
  /** The large INVOICE heading is explicitly the Calibri theme font in the XML. */
  heading: "'Calibri', 'Carlito', 'Candara', 'Trebuchet MS', sans-serif",
} as const;

/**
 * Distance from the top of a `line-height: 1` box to the top of a capital
 * letter, as a fraction of font-size. Measured in Chromium:
 *   Century Gothic 0.1669, URW Gothic 0.1613, Calibri 0.2063.
 * The body value is Century Gothic's; the 0.006 em difference against URW Gothic
 * is under a tenth of a point at 10 pt.
 */
export const CAP_TOP_RATIO = 0.1669;
export const CAP_TOP_RATIO_HEADING = 0.2063;

export const LOGO = {
  left: 51.4,
  top: 50.2,
  size: 51.91,
} as const;

export const HEADING = {
  left: 51.0,
  inkTop: 117.5,
  fontSize: 36.5,
  /** w:w="115" -- Word stretches the glyphs to 115% width. */
  horizontalScale: 1.15,
  /** w:spacing="-2" = -0.1 pt. */
  letterSpacing: -0.1,
} as const;

/**
 * The nine company/invoice lines down the left-hand side. All are 10 pt
 * (the text box uses the BodyText style: bold, 20 half-points); the two groups
 * differ only in paragraph spacing, which is why the pitch changes.
 */
export const COMPANY_BLOCK = {
  left: 52.9,
  firstLineInkTop: 167.8,
  primaryFontSize: 10,
  primaryPitch: 21.1,
  primaryCount: 6,
  secondaryFontSize: 10,
  secondaryPitch: 18.4,
  secondaryFirstLineInkTop: 292.0,
} as const;

export const RIGHT_COLUMN = {
  /** Both ruled boxes share these horizontal bounds. */
  left: 366.6,
  width: 178.5,
  captionLeft: 373.9,
  labelFontSize: 10,
  addressFontSize: 10,

  invoiceCaptionInkTop: 109.6,
  vehicleBoxTop: 122.6,
  vehicleBoxHeight: 75.6,
  /** Ink top of "REGISTRATION NO.:", relative to the box top. */
  vehicleFirstLineInkTop: 6.95,
  /** Measured pitch between the three vehicle lines. */
  linePitch: 24.6,

  deliverToCaptionInkTop: 237.4,
  /** The original sets this caption with wide spacing: "DELIVER  TO". */
  deliverToLetterSpacing: 0.35,
  deliverBoxTop: 251.4,
  deliverBoxHeight: 86.6,
  /** Ink tops relative to the box top; Word has a blank paragraph between them. */
  deliverNameInkTop: 6.9,
  deliverAddressInkTop: 33.6,

  /** Word text-box inset. */
  boxPaddingX: 6.8,
} as const;

/** Items table. Column widths are the Word grid (twips/20) and sum to 491.65. */
export const TABLE = {
  left: 51.1,
  right: 542.7,
  width: 491.6,
  top: 358.2,
  /** Bottom of the totals block on a single-page invoice. */
  bottom: 700.7,

  headerHeight: 43.4,
  /** Height of the open items area in the blank template. */
  itemsMinHeight: 228.4,
  totalsRowHeight: 23.5,
  totalsRowCount: 3,

  /** Word: tblBorders sz="6" = 6/8 pt. */
  borderWidth: 0.75,
  /** Word: tblCellMar 86 twips = 4.3 pt on every side. */
  cellPaddingX: 4.3,
  cellPaddingY: 4.3,
  /**
   * The table uses the TableParagraph style, which inherits Normal and so is
   * 11 pt -- NOT the 10 pt of BodyText used elsewhere. Confirmed by measurement:
   * "TOTAL AMOUNT" is 81.6 pt wide in the original and 81.6 pt at 11 pt bold.
   */
  fontSize: 11,
  /** Measured from the two lines of the wrapped "Part Number" heading. */
  itemLineHeight: 13.4,
  /** Word centres header text in the row, but a shade lower than CSS does. */
  headerTextOffset: 1.4,

  columns: [
    { key: 'partNumber', label: 'Part Number', width: 74.45, align: 'left' },
    { key: 'description', label: 'Description', width: 115.9, align: 'left' },
    { key: 'quantity', label: 'Quantity', width: 70.15, align: 'right' },
    { key: 'price', label: 'PRICE', width: 78.85, align: 'right' },
    { key: 'value', label: 'VALUE', width: 67.25, align: 'right' },
    { key: 'gross', label: 'Gross', width: 85.05, align: 'right' },
  ],

  /** The totals label cell spans columns 1-4, the amount cell spans 5-6. */
  totalsLabelSpan: 4,
  totalsAmountSpan: 2,
  totalsRows: ['TOTAL AMOUNT', 'AMOUNT PAID', 'BALANCE DUE'] as const,
} as const;

export const WATERMARK = {
  left: 110.12,
  top: 251.89,
  width: 374.75,
  height: 374.47,
} as const;

export const FOOTER = {
  safetyNoticeInkTop: 715.6,
  safetyNoticeFontSize: 10,
  /** w:w="110" -- 110% horizontal glyph scale on this line. */
  safetyNoticeHorizontalScale: 1.1,
  /** Per-space w:spacing of 36-50 twentieths of a point. */
  safetyNoticeWordSpacing: 1.72,

  promoInkTop: 742.9,
  promoFontSize: 10,
  promoWordSpacing: 1.62,
  /** Width the promo line wraps within, chosen to break where the original breaks. */
  promoWidth: 487,
  promoLineHeight: 12.2,

  addressInkTop: 782.8,
  addressFontSize: 9,
} as const;

/** Vertical layout for pages 2+, which carry no letterhead block. */
export const CONTINUATION = {
  tableTop: 122.6,
} as const;

/** Usable table height on a page: from the table top down to the footer. */
export function tableCapacity(isFirstPage: boolean): number {
  const top = isFirstPage ? TABLE.top : CONTINUATION.tableTop;
  return TABLE.bottom - top;
}

export const TOTALS_BLOCK_HEIGHT = TABLE.totalsRowHeight * TABLE.totalsRowCount;

/** Height available for item lines on a page, before reserving space for totals. */
export function itemsAreaCapacity(isFirstPage: boolean, includesTotals: boolean): number {
  return (
    tableCapacity(isFirstPage) - TABLE.headerHeight - (includesTotals ? TOTALS_BLOCK_HEIGHT : 0)
  );
}
