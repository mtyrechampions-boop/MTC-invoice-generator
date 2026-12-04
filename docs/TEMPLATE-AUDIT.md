# Phase 1 — Original Template Audit

Source document: `INVOICE MTC 1 (1) 5.docx` (found in `C:\Users\pc\Downloads`).
Method: unpacked OOXML + rendered to PDF with the installed Microsoft Word 2019, then
rasterised at 300 dpi (2480 x 3512) and measured by pixel analysis. All figures below are
**measured from the real Word rendering**, not estimated.

## 1. Page

| Property | Value |
|---|---|
| Page size | A4 — 595 x 842.5 pt (11900 x 16850 twips) |
| Margin left / right | 51 pt each |
| Margin top | 24 pt |
| Margin bottom | 14 pt |
| Content width | 493 pt |
| Pages in template | 1 |

## 2. Typography

| Role | Font | Size | Weight | Colour |
|---|---|---|---|---|
| Document default (`Normal`) | **Century Gothic** | 11 pt | regular | `#404040` |
| `BodyText` style | Century Gothic | 10 pt | **bold** | `#404040` |
| Large `INVOICE` heading | **Calibri** (theme minorHAnsi) | 36.5 pt | regular, `w:w=115` (115 % horizontal scale), `w:spacing=-2` | `#404040` |
| Field labels (`COMPANY REGISTRATION:` etc.) | Century Gothic | 11 pt (first 6 lines), 10 pt (last 3) | bold label + regular value | `#404040` |
| Table header + totals | Century Gothic | 10 pt | bold | `#404040` |
| Footer safety notice | Century Gothic | 10 pt | bold, `w:w=110`, per-space `w:spacing` 36–50 (1.8–2.5 pt extra word spacing) | `#404040` |
| Footer promo | Century Gothic | 10 pt | regular, extra word spacing 31–40 | `#404040` |
| Footer address | Century Gothic | 9 pt | regular | `#404040` |

Every text colour in the document is `#404040` (`themeColor text1`, `themeTint BF`).

### Font licensing — flagged
Century Gothic is a Monotype font bundled with Windows/Office. It is **not licensed for
web embedding or redistribution on a Linux server**. The template renders with it because
Word is running on Windows. See `docs/OPEN-QUESTIONS.md` item 2.

## 3. Branding assets (both embedded in the .docx)

| Asset | File in package | Native size | Usage |
|---|---|---|---|
| Colour roundel logo | `word/media/image1.png` | 162 x 162 px RGBA | inline in body, displayed at **51.91 x 51.91 pt** |
| Tyre watermark | `word/media/image2.png` | 1000 x 1000 px RGBA, **RGB ≈ (24,24,24) at alpha 128** | `WordPictureWatermark` in all three headers (first/even/default) |

The watermark source is near-black at 50 % alpha; Word then applies its *Washout* filter
(`gain="19661f"` = 0.300, `blacklevel="22938f"` = 0.350). The net rendered result measured
on the page is a very light grey, **value range 231–255**.

Rather than guess at a CSS filter chain, the washed watermark was **baked once** by
exporting a body-less copy of the document through Word and cropping the result at 300 dpi.
`public/assets/mtc-watermark.png` (1562 x 1561) is therefore pixel-identical to Word's own
output and is used at full opacity.

### Watermark placement (measured, not derived)
| | pt | mm |
|---|---|---|
| left | 110.12 | 38.85 |
| top | 251.89 | 88.86 |
| width | 374.75 | 132.20 |
| height | 374.47 | 132.11 |

Horizontally centred on the page; vertically it sits ~6.4 mm below page centre (Word
anchors it to the margin box, whose centre is not the page centre).

## 4. Measured element geometry (pt from page top-left)

### Left column
| Element | left | top | right | bottom |
|---|---|---|---|---|
| Logo | 51.1 | 50.1 | 102.9 | 102.0 |
| Big `INVOICE` heading | 54.5 | 117.5 | 190.7 | 141.3 |
| `COMPANY REGISTRATION: 17121937` | 53.3 | 166.7 | 224.6 | 174.4 |
| `INVOICE NUMBER: #1020` | 53.5 | 187.8 | 171.3 | 195.5 |
| `DATE: 10/08/2026` | 53.7 | 208.9 | 134.8 | 217.3 |
| `ACCOUNT NAME: MOBILE TYRE CHAMPIONS` | 53.3 | 230.1 | 262.7 | 237.7 |
| `SORT CODE: 60-01-08` | 53.3 | 251.2 | 152.8 | 258.8 |
| `ACCOUNT NO. : 42606519` | 53.3 | 272.3 | 175.9 | 280.0 |
| `PHONE NO. : 0207 101 3856` | 53.7 | 290.7 | 182.1 | 298.4 |
| `WEB: www.mobiletyrechampions.com` | 53.3 | 309.2 | 236.3 | 318.6 |
| `E-MAIL: info@mobiletyrechampions.com` | 53.7 | 327.5 | 248.1 | 336.8 |

Line pitch is 21.1 pt for the first six lines and 18.4 pt for the last three.

