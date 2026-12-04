# Open questions — MTC Invoice Generator

Five things could not be settled from the supplied material. Item 1 has since been
**answered by the business and is closed**; four remain. Each is listed with what
was found, what the application does in the meantime, and exactly what is needed
to close it.

Nothing here is guesswork dressed up as a decision: where the answer changes money
or law, the application refuses to proceed rather than inventing a rule.

---

## 1. How does the Gross column relate to the VALUE column? **(CLOSED)**

**Status:** **answered by Mobile Tyre Champions Ltd., 3 December 2026. Finalisation
is enabled.**

**The confirmed rule:**

- Gross = VALUE.
- No additional VAT is applicable.
- Each line item's Gross equals its VALUE.
- The invoice total is the sum of the Gross column.
- Amount due = total amount − amount paid.

That is `gross-equals-value`, which was already the configured rule, so **no
figure changed anywhere**: the confirmation lifted the finalisation block and
nothing else. The engine version stays at 1 because no arithmetic changed, which
keeps every stored figure reproducible from the rule and version recorded on it.

Recorded in MongoDB on the company-settings document as
`calculationRuleConfirmed: true`, with `calculationRuleConfirmedBy` and
`calculationRuleConfirmedAt`, plus a `settings.calculation-rule-confirm` entry in
the audit trail. `DEFAULT_CALCULATION_CONFIG.ruleConfirmed` in
`src/features/calculations/engine.ts` is now `true`, so a fresh installation
starts with the confirmed rule rather than blocking on the same answer.

The gate itself is unchanged and still works: an installation whose settings say
the rule is unconfirmed still cannot issue invoices, and an employee still cannot
confirm it. Both are covered by tests.

The original reasoning is kept below, because it is the record of how the question
was framed and why no rule was invented.

---

**What the template shows.** `INVOICE MTC 1 (1) 5.docx` has six columns:
Part Number, Description, Quantity, Price, VALUE, Gross. Every data cell is blank.
The totals block reads TOTAL AMOUNT, AMOUNT PAID, BALANCE DUE. The document
therefore shows the two columns exist but says nothing about how they relate.

No completed historical MTC invoice was supplied, and none was found on this
machine.

**What is not in doubt.** `VALUE = quantity × price`. That is universal in trade
invoicing and the application treats it as settled.

**What is in doubt.** Whether `Gross` repeats VALUE, adds VAT to it, or follows
some other convention.

**Evidence that points to "Gross = VALUE".** The template footer carries a company
registration number (17121937) but **no VAT registration number**. A UK
VAT-registered business must show its VAT number on every invoice it issues
(VAT Regulations 1995, reg. 14). The absence of one on the company's own
invoice template is a strong signal that Mobile Tyre Champions Ltd. was not
VAT registered when the template was made. This is evidence, not proof — the
template may simply be out of date.

**What the application does.** `src/features/calculations/engine.ts` defines three
named, versioned rules:

| Rule id | Behaviour |
| --- | --- |
| `gross-equals-value` | Gross repeats the line VALUE. Default. |
| `gross-is-value-plus-vat` | Gross is VALUE plus VAT at the configured rate. |
| `gross-entered-manually` | VALUE is calculated; the employee types Gross per line. |

The default is `gross-equals-value`. While `ruleConfirmed` is false (as it was
until the business confirmed the rule):

- invoices can be created, edited and saved as drafts;
- **finalisation is refused** by `finaliseInvoice()` — server-side, not just in the UI;
- the dashboard and the invoice editor both show why.

Every finalised invoice stores the rule id and the engine version it was
calculated with, so a later change to the configuration cannot retroactively
alter a document that has already been sent to a customer.

**How it was closed.** The business stated the rule directly (see the top of this
item), which settles it without needing a sample invoice. A superadmin can change
and re-confirm it at any time in Settings; the same action is available
out-of-band as `npm run confirm:rule -- --rule <id> --by <email>`, which writes the
same audit entry.

**If MTC ever becomes VAT registered**, this must be revisited: the rule would
change to `gross-is-value-plus-vat`, and the template would also need a VAT
registration number added, which it does not currently carry. Invoices already
issued keep their own rule and figures.

---

## 2. Century Gothic cannot be shipped to the server

**Status:** handled, but the client should know.

