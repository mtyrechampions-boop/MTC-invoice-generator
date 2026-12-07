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
import type { InvoiceRenderModel } from './types';
import { formatAmount, formatGBP } from '@/lib/money';
import { formatInvoiceDate } from '@/lib/utils';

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

/** CSS `top` that puts the cap-height of `fontSize` text at `inkTop`. */
function boxTop(inkTop: number, fontSize: number, ratio = CAP_TOP_RATIO): number {
  return inkTop - fontSize * ratio;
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
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        left: pt(left),
        top: pt(boxTop(inkTop, fontSize, ratio)),
        ...(width !== undefined ? { width: pt(width) } : {}),
        ...(right !== undefined ? { right: pt(right) } : {}),
        fontSize: pt(fontSize),
        lineHeight: 1,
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
  const primary: Array<[string, string]> = [
    ['COMPANY REGISTRATION:', company.companyRegistration],
    ['INVOICE NUMBER:', model.invoiceNumber === null ? '' : `#${model.invoiceNumber}`],
    ['DATE:', formatInvoiceDate(model.invoiceDateISO)],
    ['ACCOUNT NAME:', company.accountName],
    ['SORT CODE:', company.sortCode],
    ['ACCOUNT NO. :', company.accountNumber],
    /**
     * VAT NO., from the 3 December template.
     *
     * Conditional on the company record actually having one. Printing
     * "VAT NO.:" with nothing after it on an invoice from a business that is
     * not VAT registered would be worse than omitting it -- and an invoice
     * issued before the number was recorded carries an empty snapshot, so it
     * keeps rendering as the nine-line letterhead it was issued with.
     */
    ...(company.vatNumber
      ? ([['VAT NO.:', company.vatNumber]] as Array<[string, string]>)
      : []),
  ];
  const secondary: Array<[string, string]> = [
    ['PHONE NO. :', company.phoneNumber],
    ['WEB:', company.website],
    ['E-MAIL:', company.email],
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

  return (
    <>
      <img
        src={company.logoPath}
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

      {primary.map(([label, value], i) => (
        <TextBlock
          key={label}
          left={COMPANY_BLOCK.left}
          inkTop={COMPANY_BLOCK.firstLineInkTop + i * COMPANY_BLOCK.primaryPitch}
          fontSize={COMPANY_BLOCK.primaryFontSize}
          nowrap
        >
          <Labelled label={label} value={value} />
        </TextBlock>
      ))}

      {secondary.map(([label, value], i) => (
        <TextBlock
          key={label}
          left={COMPANY_BLOCK.left}
          inkTop={secondaryTop + i * COMPANY_BLOCK.secondaryPitch}
          fontSize={COMPANY_BLOCK.secondaryFontSize}
          nowrap
        >
          <Labelled label={label} value={value} />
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
  const rows: Array<[string, string]> = [
    ['REGISTRATION NO.:', model.vehicle.registrationNumber],
    ['VEHICLE MODEL:', model.vehicle.vehicleModel],
    ...(legacy ? ([['COLOR:', model.vehicle.colour]] as Array<[string, string]>) : []),
  ];
  return (
    <RuledBox
      top={legacy ? RIGHT_COLUMN.legacyVehicleBoxTop : RIGHT_COLUMN.vehicleBoxTop}
      height={legacy ? RIGHT_COLUMN.legacyVehicleBoxHeight : RIGHT_COLUMN.vehicleBoxHeight}
    >
      {rows.map(([label, value], i) => {
        const allowWrap = !legacy && label === 'VEHICLE MODEL:';
        const fontSize =
          allowWrap && value.length > 38
            ? RIGHT_COLUMN.labelFontSize - 1
            : RIGHT_COLUMN.labelFontSize;
        return (
          <TextBlock
            key={label}
            left={RIGHT_COLUMN.boxPaddingX}
            inkTop={RIGHT_COLUMN.vehicleFirstLineInkTop + i * RIGHT_COLUMN.linePitch}
            fontSize={fontSize}
            right={RIGHT_COLUMN.boxPaddingX}
            nowrap={!allowWrap}
            style={
              allowWrap
                ? { lineHeight: 1.2, overflowWrap: 'break-word' }
                : { overflow: 'hidden', textOverflow: 'ellipsis' }
            }
          >
            <Labelled label={label} value={value} />
          </TextBlock>
        );
      })}
    </RuledBox>
  );
}

function DeliverToBox({ model }: { model: InvoiceRenderModel }) {
  const legacy = !model.showsVat;
  return (
    <RuledBox
      top={legacy ? RIGHT_COLUMN.legacyDeliverBoxTop : RIGHT_COLUMN.deliverBoxTop}
      height={legacy ? RIGHT_COLUMN.legacyDeliverBoxHeight : RIGHT_COLUMN.deliverBoxHeight}
    >
      <TextBlock
        left={RIGHT_COLUMN.boxPaddingX}
        inkTop={RIGHT_COLUMN.deliverNameInkTop}
        fontSize={RIGHT_COLUMN.labelFontSize}
        right={RIGHT_COLUMN.boxPaddingX}
        nowrap
        style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
      >
        <Labelled label="NAME:" value={model.customer.name} />
      </TextBlock>
      <TextBlock
        left={RIGHT_COLUMN.boxPaddingX}
        inkTop={RIGHT_COLUMN.deliverAddressInkTop}
        fontSize={RIGHT_COLUMN.addressFontSize}
        right={RIGHT_COLUMN.boxPaddingX}
        style={{ lineHeight: 1.25, overflow: 'hidden' }}
      >
        <span style={{ fontWeight: 700 }}>ADDRESS:</span>{' '}
        <span style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{model.customer.address}</span>
      </TextBlock>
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

function cellText(item: InvoiceRenderModel['items'][number], key: string): string {
  switch (key) {
    case 'partNumber':
      return item.partNumber;
    case 'description':
      return item.description;
    case 'quantity':
      return item.quantity;
    case 'price':
      return formatAmount(item.pricePence);
    case 'vatRate':
      /**
       * Printed as the template prints it: "20.00%", two decimals, with the
       * percent sign. 0% is printed, not blanked -- a zero-rated line showing
       * an empty VAT cell reads as an oversight, and a customer or an inspector
       * cannot tell it apart from a line nobody rated.
       */
      return `${(item.vatRateBasisPoints / 100).toFixed(2)}%`;
    case 'value':
      return formatAmount(item.valuePence);
    default:
      return formatAmount(item.grossPence);
  }
}

function ItemsTable({ page, model }: { page: InvoicePage; model: InvoiceRenderModel }) {
  const top = page.isFirstPage ? TABLE.top : CONTINUATION.tableTop;
  const headerAndItemsHeight = TABLE.headerHeight + page.itemsAreaHeight;
  const layout = tableLayout(model.showsVat);

  return (
    <div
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

        {/* Item lines. The template's body is one open area with no horizontal
            rules between lines, so entered items are listed as typed lines --
            exactly how the Word document was filled in by hand. */}
        <div
          style={{
            position: 'relative',
            height: pt(page.itemsAreaHeight),
            paddingTop: pt(TABLE.cellPaddingY),
            boxSizing: 'border-box',
          }}
        >
          {page.items.map((item, index) => (
            <div key={index} style={{ display: 'flex' }}>
              {layout.columns.map((col) => (
                <div
                  key={col.key}
                  style={{
                    width: pt(col.width),
                    padding: `0 ${TABLE.cellPaddingX}pt`,
                    boxSizing: 'border-box',
                    textAlign: col.align as 'left' | 'right',
                    overflowWrap: 'break-word',
                    flexShrink: 0,
                  }}
                >
                  {cellText(item, col.key)}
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
          ).map(([label, amount]) => (
            <div
              key={label}
              style={{
                position: 'relative',
                height: pt(TABLE.totalsRowHeight),
                borderTop: `${TABLE_BORDER}pt solid ${COLOURS.rule}`,
                boxSizing: 'border-box',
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
                  justifyContent: 'center',
                  padding: `0 ${TABLE.cellPaddingX}pt`,
                  boxSizing: 'border-box',
                  fontWeight: 700,
                }}
              >
                <span>{formatGBP(amount)}</span>
              </div>
            </div>
          ))}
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
      <Watermark src={model.company.watermarkPath} />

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
