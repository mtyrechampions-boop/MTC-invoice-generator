import * as React from 'react';
import {
  CAP_TOP_RATIO,
  CAP_TOP_RATIO_HEADING,
  COLOURS,
  COMPANY_BLOCK,
  CONTINUATION,
  FONT,
  FOOTER,
  HEADING,
  LOGO,
  PAGE,
  RIGHT_COLUMN,
  TABLE,
  WATERMARK,
} from './template-geometry';
import { paginateInvoice, type InvoicePage } from './pagination';
import { fitFontSize, wrappedLines, type TextRun } from './text-metrics';
import type { InvoiceRenderModel } from './types';
import { formatAmount, formatGBP } from '@/lib/money';
import { formatInvoiceDate } from '@/lib/utils';
import { appPath } from '@/lib/base-path';

/**
 * THE invoice template.
 *
 * This single component is used for the on-screen preview AND for server-side
 * PDF generation, so the two cannot drift apart. Every measurement comes from
 * `template-geometry.ts`, which was derived from the original Word document by
 * pixel analysis of Word's own rendering.
 *
 * POSITIONING MODEL
 * -----------------
 * Geometry is expressed as the position of the *ink* -- the top of a capital
 * letter -- because that is what can be measured on the original. CSS positions
 * the box, not the ink, so every text block sets its own `font-size` with
 * `line-height: 1` and is offset upward by `fontSize * CAP_TOP_RATIO`. Letting a
 * block inherit a line-height is what silently pushes text a few points down the
 * page, so no text block here does.
 */

const pt = (v: number) => `${v}pt`;

/**
 * CSS `top` that puts the cap-height of `fontSize` text at `inkTop`.
 *
 * `lineHeight` is the block's line box in points. Anything above the font size
 * is half-leading, split evenly above and below the text, so a wrapping block
 * set on a 12.5 pt grid at 10 pt type sits 1.25 pt lower than a `line-height: 1`
 * block would. Subtracting it here is what lets a block wrap and still start its
 * first line exactly where the measurement says the ink goes.
 */
function boxTop(
  inkTop: number,
  fontSize: number,
  ratio = CAP_TOP_RATIO,
  lineHeight = fontSize,
): number {
  return inkTop - (lineHeight - fontSize) / 2 - fontSize * ratio;
}

const TABLE_BORDER = TABLE.borderWidth;
const BOX_BORDER = 0.5;

interface TableLayout {
  columns: readonly { key: string; label: string; width: number; align: string }[];
  offsets: number[];
  totalsSplitOffset: number;
  totalsRows: readonly string[];
  /** The navy header fill, or null for the pre-VAT template's plain header. */
  headerFill: string | null;
  headerInk: string;
}

/**
 * The table layout for one invoice.
 *
 * Chosen from the invoice's own `showsVat`, which comes from the calculation
 * rule RECORDED on it -- not from today's settings. That is what keeps an
 * invoice re-rendering as the document that was actually issued: #1022 was
 * issued under the no-VAT rule, so it renders through the legacy six-column grid
 * with a plain header and an "AMOUNT PAID" row, for ever. Anything issued under
 * the VAT rule renders through the six-column VAT grid (Part Number,
 * Description, Quantity, Price, Vat Rate, Gross), with the navy header and
 * "BALANCE PAID".
 */
function tableLayout(showsVat: boolean): TableLayout {
  const columns = showsVat ? TABLE.columns : TABLE.legacyColumns;
  const offsets: number[] = [];
  let acc = 0;
  for (const col of columns) {
    acc += col.width;
    offsets.push(acc);
  }
  const labelSpan = showsVat ? TABLE.totalsLabelSpan : TABLE.legacyTotalsLabelSpan;
  return {
    columns,
    offsets,
    totalsSplitOffset: offsets[labelSpan - 1]!,
    totalsRows: showsVat ? TABLE.totalsRows : TABLE.legacyTotalsRows,
    headerFill: showsVat ? COLOURS.tableHeaderFill : null,
    headerInk: showsVat ? COLOURS.tableHeaderInk : COLOURS.ink,
  };
}

/**
 * An absolutely-positioned run of text, placed by where its ink should start.
 * Always sets font-size and line-height so nothing is inherited.
 */