The template is set in **Century Gothic**, a Monotype typeface bundled with
Windows and Microsoft Office. Its licence does not permit redistribution to a
Linux web server, so it cannot simply be copied into the deployment.

**What the application does.** The font stack is:

```
'Century Gothic', 'URW Gothic', 'Avant Garde', 'Century Gothic Std', sans-serif
```

**URW Gothic** is bundled with the application (AGPL with the standard font
exception, which does permit redistribution) and embedded as a base64
`@font-face`. It is a metric clone of ITC Avant Garde Gothic, the typeface
Century Gothic itself derives from, so the two set almost identically.

Consequences:

- On a machine that has Century Gothic licensed — any Windows PC in the office —
  the real font is used.
- On the server, URW Gothic is used, and PDF output is therefore deterministic
  rather than dependent on what happens to be installed.

The measured difference is small but not zero: the cap-height ratio is 0.1669 for
Century Gothic against 0.1613 for URW Gothic, which the renderer compensates for
per font.

**To close it.** Either accept URW Gothic for server-rendered PDFs, or buy a
Monotype web/server licence for Century Gothic and drop the file in
`public/fonts/`. The latter is a licence purchase, not a code change.

---

## 3. "Hempshire" in the footer address

**Status:** reproduced verbatim, awaiting confirmation.

The template's footer address line reads:

> Mobile Tyre Champions Ltd. Flat 2, Allderman House, 78A Grosvenor Road,
> Aldershot, **Hempshire** GU11 3HY

Aldershot and the postcode GU11 3HY are both in **Hampshire**. "Hempshire" is
almost certainly a typing error in the original document.

The brief said not to change the invoice design, so the text is reproduced
**exactly as supplied**, including the spelling. It is not silently corrected
anywhere in the codebase.

It is editable: Settings → Company information → Address line. Changing it there
affects new invoices only; invoices already finalised keep their own snapshot.

**To close it.** One-line confirmation from MTC, then a superadmin edits the field.

---

## 4. MongoDB Atlas credentials were exposed in a committed file

**Status:** needs action before deployment.

The working connection string supplied with the project — a `mongodb+srv://`
URI carrying a username and password for the Atlas cluster — was sitting in
**`.env.example`**, which is a template file intended to be committed
to source control.

**What has been done.**

- `.env.example` now contains placeholders only and is safe to commit.
- The working credential has been moved to `.env.local`, which `.gitignore`
  excludes.

**What still needs doing, by the client or whoever owns the Atlas project.**

1. **Rotate the password** for that Atlas database user. (The account and
   cluster are deliberately not named here: this file is public.) Any
   credential that has been in a committed file, pasted into a chat, or shared by
   e-mail should be treated as known to others.
2. Give the rotated user access to the **`mtc_invoice_generator` database only** —
   not to the Strapi or CRM databases. The brief forbids this application
   touching either, and database-level scoping makes that a guarantee rather than
   a convention.
3. Restrict the Atlas **IP access list** to the deployment's egress addresses.
4. Put the production value in the hosting platform's environment-variable store.
   It must never be committed.

Until step 1 is done, treat the current database as compromised.

---

## 5. The display name drops "Ltd."; the footer keeps it

**Status:** implemented as asked, with one deliberate exception. Needs a yes or no.

The instruction was that the company name must read exactly
**Mobile Tyre Champions**. That is now the stored display name
(`companySettings.companyName`), and it is what the application shows and what
is stamped onto each invoice as it is issued.

**The one place that still reads "Ltd." is the footer address line:**

> **Mobile Tyre Champions Ltd.** Flat 2, Allderman House, 78A Grosvenor Road,
> Aldershot, Hempshire GU11 3HY

That was not an oversight. A private limited company must disclose its full
registered name on its business documents, invoices included — Companies Act 2006
s.82 and the Company, Limited Liability Partnership and Business (Names and
Trading Disclosures) Regulations 2015. The footer line is the only place on the
invoice carrying that disclosure, so removing "Ltd." from it would remove the
disclosure altogether, which is a different change from renaming a label.

The brief also said not to change registered business information without
approval, which points the same way.

**What this means in practice.** The invoice shows the trading name at the top
and the registered name in the footer. That is the normal arrangement for a
company that trades under a shortened name, and nothing about it is unusual to a
customer.