### Right column
| Element | left | top | right | bottom |
|---|---|---|---|---|
| Small `INVOICE` label | 374.3 | 108.4 | 414.6 | 116.1 |
| **Vehicle details box** (ruled) | 366.1 | 122.6 | 544.6 | 198.2 |
| `DELIVER TO` label | 374.5 | 236.8 | 434.0 | 244.7 |
| **Deliver-to box** (ruled) | 366.1 | 251.4 | 544.6 | 338.0 |

Both boxes are 178.5 pt wide (text-box extents in the XML are 177.90 pt — agreement to 0.6 pt).
Vehicle box height 75.6 pt, deliver-to box height 86.6 pt.

Vehicle box lines: `REGISTRATION NO.:`, `VEHICLE MODEL:`, `COLOR:` (note the template uses
the American spelling **COLOR**).
Deliver-to box lines: `NAME:`, `ADDRESS:`.

### Items table (ruled, measured)
Table spans x **51.1 → 542.7 pt** (width 491.6 pt; `tblW` = 9833 twips = 491.65 pt ✓).

Column boundaries (pt) and widths:

| # | Column | x-start | x-end | width pt | twips | % |
|---|---|---|---|---|---|---|
| 1 | Part Number | 51.1 | 125.5 | 74.4 | 1489 | 15.14 |
| 2 | Description | 125.5 | 241.6 | 116.1 | 2318 | 23.57 |
| 3 | Quantity | 241.6 | 311.7 | 70.1 | 1403 | 14.27 |
| 4 | PRICE | 311.7 | 390.3 | 78.6 | 1577 | 16.04 |
| 5 | VALUE | 390.3 | 457.8 | 67.5 | 1345 | 13.68 |
| 6 | Gross | 457.8 | 542.7 | 84.9 | 1701 | 17.30 |

Row boundaries (pt from page top):

| Row | top | bottom | height |
|---|---|---|---|
| Header | 358.2 | 401.6 | 43.4 (`trHeight` min 34.05) |
| Items body | 401.6 | 630.0 | 228.4 (`trHeight` min 219.05) |
| TOTAL AMOUNT | 630.0 | 653.5 | 23.5 |
| AMOUNT PAID | 653.5 | 677.2 | 23.7 |
| BALANCE DUE | 677.2 | 700.7 | 23.5 |

**Totals rows merge cells**: the label cell is `gridSpan=4` (columns 1–4, 51.1 → 390.3 pt),
right-aligned; the amount cell is `gridSpan=2` (columns 5–6, 390.3 → 542.7 pt), centred.
Confirmed by line detection — no vertical rules exist inside the totals band except at
x = 51.1, 390.3 and 542.7.

Header labels verbatim: `Part Number`, `Description`, `Quantity`, `PRICE`, `VALUE`, `Gross`
(mixed casing is intentional and is reproduced exactly).

Each amount cell contains a literal `£` in the template.

### Footer
| Element | left | top | right | bottom |
|---|---|---|---|---|
| Safety notice | 57.8 | 716.1 | 536.9 | 725.4 |
| Promo line 1 | 63.1 | 743.2 | 532.4 | 752.5 |
| Promo line 2 (`London`) | 279.3 | 755.4 | 316.2 | 762.9 |
| Address | 66.7 | 781.1 | 528.3 | 789.5 |

Verbatim footer text (reproduced unchanged):

1. `Where applicable, please check wheel nut or bolt torque after 30 miles or 30 minutes.`
2. `Follow us on Facebook & Instagram for Exclusive Promotions and Offers 24/7 Tyre Help Across London`
3. `Mobile Tyre Champions Ltd. Flat 2, Allderman House, 78A Grosvenor Road, Aldershot, Hempshire GU11 3HY`

## 5. Company details present in the template

| Field | Value in template |
|---|---|
| Company registration | 17121937 |
| Invoice number | #1020 |
| Date | 10/08/2026 (DD/MM/YYYY) |
| Account name | MOBILE TYRE CHAMPIONS |
| Sort code | 60-01-08 |
| Account number | 42606519 |
| Phone | 0207 101 3856 |
| Web | www.mobiletyrechampions.com |
| **E-mail** | **info@mobiletyrechampions.com** |

> The brief's Section B did not list an e-mail field, but the template has one. It is
> included in company settings and on the rendered invoice.

The template's own invoice number is **#1020**, which independently confirms the brief's
requirement that the first number the application issues is **#1021** and that the counter
should be seeded at **1020**.

## 6. Editable vs fixed fields

**Editable per invoice:** invoice number (auto), invoice date, registration number, vehicle
model, colour, customer name, customer address, every item row (part number, description,
quantity, price), amount paid.

**Fixed (company settings, snapshotted onto each finalised invoice):** company registration,
account name, sort code, account number, phone, web, e-mail, logo, watermark, footer lines.

**Never editable:** the six column headings, the three totals labels, the footer wording,
the page geometry.

## 7. Financial columns — unresolved

The template shows both `VALUE` and `Gross` but every cell is empty, so the document itself
defines no relationship between them. No historical completed MTC invoice was supplied or
found on this machine. See `docs/OPEN-QUESTIONS.md` item 1 — this is the one business rule
that must be confirmed before finalisation is enabled in production.