function TextBlock({
  left,
  inkTop,
  fontSize,
  width,
  right,
  bold,
  align,
  nowrap,
  ratio,
  lineHeightPt,
  className,
  style,
  children,
}: {
  left: number;
  inkTop: number;
  fontSize: number;
  width?: number;
  right?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  nowrap?: boolean;
  ratio?: number;
  /** Line box in points, for a block that may wrap onto more than one line. */
  lineHeightPt?: number;
  /**
   * A structural hook for `npm run verify:layout`, which renders the template
   * and checks that nothing is clipped or overprinted. It carries no styling.
   */
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <div
      className={className}
      style={{
        position: 'absolute',
        left: pt(left),
        top: pt(boxTop(inkTop, fontSize, ratio, lineHeightPt)),
        ...(width !== undefined ? { width: pt(width) } : {}),
        ...(right !== undefined ? { right: pt(right) } : {}),
        fontSize: pt(fontSize),
        lineHeight: lineHeightPt === undefined ? 1 : pt(lineHeightPt),
        fontWeight: bold ? 700 : 400,
        textAlign: align ?? 'left',
        color: COLOURS.ink,
        whiteSpace: nowrap ? 'nowrap' : undefined,
        zIndex: 2,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/**
 * The letterhead, vehicle and customer labels.
 *
 * `modern` is what the current template prints; `legacy` is the wording of the
 * Word original, kept for an invoice issued under the pre-VAT rule so that
 * re-rendering it produces the document that was actually sent.
 *
 * The abbreviations are gone from the modern set. "ACCOUNT NO. :" -- with its
 * stray space before the colon -- "VAT NO.", "PHONE NO.", "WEB" and "E-MAIL"
 * were Word-template shorthand, and an invoice is a document a customer, an
 * accountant or an inspector reads cold. Title case rather than full capitals
 * for the same reason, and for a practical one: "REGISTRATION NUMBER: HV22 0ZJ"
 * is 172 pt of capitals in a box with 164 pt of room, so in capitals the
 * expanded label could not be printed without wrapping or clipping the plate.
 * The section headings (INVOICE, DELIVER TO) and the totals rows stay in
 * capitals, which is what separates a heading from a field.
 */
const LABELS = {
  modern: {
    companyRegistration: 'Company Registration:',
    invoiceNumber: 'Invoice Number:',
    date: 'Date:',
    accountName: 'Account Name:',
    sortCode: 'Sort Code:',
    accountNumber: 'Account Number:',
    vatNumber: 'VAT Number:',
    phoneNumber: 'Phone Number:',
    website: 'Website:',
    email: 'Email Address:',
    registrationNumber: 'Registration Number:',
    vehicleModel: 'Vehicle Model:',
    colour: 'Colour:',
    customerName: 'Name:',
    customerAddress: 'Address:',
  },
  legacy: {
    companyRegistration: 'COMPANY REGISTRATION:',
    invoiceNumber: 'INVOICE NUMBER:',
    date: 'DATE:',
    accountName: 'ACCOUNT NAME:',
    sortCode: 'SORT CODE:',
    accountNumber: 'ACCOUNT NO. :',
    vatNumber: 'VAT NO.:',
    phoneNumber: 'PHONE NO. :',
    website: 'WEB:',
    email: 'E-MAIL:',
    registrationNumber: 'REGISTRATION NO.:',
    vehicleModel: 'VEHICLE MODEL:',
    colour: 'COLOR:',
    customerName: 'NAME:',
    customerAddress: 'ADDRESS:',
  },
} as const;

/**
 * Clear space required between the last letterhead line and the items table.
 *
 * Measured from the ink: the descenders of a 10 pt line reach about a point
 * below its own body, so four points of air is what makes the gap read as a
 * gap rather than as type resting on a rule.
 */
const LETTERHEAD_TABLE_GAP = 4;

/** The width text wraps within inside either ruled box, clear of both rules. */
const BOX_TEXT_WIDTH =
  RIGHT_COLUMN.width - BOX_BORDER * 2 - RIGHT_COLUMN.boxPaddingX * 2;

/** The runs a "Label: value" line is made of, for measurement. */
function labelledRuns(label: string, value: string): TextRun[] {
  return value ? [{ text: label, bold: true }, { text: ` ${value}` }] : [{ text: label, bold: true }];
}

/** "LABEL: value" with the label bold and the value regular, as in the original. */
function Labelled({ label, value }: { label: string; value?: string }) {
  return (
    <>
      <span style={{ fontWeight: 700 }}>{label}</span>
      {value ? <span style={{ fontWeight: 400 }}> {value}</span> : null}
    </>
  );
}

function Watermark({ src }: { src: string }) {
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: pt(WATERMARK.left),
        top: pt(WATERMARK.top),
        width: pt(WATERMARK.width),
        height: pt(WATERMARK.height),
        zIndex: 0,
      }}
    />
  );
}

function Letterhead({ model }: { model: InvoiceRenderModel }) {
  const { company } = model;
  const modern = model.showsVat;
  const label = modern ? LABELS.modern : LABELS.legacy;
  /**
   * Printed exactly as the model gives it: '15-12-26-1035' for an invoice
   * issued under the current format, '#1024' for one issued before it, empty
   * for a draft that has no number yet. The template does not build the string,
   * so reprinting a 2025 invoice cannot restyle its number.
   */
  const invoiceNumberStr = model.invoiceNumberLabel ?? '';
  const dateStr = formatInvoiceDate(model.invoiceDateISO);
  /**
   * Conditional on the company record actually having a VAT number. Printing
   * "VAT Number:" with nothing after it on an invoice from a business that is
   * not VAT registered would be worse than omitting it -- and an invoice
   * issued before the number was recorded carries an empty snapshot, so it
   * keeps rendering as the nine-line letterhead it was issued with.
   */
  const vatEntry: Array<[string, string]> = company.vatNumber
    ? [[label.vatNumber, company.vatNumber]]
    : [];

  const primary: Array<[string, string]> = [
    [label.companyRegistration, company.companyRegistration],
    [label.invoiceNumber, invoiceNumberStr],
    [label.date, dateStr],
    [label.accountName, company.accountName],
    [label.sortCode, company.sortCode],
    [label.accountNumber, company.accountNumber],
    ...vatEntry,
  ];
  const secondary: Array<[string, string]> = [
    [label.phoneNumber, company.phoneNumber],
    [label.website, company.website],
    [label.email, company.email],
  ];

  const registrationGroup: Array<[string, string]> = [
    [label.companyRegistration, company.companyRegistration],
    ...vatEntry,
  ];
  const restGroup: Array<[string, string]> = [
    [label.invoiceNumber, invoiceNumberStr],
    [label.date, dateStr],
    [label.accountName, company.accountName],
    [label.sortCode, company.sortCode],
    [label.accountNumber, company.accountNumber],
    ...secondary,
  ];

  /**
   * Where the second group starts, measured from the end of the first.
   *
   * `primary` is six lines or seven depending on whether the business has a VAT
   * number, so this cannot be a constant: with a fixed value the two groups
   * overlap exactly when the VAT line is present.
   */
  const secondaryTop =
    COMPANY_BLOCK.firstLineInkTop +
    (primary.length - 1) * COMPANY_BLOCK.primaryPitch +
    COMPANY_BLOCK.secondaryGap;

  /** Every line at the original's two pitches. */
  const original: Array<[string, string, number]> = [
    ...primary.map(
      (entry, i) =>
        [
          entry[0],
          entry[1],
          COMPANY_BLOCK.firstLineInkTop + i * COMPANY_BLOCK.primaryPitch,
        ] as [string, string, number],
    ),
    ...secondary.map(
      (entry, i) =>
        [entry[0], entry[1], secondaryTop + i * COMPANY_BLOCK.secondaryPitch] as [
          string,
          string,
          number,
        ],
    ),
  ];

  /**
   * The block is re-pitched when the original pitches would not fit.
   *
   * At 21.1 / 18.4 pt a ten-line letterhead -- which is what a VAT-registered
   * business has -- puts its last line's ink top at 349.9, and 10 pt type there
   * has its descenders inside the items table whose rule is at 358.2. The
   * e-mail address was printed over the navy header.
   *
   * Nine lines still fit, so an invoice from a business with no VAT number is
   * drawn exactly where the original draws it, under the pre-VAT template. The
   * guard is applied to the pre-VAT template too rather than only the current
   * one: an invoice issued under that rule but stored without a company
   * snapshot falls back to today's settings, VAT number included, and would
   * otherwise overprint the same two lines when its PDF is regenerated.
   */
  const lastOriginalInk = original[original.length - 1]![2];
  const fits = lastOriginalInk + COMPANY_BLOCK.primaryFontSize + LETTERHEAD_TABLE_GAP <= TABLE.top;

  const lines: Array<[string, string, number]> =
    !modern && fits
      ? original
      : [
          ...registrationGroup.map(
            (entry, i) =>
              [
                entry[0],
                entry[1],
                COMPANY_BLOCK.firstLineInkTop + i * COMPANY_BLOCK.modernPitch,
              ] as [string, string, number],
          ),
          ...restGroup.map(
            (entry, i) =>
              [
                entry[0],
                entry[1],
                COMPANY_BLOCK.firstLineInkTop +
                  (registrationGroup.length + i) * COMPANY_BLOCK.modernPitch +
                  COMPANY_BLOCK.modernGroupGap,
              ] as [string, string, number],
          ),
        ];

  return (
    <>
      <img
        src={appPath(company.logoPath)}
        alt="Mobile Tyre Champions"
        style={{
          position: 'absolute',
          left: pt(LOGO.left),
          top: pt(LOGO.top),
          width: pt(LOGO.size),
          height: pt(LOGO.size),
          zIndex: 2,
        }}
      />

      <TextBlock
        left={HEADING.left}
        inkTop={HEADING.inkTop}
        fontSize={HEADING.fontSize}
        ratio={CAP_TOP_RATIO_HEADING}
        nowrap
        style={{
          fontFamily: FONT.heading,
          letterSpacing: pt(HEADING.letterSpacing),
          transform: `scaleX(${HEADING.horizontalScale})`,
          transformOrigin: 'left top',
        }}
      >
        INVOICE
      </TextBlock>

      {lines.map(([lineLabel, value, inkTop]) => (
        <TextBlock
          key={lineLabel}
          className="mtc-letterhead-line"
          left={COMPANY_BLOCK.left}
          inkTop={inkTop}
          fontSize={COMPANY_BLOCK.primaryFontSize}
          nowrap
        >
          <Labelled label={lineLabel} value={value} />
        </TextBlock>
      ))}
    </>
  );
}

function RuledBox({
  top,
  height,
  children,
}: {
  top: number;
  height: number;
  children: React.ReactNode;
}) {
  return (
    <div
      className="mtc-ruled-box"
      style={{
        position: 'absolute',
        left: pt(RIGHT_COLUMN.left),
        top: pt(top),
        width: pt(RIGHT_COLUMN.width),
        height: pt(height),
        border: `${BOX_BORDER}pt solid ${COLOURS.rule}`,
        boxSizing: 'border-box',
        color: COLOURS.ink,
        overflow: 'hidden',
        zIndex: 2,
        background: 'transparent',
      }}
    >
      {children}
    </div>
  );
}

/** A "Label: value" line in one of the ruled boxes, before it has been placed. */
interface BoxRow {
  label: string;
  value: string;
  /** Keep the value's own line breaks, as a typed address needs. */
  preserveLines?: boolean;
}

interface PlacedRow extends BoxRow {
  inkTop: number;
  lines: number;
}

interface BoxLayout {
  rows: PlacedRow[];
  fontSize: number;
  lineHeight: number;
  height: number;
}

/**
 * Lay a ruled box out around its contents.
 *
 * Starts at the template's own type size and steps down only if the box would
 * otherwise grow past `maxHeight` -- the point at which it would start printing
 * over whatever is beneath it. So an ordinary invoice is set at 10 pt in a box
 * of exactly the original height, a long address makes the box taller, and only
 * a genuinely extreme one makes the type smaller. Leading shrinks with the type,
 * and so do the gaps between the groups, so a shrunken box stays in proportion.
 *
 * At the floor the box is clamped and the last of the text is lost rather than
 * printed over the table; nothing in `CompanyDetails` or `CustomerDetails` is
 * long enough to reach it, and the layout check holds that.
 */
function layoutRuledBox(
  rows: BoxRow[],
  firstInkTop: number,
  gap: number,
  minHeight: number,
  maxHeight: number,
): BoxLayout {
  const base = RIGHT_COLUMN.labelFontSize;
  let fontSize = base;

  for (;;) {
    const scale = fontSize / base;
    const lineHeight = fontSize * RIGHT_COLUMN.lineHeightRatio;
    const scaledGap = gap * scale;
    const placed: PlacedRow[] = [];
    let y = firstInkTop;
    for (const row of rows) {
      const lines = wrappedLines(labelledRuns(row.label, row.value), fontSize, BOX_TEXT_WIDTH);
      placed.push({ ...row, inkTop: y, lines });
      y += lines * lineHeight + scaledGap;
    }
    const needed = y - scaledGap + RIGHT_COLUMN.boxPaddingBottom * scale;

    if (needed <= maxHeight || fontSize <= RIGHT_COLUMN.minFontSize) {
      return {
        rows: placed,
        fontSize,
        lineHeight,
        height: Math.min(Math.max(minHeight, needed), maxHeight),
      };
    }
    fontSize = Math.round((fontSize - 0.5) * 100) / 100;
  }
}

function VehicleBox({ model }: { model: InvoiceRenderModel }) {
  /**
   * COLOR is printed only on an invoice issued under the previous template.
   *
   * The 3 December template drops the line and shortens the box to suit, so
   * printing it there put "COLOR: ..." half outside the rule -- clipped text on
   * a document that goes to a customer. The colour is still stored and still
   * editable; it is part of the record of the job. It is simply not printed on
   * the current template, and an invoice issued under the old one keeps its own
   * three-line box for ever.
   */
  const legacy = !model.showsVat;

  if (legacy) {
    const rows: Array<[string, string]> = [
      [LABELS.legacy.registrationNumber, model.vehicle.registrationNumber],
      [LABELS.legacy.vehicleModel, model.vehicle.vehicleModel],
      [LABELS.legacy.colour, model.vehicle.colour],
    ];
    return (
      <RuledBox
        top={RIGHT_COLUMN.legacyVehicleBoxTop}
        height={RIGHT_COLUMN.legacyVehicleBoxHeight}
      >
        {/*
          * A line with nothing to say is left off, caption and all.
          *
          * The position still comes from the row's index, not from how many
          * rows survived, so a line that IS filled in prints exactly where it
          * always printed -- an invoice issued under this template re-renders
          * unchanged.
          */}
        {rows.map(([label, value], i) =>
          value.trim() === '' ? null : (
          <TextBlock
            key={label}
            left={RIGHT_COLUMN.boxPaddingX}
            inkTop={RIGHT_COLUMN.vehicleFirstLineInkTop + i * RIGHT_COLUMN.linePitch}
            fontSize={RIGHT_COLUMN.labelFontSize}
            right={RIGHT_COLUMN.boxPaddingX}
            nowrap
            style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            <Labelled label={label} value={value} />
          </TextBlock>
          ),
        )}
      </RuledBox>
    );
  }

  /**
   * Both rows are measured and may wrap, and the box takes the height they
   * need.
   *
   * A registration plate and a model name are customer data of no fixed length:
   * "Mini Cooper S Clubman All4" and "Ford Transit Custom 320 Limited L2H1" are
   * both real, and the second does not fit on one line at any readable size.
   * Three lines each is the ceiling before the type starts shrinking, which
   * together with vehicleBoxMaxBottom keeps the box clear of the DELIVER TO
   * caption beneath it whatever is typed.
   */
  /**
   * A blank registration or model contributes nothing -- not even its caption.
   *
   * Both are optional, so either can be empty, and a bold "REGISTRATION NO.:"
   * with nothing after it is not something to put on a customer's invoice.
   * Dropping the row before the box is measured also keeps whatever remains at
   * the top of the box instead of leaving a gap where the other would have
   * been, and the box holds its template height because layoutRuledBox never
   * returns less than minHeight.
   */
  const layout = layoutRuledBox(
    [
      { label: LABELS.modern.registrationNumber, value: model.vehicle.registrationNumber },
      { label: LABELS.modern.vehicleModel, value: model.vehicle.vehicleModel },
    ].filter((row) => row.value.trim() !== ''),
    RIGHT_COLUMN.vehicleFirstLineInkTop,
    RIGHT_COLUMN.vehicleRowGap,
    RIGHT_COLUMN.vehicleBoxHeight,
    RIGHT_COLUMN.vehicleBoxMaxBottom - RIGHT_COLUMN.vehicleBoxTop,
  );

  return (
    <RuledBox top={RIGHT_COLUMN.vehicleBoxTop} height={layout.height}>
      {layout.rows.map((row) => (
        <TextBlock
          key={row.label}
          left={RIGHT_COLUMN.boxPaddingX}
          inkTop={row.inkTop}
          fontSize={layout.fontSize}
          right={RIGHT_COLUMN.boxPaddingX}
          lineHeightPt={layout.lineHeight}
          style={{ overflowWrap: 'break-word' }}
        >
          <Labelled label={row.label} value={row.value} />
        </TextBlock>
      ))}
    </RuledBox>
  );
}

function DeliverToBox({ model }: { model: InvoiceRenderModel }) {
  const legacy = !model.showsVat;

  if (legacy) {
    return (
      <RuledBox
        top={RIGHT_COLUMN.legacyDeliverBoxTop}
        height={RIGHT_COLUMN.legacyDeliverBoxHeight}
      >
        {/*
          * Either block is left off entirely when it is blank, caption and all.
          * Both inkTops are fixed by the template, so the one that remains does
          * not move and an invoice issued under this template re-renders
          * unchanged.
          */}
        {model.customer.name.trim() === '' ? null : (
          <TextBlock
            left={RIGHT_COLUMN.boxPaddingX}
            inkTop={RIGHT_COLUMN.deliverNameInkTop}
            fontSize={RIGHT_COLUMN.labelFontSize}
            right={RIGHT_COLUMN.boxPaddingX}
            nowrap
            style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            <Labelled label={LABELS.legacy.customerName} value={model.customer.name} />
          </TextBlock>
        )}
        {model.customer.address.trim() === '' ? null : (
          <TextBlock
            left={RIGHT_COLUMN.boxPaddingX}
            inkTop={RIGHT_COLUMN.deliverAddressInkTop}
            fontSize={RIGHT_COLUMN.addressFontSize}
            right={RIGHT_COLUMN.boxPaddingX}
            style={{ lineHeight: 1.25, overflow: 'hidden' }}
          >
            <span style={{ fontWeight: 700 }}>{LABELS.legacy.customerAddress}</span>{' '}
            <span style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>
              {model.customer.address}
            </span>
          </TextBlock>
        )}
      </RuledBox>
    );
  }

  /**
   * Name and address are measured, and the box grows to hold both.
   *
   * It used to be a fixed 67.5 pt with the name set `nowrap` and ellipsised:
   * "Lastmile Courier Logistics (Southern) Limited" printed as "Lastmile
   * Courier Logistic...", and a four-line address ran out through the bottom
   * rule. Neither is acceptable on the part of the invoice that records who it
   * was issued to. The name is allowed two lines and the address six, and if a
   * customer manages to exceed even that the type steps down before the box is
   * clamped at deliverBoxMaxBottom, which keeps it clear of the items table.
   */
  /**
   * A blank name or address contributes nothing -- not even its caption.
   *
   * Both are optional, so either can be empty, and a bold "NAME:" with nothing
   * after it is not something to put on a customer's invoice. Dropping the row
   * before the box is measured also keeps whatever remains at the top of the
   * box instead of leaving a gap where the other would have been.
   */
  const layout = layoutRuledBox(
    [
      { label: LABELS.modern.customerName, value: model.customer.name },
      {
        label: LABELS.modern.customerAddress,
        value: model.customer.address,
        preserveLines: true,
      },
    ].filter((row) => row.value.trim() !== ''),
    RIGHT_COLUMN.deliverNameInkTop,
    RIGHT_COLUMN.deliverGroupGap,
    RIGHT_COLUMN.deliverBoxHeight,
    RIGHT_COLUMN.deliverBoxMaxBottom - RIGHT_COLUMN.deliverBoxTop,
  );

  return (
    <RuledBox top={RIGHT_COLUMN.deliverBoxTop} height={layout.height}>
      {layout.rows.map((row) => (
        <TextBlock
          key={row.label}
          left={RIGHT_COLUMN.boxPaddingX}
          inkTop={row.inkTop}
          fontSize={layout.fontSize}
          right={RIGHT_COLUMN.boxPaddingX}
          lineHeightPt={layout.lineHeight}
          style={{ overflowWrap: 'break-word' }}
        >
          {row.preserveLines ? (
            <>
              <span style={{ fontWeight: 700 }}>{row.label}</span>{' '}
              <span style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{row.value}</span>
            </>
          ) : (
            <Labelled label={row.label} value={row.value} />
          )}
        </TextBlock>
      ))}
    </RuledBox>
  );
}

/** Vertical column rules, drawn over the header and items area only. */
function ColumnRules({ height, layout }: { height: number; layout: TableLayout }) {
  return (
    <>
      {layout.offsets.slice(0, -1).map((offset) => (
        <div
          key={offset}
          style={{
            position: 'absolute',
            left: pt(offset),
            top: 0,
            width: pt(TABLE_BORDER),
            height: pt(height),
            background: COLOURS.rule,
          }}
        />
      ))}
    </>
  );
}

/**
 * One cell's text.
 *
 * `money` is the difference between the two templates. The current one prints
 * every monetary figure with its pound sign -- an invoice that shows "190.00"
 * states a number, not a price, and a customer reading it abroad or an
 * accountant reading it beside a euro invoice has nothing to tell them which.
 * An invoice issued under the pre-VAT template keeps the bare figures it was
 * issued with. Quantities and VAT rates never take the symbol: one is a count,
 * the other a percentage.
 *
 * Only the presentation differs. The pence that come in are the pence that are
 * printed; no figure here is recalculated, rounded or re-derived.
 */
function cellText(
  item: InvoiceRenderModel['items'][number],
  key: string,
  itemNumber: number,
  money: (pence: number) => string,
): string {
  switch (key) {
    case 'index':
      return String(itemNumber);
    case 'partNumber':
      return item.partNumber;
    case 'description':
      return item.description;
    case 'quantity':
      return item.quantity;
    case 'price':
      return money(item.pricePence);
    case 'vatRate':
      /**
       * Printed as the template prints it: "20.00%", two decimals, with the
       * percent sign. 0% is printed, not blanked -- a zero-rated line showing
       * an empty VAT cell reads as an oversight, and a customer or an inspector
       * cannot tell it apart from a line nobody rated.
       */
      return `${(item.vatRateBasisPoints / 100).toFixed(2)}%`;
    case 'value':
      return money(item.valuePence);
    default:
      return money(item.grossPence);
  }
}

function ItemsTable({ page, model }: { page: InvoicePage; model: InvoiceRenderModel }) {
  const top = page.isFirstPage ? TABLE.top : CONTINUATION.tableTop;
  const headerAndItemsHeight = TABLE.headerHeight + page.itemsAreaHeight;
  const layout = tableLayout(model.showsVat);
  const modern = model.showsVat;
  const money = modern ? formatGBP : formatAmount;

  return (
    <div
      className="mtc-items-table"
      style={{
        position: 'absolute',
        left: pt(TABLE.left),
        top: pt(top),
        width: pt(TABLE.width),
        border: `${TABLE_BORDER}pt solid ${COLOURS.rule}`,
        boxSizing: 'content-box',
        color: COLOURS.ink,
        fontSize: pt(TABLE.fontSize),
        lineHeight: `${TABLE.itemLineHeight}pt`,
        zIndex: 2,
      }}
    >
      <div style={{ position: 'relative', height: pt(headerAndItemsHeight) }}>
        <ColumnRules height={headerAndItemsHeight} layout={layout} />

        {/* Column headings -- vertically centred, as Word's vAlign="center". */}
        <div
          style={{
            position: 'relative',
            height: pt(TABLE.headerHeight),
            borderBottom: `${TABLE_BORDER}pt solid ${COLOURS.rule}`,
            boxSizing: 'border-box',
            // The 3 December template fills this row navy (w:shd 17365D) and
            // sets the headings in white. The previous template left it plain,
            // so an invoice issued then still renders plain.
            background: layout.headerFill ?? 'transparent',
            color: layout.headerInk,
          }}
        >
          {layout.columns.map((col, i) => {
            const left = i === 0 ? 0 : layout.offsets[i - 1]!;
            return (
              <div
                key={col.key}
                style={{
                  position: 'absolute',
                  left: pt(left),
                  top: 0,
                  width: pt(col.width),
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  // A heading belongs over its own figures. The original sets
                  // every heading flush left, which left "Price" and "Gross"
                  // sitting at the far side of the right-aligned money beneath
                  // them and made the grid look out of true.
                  justifyContent:
                    col.align === 'right'
                      ? 'flex-end'
                      : col.align === 'center'
                        ? 'center'
                        : 'flex-start',
                  textAlign: col.align as 'left' | 'center' | 'right',
                  padding: `${TABLE.headerTextOffset}pt ${TABLE.cellPaddingX}pt 0`,
                  boxSizing: 'border-box',
                  fontWeight: 700,
                }}
              >
                <span>{col.label}</span>
              </div>
            );
          })}
        </div>

        {/* Item lines.
            On the current template each item is a row of its own: padded above
            and below, separated from the next by a hairline, and as tall as its
            tallest cell, so a description that wraps over four lines keeps its
            part number, quantity, price, rate and gross on the first of them
            rather than running into the item below. The row heights here are
            the ones pagination measured, which is what keeps the last row on a
            page clear of the footer.
            An invoice issued under the pre-VAT template keeps the original's
            open area, where items were listed as typed lines with nothing
            between them. */}
        <div
          className="mtc-items-area"
          style={{
            position: 'relative',
            height: pt(page.itemsAreaHeight),
            paddingTop: pt(modern ? TABLE.itemsAreaPaddingTop : TABLE.cellPaddingY),
            boxSizing: 'border-box',
          }}
        >
          {page.items.map((item, index) => (
            <div
              key={index}
              className="mtc-item-row"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                ...(modern
                  ? {
                      padding: `${TABLE.rowPaddingY}pt 0`,
                      borderBottom:
                        index === page.items.length - 1
                          ? undefined
                          : `${TABLE.rowRuleWidth}pt solid ${COLOURS.rowRule}`,
                      boxSizing: 'border-box',
                    }
                  : {}),
              }}
            >
              {layout.columns.map((col) => (
                <div
                  key={col.key}
                  className="mtc-item-cell"
                  data-column={col.key}
                  style={{
                    width: pt(col.width),
                    padding: `0 ${TABLE.cellPaddingX}pt`,
                    boxSizing: 'border-box',
                    textAlign: col.align as 'left' | 'center' | 'right',
                    overflowWrap: 'break-word',
                    flexShrink: 0,
                  }}
                >
                  {cellText(item, col.key, page.firstItemNumber + index, money)}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Totals. The label cell spans the first four columns; the amount cell
          spans the rest -- three in the seven-column template, two in the six.
          The labels come from the layout too, because the 3 December template
          says "BALANCE PAID" where the previous one said "AMOUNT PAID". */}
      {page.showTotals ? (
        <div style={{ position: 'relative' }}>
          {(
            [
              [layout.totalsRows[0]!, model.totalAmountPence],
              [layout.totalsRows[1]!, model.amountPaidPence],
              [layout.totalsRows[2]!, model.balanceDuePence],
            ] as Array<[string, number]>
          ).map(([label, amount], index) => {
            /**
             * BALANCE DUE is the figure the customer acts on, and on the
             * current template it is set apart: navy type on a pale navy tint,
             * against the plain rows above it. The three rows were otherwise
             * identical, so the one number that matters had to be found by
             * reading the labels.
             *
             * The amounts are flush right under the Gross column rather than
             * centred in their cell, so the decimal points of TOTAL AMOUNT,
             * BALANCE PAID and BALANCE DUE line up with each other and with the
             * gross figures above them.
             *
             * Nothing here recalculates anything: each row prints the pence the
             * model was given. BALANCE PAID is the amount paid as recorded,
             * VAT-inclusive already, and no VAT is applied to it.
             */
            const emphasised = modern && index === 2;
            return (
              <div
                key={label}
                style={{
                  position: 'relative',
                  height: pt(TABLE.totalsRowHeight),
                  borderTop: `${TABLE_BORDER}pt solid ${COLOURS.rule}`,
                  boxSizing: 'border-box',
                  background: emphasised ? COLOURS.totalsHighlightFill : undefined,
                  color: emphasised ? COLOURS.tableHeaderFill : undefined,
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: pt(layout.totalsSplitOffset),
                    height: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    padding: `0 ${TABLE.cellPaddingX}pt`,
                    boxSizing: 'border-box',
                    fontWeight: 700,
                  }}
                >
                  <span>{label}</span>
                </div>
                <div
                  style={{
                    position: 'absolute',
                    left: pt(layout.totalsSplitOffset),
                    top: 0,
                    width: pt(TABLE_BORDER),
                    height: '100%',
                    background: COLOURS.rule,
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    left: pt(layout.totalsSplitOffset),
                    top: 0,
                    right: 0,
                    height: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: modern ? 'flex-end' : 'center',
                    padding: `0 ${TABLE.cellPaddingX}pt`,
                    boxSizing: 'border-box',
                    fontWeight: 700,
                  }}
                >
                  <span>{formatGBP(amount)}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function Footer({ model }: { model: InvoiceRenderModel }) {
  const { company } = model;
  return (
    <>
      <TextBlock
        className="mtc-footer-top"
        left={PAGE.marginLeft}
        inkTop={FOOTER.safetyNoticeInkTop}
        fontSize={FOOTER.safetyNoticeFontSize}
        width={PAGE.contentWidth}
        align="center"
        bold
        style={{ wordSpacing: pt(FOOTER.safetyNoticeWordSpacing), lineHeight: 1.2 }}
      >
        <span
          style={{
            display: 'inline-block',
            transform: `scaleX(${FOOTER.safetyNoticeHorizontalScale})`,
          }}
        >
          {company.footerSafetyNotice}
        </span>
      </TextBlock>

      <TextBlock
        left={(PAGE.width - FOOTER.promoWidth) / 2}
        inkTop={FOOTER.promoInkTop}
        fontSize={FOOTER.promoFontSize}
        width={FOOTER.promoWidth}
        align="center"
        style={{ wordSpacing: pt(FOOTER.promoWordSpacing), lineHeight: `${FOOTER.promoLineHeight}pt` }}
      >
        {company.footerPromoLine}
      </TextBlock>

      <TextBlock
        left={PAGE.marginLeft}
        inkTop={FOOTER.addressInkTop}
        fontSize={FOOTER.addressFontSize}
        width={PAGE.contentWidth}
        align="center"
      >
        {company.footerAddressLine}
      </TextBlock>
    </>
  );
}

export function InvoicePageView({
  page,
  model,
  totalPages,
}: {
  page: InvoicePage;
  model: InvoiceRenderModel;
  totalPages: number;
}) {
  return (
    <div
      className="mtc-invoice-page"
      data-page={page.pageNumber}
      style={{
        position: 'relative',
        width: pt(PAGE.width),
        height: pt(PAGE.height),
        background: COLOURS.page,
        overflow: 'hidden',
        fontFamily: FONT.body,
        color: COLOURS.ink,
      }}
    >
      {/* Word puts the watermark in the page header, so it appears on every page. */}
      <Watermark src={appPath(model.company.watermarkPath)} />

      {page.isFirstPage ? (
        <>
          <Letterhead model={model} />
          <TextBlock
            left={RIGHT_COLUMN.captionLeft}
            inkTop={RIGHT_COLUMN.invoiceCaptionInkTop}
            fontSize={RIGHT_COLUMN.labelFontSize}
            bold
            nowrap
          >
            INVOICE
          </TextBlock>
          <VehicleBox model={model} />
          <TextBlock
            left={RIGHT_COLUMN.captionLeft}
            inkTop={
              model.showsVat
                ? RIGHT_COLUMN.deliverToCaptionInkTop
                : RIGHT_COLUMN.legacyDeliverToCaptionInkTop
            }
            fontSize={RIGHT_COLUMN.labelFontSize}
            bold
            nowrap
            style={{ letterSpacing: pt(RIGHT_COLUMN.deliverToLetterSpacing) }}
          >
            DELIVER&nbsp; TO
          </TextBlock>
          <DeliverToBox model={model} />
        </>
      ) : null}

      <ItemsTable page={page} model={model} />
      <Footer model={model} />

      {totalPages > 1 ? (
        <TextBlock
          left={PAGE.marginLeft}
          inkTop={FOOTER.addressInkTop + 12}
          fontSize={7.5}
          width={PAGE.contentWidth}
          align="center"
        >
          Page {page.pageNumber} of {totalPages}
        </TextBlock>
      ) : null}
    </div>
  );
}

/** Renders every page of an invoice. */
export function InvoiceDocument({ model }: { model: InvoiceRenderModel }) {
  const pages = paginateInvoice(model.items);
  return (
    <div className="mtc-invoice-document">
      {pages.map((page) => (
        <InvoicePageView
          key={page.pageNumber}
          page={page}
          model={model}
          totalPages={pages.length}
        />
      ))}
    </div>
  );
}

export default InvoiceDocument;
