/**
 * GEOMETRY OF THE MTC WORD INVOICE
 * ================================
 *
 * Every number here was measured from the supplied Word template -- as of
 * 4 December 2026, `INVOICE MTC 3rd Dec 2.0.docx`, kept in docs/source/ -- after
 * rendering it through Microsoft Word to PDF and rasterising at 300 dpi.
 * See docs/TEMPLATE-AUDIT.md for the measurement method and the raw figures.
 *
 * Two sources of truth are used, and they are not interchangeable:
 *
 *   - Values taken from the document XML are EXACT. Column widths, cell
 *     margins, border weights, shading colours, page size and margins, and the
 *     position and size of every floating text box are all declared in the file
 *     (twips/20 = points, EMU/12700 = points), so they are transcribed rather
 *     than measured.
 *   - Values that depend on how Word lays text out -- ink tops, the position of
 *     a table in the body flow, line pitch -- are measured from the rasterised
 *     render, because nothing in the file states them.
 *
 * Each block below says which of the two it came from.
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
  /**
   * The items-table header fill, exact from the XML (`w:shd w:fill="17365D"`),
   * with white text over it. New in the 3 December template; the previous one
   * had an unfilled header.
   */
  tableHeaderFill: '#17365D',
  tableHeaderInk: '#ffffff',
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
  /**
   * Seven lines in the first group now, not six: the 3 December template adds
   * `VAT NO.: 534278677` after `ACCOUNT NO.`. That is the change that makes
   * this a VAT invoice -- see DEFAULT_CALCULATION_CONFIG.
   */
  primaryCount: 7,
  secondaryFontSize: 10,
  secondaryPitch: 18.4,
  /**
   * The gap from the LAST line of the first group to the first line of the
   * second, rather than an absolute ink top.
   *
   * It has to be a gap, because the first group is not a fixed length: VAT NO.
   * is printed only by a business that has a VAT number. Holding the second
   * group's position as the absolute 292.0 meant PHONE NO. was drawn on top of
   * VAT NO. the moment the seventh line appeared -- two lines of text in the
   * same place on an invoice that had already been issued to a customer.
   *
   * 18.7 is that gap as measured on the six-line letterhead (292.0 - 273.3),
   * so a letterhead without a VAT number still lands on exactly 292.0.
   */
  secondaryGap: 18.7,
  /**
   * EXACT from the XML, for the whole floating box: `wp:positionV` 132.28 pt
   * from the page, `wp:extent` 232.75 x 155.85 pt, `wp:positionH` -4.95 pt from
   * the left margin (so 46.05 pt absolute).
   */
  boxTop: 132.28,
  boxLeft: 46.05,
  boxWidth: 232.75,
  boxHeight: 155.85,
} as const;