**To close it.** Either confirm the footer keeps the registered name — no change
needed, and nothing further to do — or confirm in writing that it should read
"Mobile Tyre Champions" too, in which case a superadmin edits
Settings → Company information → Address line. Invoices already issued keep their
own snapshot either way and are not rewritten.

**Not affected by any of this:** the registered number (17121937), the bank
details, the telephone number and the address, none of which have been touched.

---

## 6. Cloudinary against the real service **(MOSTLY CLOSED)**

**Status: the integration has now been verified against the live account.**
`npm run verify:cloudinary` uploaded a test PDF through the production code
path, read it back, confirmed the privacy property, and deleted it again:
**23/23 checks passed** on 4 December 2026. The three things a mocked test could
not establish are all confirmed:

1. `resource_type: 'raw'` with `type: 'authenticated'` is accepted for a PDF, and
   the unsigned delivery URL returns **HTTP 401** rather than the file.
2. `utils.private_download_url` fetches the stored bytes back **byte for byte** —
   the MD5 of what came back equals the MD5 of what was sent, so Cloudinary is
   not re-encoding the document.
3. The returned `etag` **is** the MD5 of the stored bytes, so the upload path's
   integrity check compares the right things.

The test created two assets, confirmed both via the Admin API, and deleted both;
a follow-up Admin API call confirmed each was gone. The folder held no
pre-existing assets, and the script only ever deletes ids it generated itself.

**What is still not verified.** Two things, both deliberately left alone:

- **The full in-app flow against the live account**: finalising a real invoice so
  that its PDF is uploaded, then downloading it through
  `/api/invoices/[id]/pdf`. Not done because finalising permanently consumes an
  invoice number and creates an issued financial document, which needs approval.
  Every step of that flow is covered by `tests/pdf-storage.test.ts` against the
  SDK double, and the SDK calls underneath it are now known to work.
- **Vercel**: the deployed environment has never generated or stored a PDF,
  because it still has no `MONGODB_URI`.

**To close it fully.** Approve one test invoice with made-up customer details on
the live configuration, issue it, download it, and confirm the asset under
`mobiletyrechampions/invoices/`. Then void it — voiding keeps the record and the
document, which is the correct way to retire an invoice that was issued.

---

## 7. The new template numbers an invoice #122601, the application #1023

The supplied `INVOICE MTC 3rd Dec 2.0.docx` carries:

    INVOICE NUMBER: #122601
    DATE: 03/12/2026

Six digits. Every earlier specification, the existing records and the live
counter use four — the next number to be issued here is #1024, following on from
the last paper invoice at #1020.

**What was done:** nothing. The four-digit sequence is unchanged, because
changing the shape of an invoice number is not a formatting choice: it is the
reference the business, its customers and its accountant use to find a document,
and renumbering a live sequence creates two series that look alike.

**What is needed:** confirmation of one of these.

- #122601 is a one-off example someone typed into the template. Nothing to do.
- The business wants a new format, e.g. year and month plus a counter (1226-01).
  That is a change to `InvoiceCounter` and to `pdfFilename`, and it needs a
  decision about what happens to #1021–#1023, which are already issued.

Until then the application keeps allocating #1024, #1025, and so on.

---

## Where these are referenced in the code

- `src/features/calculations/engine.ts` — item 1, the three rules and the default.
- `src/features/invoice/service.ts` — item 1, the finalisation block.
- `src/features/invoice/template-geometry.ts` — item 2, the font stack and metrics.
- `src/models/CompanySettings.ts` — items 3 and 5, with a comment at each field.
- `src/app/dashboard/page.tsx` — item 1, the warning banner.
- `scripts/set-company-name.ts` — item 5; it changes the display name only and
  reports what it deliberately left alone.
- `docs/TEMPLATE-AUDIT.md` — items 1–3, with the measurements behind them.
- `src/lib/cloudinary.ts` — item 6, with the access and resource-type reasoning.
- `src/features/invoice/pdf-compress.ts` — item 6, with the measured figures.
- `tests/pdf-storage.test.ts` — item 6; it states at the top what the double
  cannot establish.
- `src/models/InvoiceCounter.ts` — item 7, the seed and the four-digit sequence.
