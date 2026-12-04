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

/** Column x-offsets relative to the left edge of the table. */
const COLUMN_OFFSETS: number[] = (() => {
  const offsets: number[] = [];
  let acc = 0;
  for (const col of TABLE.columns) {
    acc += col.width;
    offsets.push(acc);
  }
  return offsets;
})();

const TABLE_BORDER = TABLE.borderWidth;
const BOX_BORDER = 0.5;
const TOTALS_SPLIT_OFFSET = COLUMN_OFFSETS[TABLE.totalsLabelSpan - 1]!;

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
  ];
  const secondary: Array<[string, string]> = [
    ['PHONE NO. :', company.phoneNumber],
    ['WEB:', company.website],
    ['E-MAIL:', company.email],
  ];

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
          inkTop={COMPANY_BLOCK.secondaryFirstLineInkTop + i * COMPANY_BLOCK.secondaryPitch}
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
  const rows: Array<[string, string]> = [
    ['REGISTRATION NO.:', model.vehicle.registrationNumber],
    ['VEHICLE MODEL:', model.vehicle.vehicleModel],
    ['COLOR:', model.vehicle.colour],
  ];
  return (
    <RuledBox top={RIGHT_COLUMN.vehicleBoxTop} height={RIGHT_COLUMN.vehicleBoxHeight}>
      {rows.map(([label, value], i) => (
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
      ))}
    </RuledBox>
  );
}

function DeliverToBox({ model }: { model: InvoiceRenderModel }) {
  return (
    <RuledBox top={RIGHT_COLUMN.deliverBoxTop} height={RIGHT_COLUMN.deliverBoxHeight}>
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
function ColumnRules({ height }: { height: number }) {
  return (
    <>
      {COLUMN_OFFSETS.slice(0, -1).map((offset) => (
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
    case 'value':
      return formatAmount(item.valuePence);
    default:
      return formatAmount(item.grossPence);
  }
}

function ItemsTable({ page, model }: { page: InvoicePage; model: InvoiceRenderModel }) {
  const top = page.isFirstPage ? TABLE.top : CONTINUATION.tableTop;
  const headerAndItemsHeight = TABLE.headerHeight + page.itemsAreaHeight;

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
        <ColumnRules height={headerAndItemsHeight} />

        {/* Column headings -- vertically centred, as Word's vAlign="center". */}
        <div
          style={{
            position: 'relative',
            height: pt(TABLE.headerHeight),
            borderBottom: `${TABLE_BORDER}pt solid ${COLOURS.rule}`,
            boxSizing: 'border-box',
          }}
        >
          {TABLE.columns.map((col, i) => {
            const left = i === 0 ? 0 : COLUMN_OFFSETS[i - 1]!;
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
              {TABLE.columns.map((col, i) => (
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

      {/* Totals: label cell spans columns 1-4, amount cell spans 5-6. */}
      {page.showTotals ? (
        <div style={{ position: 'relative' }}>
          {(
            [
              ['TOTAL AMOUNT', model.totalAmountPence],
              ['AMOUNT PAID', model.amountPaidPence],
              ['BALANCE DUE', model.balanceDuePence],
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
                  width: pt(TOTALS_SPLIT_OFFSET),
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
                  left: pt(TOTALS_SPLIT_OFFSET),
                  top: 0,
                  width: pt(TABLE_BORDER),
                  height: '100%',
                  background: COLOURS.rule,
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: pt(TOTALS_SPLIT_OFFSET),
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
            inkTop={RIGHT_COLUMN.deliverToCaptionInkTop}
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