export const RIGHT_COLUMN = {
  /** Both ruled boxes share these horizontal bounds. */
  left: 366.6,
  width: 178.5,
  captionLeft: 373.9,
  labelFontSize: 10,
  addressFontSize: 10,

  /**
   * The "INVOICE" caption above the vehicle box. Its floating box is EXACT from
   * the XML at 102.14 pt from the page top; the ink sits lower by the box's own
   * inset, measured from the render.
   */
  invoiceCaptionBoxTop: 102.14,
  invoiceCaptionInkTop: 109.6,

  /**
   * The vehicle box. EXACT from the XML: top 122.95 pt from the page, height
   * 63.75 pt. It is 11.85 pt shorter than the previous template's 75.6, because
   * it now holds two lines rather than three -- the 3 December template drops
   * the `COLOUR` line.
   *
   * The colour is still stored on the invoice and still editable: it is part of
   * the record of the job, and dropping stored customer data because a layout
   * changed would lose information that cannot be recovered. It is simply no
   * longer printed. An invoice issued under the previous template still prints
   * it, from that invoice's own three-line box.
   */
  vehicleBoxTop: 122.95,
  vehicleBoxHeight: 63.75,
  legacyVehicleBoxTop: 122.6,
  legacyVehicleBoxHeight: 75.6,
  /** Ink top of "REGISTRATION NO.:", relative to the box top. */
  vehicleFirstLineInkTop: 6.95,
  /** Measured pitch between the vehicle lines. */
  linePitch: 24.6,

  /**
   * "DELIVER TO" and the customer box, both EXACT from the XML. Both moved up
   * markedly in the 3 December template: the caption box from 237.4 (ink) to
   * 205.12 (box top), and the customer box from 251.4 to 226.05, now 67.5 pt
   * tall rather than 86.6.
   */
  deliverToCaptionBoxTop: 205.12,
  deliverToCaptionInkTop: 212.6,
  /** The original sets this caption with wide spacing: "DELIVER  TO". */
  deliverToLetterSpacing: 0.35,
  deliverBoxTop: 226.05,
  deliverBoxHeight: 67.5,
  legacyDeliverToCaptionInkTop: 237.4,
  legacyDeliverBoxTop: 251.4,
  legacyDeliverBoxHeight: 86.6,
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

  /**
   * The seven columns, EXACT from the document's `w:tblGrid` (twips/20):
   * 1369, 1865, 1191, 1345, 1142, 1448, 1445 twips. They sum to 490.25 pt.
   *
   * The labels are the template's own capitalisation, including "Vat Rate" --
   * not "VAT Rate". It is the business's document and reproducing it is the
   * job; silently correcting their house style is not.
   */
  columns: [
    { key: 'partNumber', label: 'Part Number', width: 68.45, align: 'left' },
    { key: 'description', label: 'Description', width: 93.25, align: 'left' },
    { key: 'quantity', label: 'Quantity', width: 59.55, align: 'right' },
    { key: 'price', label: 'Price', width: 67.25, align: 'right' },
    { key: 'vatRate', label: 'Vat Rate', width: 57.1, align: 'right' },
    { key: 'value', label: 'Value', width: 72.4, align: 'right' },
    { key: 'gross', label: 'Gross', width: 72.25, align: 'right' },
  ],

  /**
   * The six columns of the previous template, kept so that an invoice issued
   * before 4 December 2026 still renders exactly as it was issued.
   *
   * An invoice is a document that has been sent to a customer and may be
   * produced in a dispute years later. Re-rendering #1022 through a seven-column
   * grid would produce a document that never existed, with a VAT column on an
   * invoice that charged no VAT. InvoiceDocument picks the grid from the
   * invoice's own `showsVat`, so each invoice keeps the shape it was issued in.
   */
  legacyColumns: [
    { key: 'partNumber', label: 'Part Number', width: 74.45, align: 'left' },
    { key: 'description', label: 'Description', width: 115.9, align: 'left' },
    { key: 'quantity', label: 'Quantity', width: 70.15, align: 'right' },
    { key: 'price', label: 'PRICE', width: 78.85, align: 'right' },
    { key: 'value', label: 'VALUE', width: 67.25, align: 'right' },
    { key: 'gross', label: 'Gross', width: 85.05, align: 'right' },
  ],

  /**
   * The totals rows. EXACT from the XML: `w:gridSpan` 4 then 3, which is why
   * the label cell covers the first four columns and the amount cell the last
   * three. The previous six-column template spanned 4 then 2.
   *
   * "BALANCE PAID" is the new template's wording; the previous one said
   * "AMOUNT PAID". Reproduced as supplied.
   */
  totalsLabelSpan: 4,
  totalsAmountSpan: 3,
  totalsRows: ['TOTAL AMOUNT', 'BALANCE PAID', 'BALANCE DUE'] as const,
  legacyTotalsLabelSpan: 4,
  legacyTotalsAmountSpan: 2,
  legacyTotalsRows: ['TOTAL AMOUNT', 'AMOUNT PAID', 'BALANCE DUE'] as const,
} as const;

export const WATERMARK = {
  left: 110.12,
  top: 251.89,
  width: 374.75,
  height: 374.47,
} as const;

export const FOOTER = {
  /**
   * The three footer lines and the rule above the address, all EXACT from the
   * XML. The 3 December template moves the whole block down and adds a
   * horizontal rule (a `Straight Connector` shape) above the address line,
   * which the previous template did not have.
   *
   *   safety notice box  728.37 pt   (was ~715.6 ink)
   *   promotional box    740.93 pt
   *   rule               766.88 pt, 492.75 pt wide   <- new
   *   address box        767.72 pt
   */
  safetyNoticeBoxTop: 728.37,
  promoBoxTop: 740.93,
  addressBoxTop: 767.72,
  ruleTop: 766.88,
  ruleWidth: 492.75,
  ruleLeft: 51.07,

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
