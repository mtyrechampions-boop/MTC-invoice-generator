# MTC Invoice Generator

A standalone invoicing application for **Mobile Tyre Champions Ltd.** It replaces
the manual Microsoft Word process: an employee signs in, fills in the invoice,
the figures calculate themselves, and finalising it allocates a permanent invoice
number, renders an A4 PDF that matches the original template, and stores both for
good.

It is self-contained. It does not touch the MTC public website, the Strapi CMS or
the CRM database.

---

## What it does

- **Private sign-in.** No public registration. The first administrator account is
  created once, at `/register`, which is open only while the installation has no
  accounts and closes permanently -- atomically, in the database -- as soon as one
  exists. Every account after that is created by an administrator.
- **Two roles.** Administrators manage accounts, company settings and the audit
  trail; employees raise and issue invoices. Every check is server-side.
- **Live dashboard** aggregated in MongoDB and refreshed every 30 seconds: issued
  invoices, invoiced, paid and outstanding totals, payment-state and draft counts,
  12 months of monthly totals, recent invoices and recent activity.
- **Light and dark themes**, chosen per person and remembered, or left to follow
  the operating system. The theme is applied before the first paint, so there is
  no flash of the wrong one, and it covers every page -- including native
  controls, the charts and the status colours.
- **Create and edit invoices**, with a dynamic line-item table (add, remove,
  edit, reorder) and server-calculated figures.
- **Live preview** rendered by the same React component that produces the PDF, so
  what is approved on screen is what is issued.
- **Drafts** that can be saved and come back to, with no invoice number and no PDF.
- **Finalise** to allocate the next number atomically, snapshot the company
  details onto the invoice, render the PDF and store it in GridFS.
- **Permanent history** with search, status, payment and date filters, and
  pagination.
- **Authenticated PDF downloads.** Stored PDFs have no public URL.
- **Void and reissue**, never edit or delete. A finalised invoice is immutable.
- **Duplicate** any invoice into a fresh draft.
- **Audit trail** of every sign-in, invoice action, settings change and download.

Invoices are issued as **DD-MM-YY-SEQUENCE** — `15-12-26-1035` for the 1035th
invoice, issued on 15 December 2026. The date is the day the number was
allocated, in the business’s own time zone (Europe/London), and is fixed at
that moment: editing, reopening, voiding or reprinting an invoice never changes
its number.

The sequence behind it is the original global counter, unchanged. It starts at
**1021** (seeded at 1020) and is incremented atomically, so numbers are
sequential, never reused and never duplicated even under concurrent
finalisation. It is **not** reset daily, monthly or yearly: the date is a label
on a single continuous sequence, not a per-day counter.

Invoices issued before this format existed keep their original numbers and are
still shown as **#1024**. Nothing is renamed, migrated or backfilled.

---

## The calculation rule

**Confirmed by the business on 3 December 2026: Gross = VALUE, with no additional
VAT applicable.** Each line's Gross equals its VALUE, the invoice total is the sum
of the Gross column, and the amount due is the total minus the amount paid. That
is the `gross-equals-value` rule, and finalisation is enabled.

The supplied Word template shows both columns but leaves every cell blank, so the
application never inferred the relationship: finalisation was blocked until the
business stated it. Three named, versioned rules remain implemented and
selectable in Settings, and every invoice records the rule and engine version it
was calculated with, so changing the configuration can never alter a document
already sent to a customer.

Confirming is normally done in Settings. The same action is available out-of-band,
with the same audit entry:

```bash
npm run confirm:rule -- --rule gross-equals-value --by you@example.com
```

See **[docs/OPEN-QUESTIONS.md](docs/OPEN-QUESTIONS.md)**: item 1 is now closed;
the Century Gothic licence, the "Hempshire" spelling in the footer and the
MongoDB credential that needs rotating are still open.

---

## Running it locally

### Requirements

- Node.js 20 or newer
- A MongoDB connection string (Atlas, or a local server)
- Chromium for PDF rendering: `npx playwright install chromium`

### Setup

```bash
npm install
npx playwright install chromium

cp .env.example .env.local      # then fill in the real values
```

`.env.local` is gitignored. Fill in at least:

| Variable | What it is |
| --- | --- |
| `MONGODB_URI` | Connection string, without a database name |
| `MONGODB_DB_NAME` | `mtc_invoice_generator` |
| `SESSION_SECRET` | 32+ random characters; rotating it signs everyone out |
| `APP_URL` | Public base URL; also the fallback host for the same-origin check |

Optional, and only needed if invoice PDFs should go to Cloudinary as well as the
database:

| Variable | What it is |
| --- | --- |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary account name |
| `CLOUDINARY_API_KEY` | API key |
| `CLOUDINARY_API_SECRET` | API secret; signs every upload and delete |

Leave all three blank and PDFs are stored in the database only. Nothing breaks,
and each invoice records that Cloudinary was not configured.

There is deliberately **no** `SETUP_TOKEN`, `BOOTSTRAP_SECRET` or equivalent, and
nothing is exposed through a `NEXT_PUBLIC_` variable.

Generate the secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### Start it

```bash
npm run dev
```

That starts a throwaway MongoDB in memory and runs the development server
against it. Nothing reaches Atlas, no credential is involved, and the database
is discarded when you stop the server with Ctrl+C. It is empty on every start,
so the first run goes through `/register` to create the first administrator —
the same first-run flow the deployment used once.

If port 3000 is taken the server does **not** quietly move to another port: it
stops and names the process holding it, because a stale server at
`localhost:3000` is far more confusing than a refusal.

To run against a configured database instead — your own development database,
never the deployment's — use `npm run dev:configured`. That is the plain
`next dev`, and it must satisfy the check described under **Local development**
in `.env.example` before it will connect.

On the first connection the console prints a banner. No connection string and no
credential ever appears in it, and it is printed once per process, not per request:

```
========================================
MTC INVOICE GENERATOR
MongoDB Status: CONNECTED
Database: mtc_invoice_generator_dev
========================================
```

or, if it cannot connect:

```
========================================
MTC INVOICE GENERATOR
MongoDB Status: CONNECTION FAILED
Reason: Unable to connect to MongoDB Atlas.
Detail: <the driver's own message>
Database: mtc_invoice_generator
========================================
```

Losing and regaining the connection is logged the same way, as
`MongoDB Status: DISCONNECTED` and `MongoDB Status: RECONNECTED`.

### Create the first administrator

Either visit `http://localhost:3000/register` -- no token is required, and the page
only exists while the installation has no accounts -- or:

```bash
npm run seed:admin -- --email you@example.com --name "Your Name"
```

Both refuse to run once any account exists. To recover a locked-out
administrator:

```bash
npm run seed:admin -- --reset-password --email you@example.com
```

---

## Checks

```bash
npm run typecheck          # tsc --noEmit
npm run test               # 458 tests against a real in-process MongoDB replica set
npm run verify             # both of the above
npm run build              # production build (declines while a dev server is open)
npm run verify:template    # pixel-diff the rendered invoice against the Word original
npm run verify:layout      # render every awkward invoice and check nothing is clipped
npm run render:sample      # write a worked invoice to PNG and PDF, to look at
npm run verify:responsive  # measure every page in Chromium at nine widths
npm run verify:dashboard   # measure and photograph the dashboard in both themes
node scripts/smoke.mjs     # start the built app end to end and exercise it
```

`.next` belongs to `next dev`. A `next build` empties that directory and writes
fresh chunk names into it; the dev server is never told, so it goes on serving
markup that points at chunks which no longer exist. The browser 404s them and
webpack throws `Cannot read properties of undefined (reading 'call')` from
`options.factory`, having been asked for a module factory that the missing chunks
never registered. A refresh does not cure it.

Every verification script therefore builds into `.next-verify` instead, and
`npm run build` — whose output has to land in `.next`, because that is what
`npm run start` and Vercel read — declines to build at all while a server is
reading that directory, naming the processes rather than killing them. To build
anyway without disturbing the server, give it a directory of its own:
`NEXT_DIST_DIR=.next-verify npm run build`. `npm run verify:css` reproduces the
fault and proves the separation.

Read-only reports and one-off maintenance, all against the configured database:

```bash
npm run verify:db                  # record counts and the figures the dashboard shows
npm run snapshot:invoices          # fingerprint every invoice, to prove none changed
npm run check:draft -- <invoiceId> # walk the draft-editor route's guards for one record
npm run verify:cloudinary          # upload, read back and delete a test PDF on the live account
npm run confirm:rule -- --rule gross-equals-value --by <email>
npm run set:company-name -- --name "Mobile Tyre Champions"
```

`npm run test` starts a single-node MongoDB replica set in-process, so
transactions behave as they do on Atlas, and drives the real route handlers —
including their permission checks — rather than a reimplementation of them.

`npm run verify:template` renders the invoice at 300 dpi and compares it with a
committed rasterisation of the original Word document. It reports an **8.46 %
pixel difference**, and all of it is deliberate: the current template no longer
reproduces the Word original. It numbers its item rows, writes its labels out in
full, prints the pound sign on item figures, pitches the letterhead evenly so
that a VAT-registered business's tenth line does not print over the items table,
and lets the two ruled boxes grow to hold a long customer name or address. Every
departure is listed in `docs/TEMPLATE-AUDIT.md` section 8. The check still
measures the **pre-VAT** template faithfully, which is the one an already-issued
invoice re-renders through, and is otherwise a record of how far the current
template has moved.

`npm run verify:layout` is the check for the current template. It renders
thirteen invoices — a minimal one, the worked example, the widest figures the
columns can hold, an absurdly long customer and vehicle, a word longer than its
column, two / five / ten items with and without wrapping descriptions, a
three-page one, and one issued under the pre-VAT rule — in both of the faces the
document can be set in, and asserts in a real browser that no text is clipped by
a box, no two blocks are printed over each other, no row overflows the items
area and the table never reaches the footer. Last run: **26/26 cases clean**.

`npm run verify:cloudinary` is the one check that talks to a third party. It
builds a one-page test PDF, uploads it through the same function a finalised
invoice uses, reads it back and compares the MD5, confirms the unsigned public
URL returns 401 rather than the file, then deletes it and confirms it is gone. It
creates no invoice and touches no database. It prints no credential and no signed
URL, and it will only delete a public id it generated itself. Last run:
**23/23 passed**.

`npm run verify:responsive` starts the built application against a throwaway
in-memory database, drives Chromium through a real sign-in, and loads every page
at **320, 375, 430, 768, 1024, 1280, 1440, 1920 and 2560 px**. At each width it
fails if the document scrolls horizontally, if any element sticks out past the
viewport, if the navigation is unreachable, or if any text drops below 11 px. It
writes screenshots to `.responsive/` so the layout can be looked at as well as
measured. It currently reports **101 measurements, all passing**.

This is deliberately a measurement rather than a code review: whether a page is
responsive is not something that can be established by reading Tailwind classes,
and the two layout bugs it found (the A4 preview and the 840 px item table each
stretching their column) both type-checked and built cleanly.

`npm run verify:dashboard` is the same idea applied to the theme and to the
figures. It seeds a realistic set of invoices in a throwaway database, then for
every signed-in page, in **both themes**, at **1440, 820 and 390 px**, it checks
that the theme actually applied (the class, the `color-scheme`, and the painted
background), that nothing overflows, that no text drops below 11 px, and that
**every foreground/background pair clears WCAG AA contrast** -- around 130 text
pairs on the dashboard alone. It then compares the four KPI tiles and the status
legend against what `/api/dashboard` actually returned, to the penny; drives the
period filter; switches the chart to its table view and checks the numbers
match; opens and closes the mobile drawer; forces a failed refresh to prove the
dashboard keeps its last figures and says so; and holds the page request open to
photograph the real loading skeleton. Screenshots go to `.dashboard-shots/`. It
currently reports **112 checks, all passing, 50 screenshots**.

Three defects in the redesign were found this way rather than by eye: a 10 px
sidebar label, white-on-blue at 3.25:1 on the active navigation item in the dark
theme, and an amber that was legible as a donut arc but not as badge text at
3.64:1. The last of those is why the status tokens are split three ways -- a
mark, an ink and a fill -- in `globals.css`.

To regenerate the reference image (needs Windows and Word):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/make-reference.ps1
```

---

## How it is put together

```
src/
  app/
    (auth)/login, (auth)/register       Sign-in and first-run registration
    dashboard/                          Everything behind the session gate
      /, invoices/new,
      invoices/[id], invoices/[id]/edit,
      history, drafts, settings,
      settings/password, users
    middleware.ts                       Preliminary redirects only, never a control
    api/                                Route handlers; each re-checks permissions
    favicon.ico, icon.png,              The browser icons, by Next file convention,
    apple-icon.png                      so no metadata declares them. Generated from
                                        public/assets/mtc-logo.png (162x162): the ICO
                                        carries 16, 32 and 48. Regenerate with sharp
                                        from that same file if the mark ever changes.
  components/                           UI primitives, invoice table, editor, preview
    ui/index.tsx                        Client primitives ('use client')
    ui/variants.ts                      Style variants - NOT a client module, so a
                                        Server Component can call them
    theme/ThemeProvider.tsx             Holds the theme, keeps <html> in step
    theme/ThemeToggle.tsx               The switch, and the light/dark/system menu
    dashboard/DashboardLive.tsx         Polling, state, and the page's composition
    dashboard/DashboardHeader.tsx       Greeting, next number, action, period
    dashboard/FinancialStatCard.tsx     One KPI tile
    dashboard/DashboardDateFilter.tsx   The period segmented control
    dashboard/MonthlyInvoicingCard.tsx  The bar chart and its table view
    dashboard/InvoiceStatusCard.tsx     The donut and its legend
    dashboard/charts.tsx                Hand-drawn SVG; every colour a token
  features/
    calculations/engine.ts              THE ONLY place money arithmetic happens
    invoice/
      template-geometry.ts              Measurements taken off the Word original
      InvoiceDocument.tsx               The single invoice template
      pagination.ts                     Deterministic page splitting
      render-html.tsx                   Template -> standalone HTML with assets inlined
      service.ts                        Drafts, numbering, finalisation, void, duplicate
      queries.ts                        History filters and dashboard aggregation
  lib/
    auth.ts        Sessions, password hashing, login rate limiting
    permissions.ts Server-side authorisation
    db.ts          Connection, indexes, the status banners
    registration.ts Whether first-run registration is still open
    request-headers.ts Names shared with the edge middleware
    gridfs.ts      PDF storage
    pdf.tsx        Chromium rendering
    money.ts       Decimal arithmetic, pence
    theme.ts       Theme names and the inline no-flash boot script
    validation.ts  Zod schemas - the request boundary
    api.ts         Route wrapper and safe error mapping
docs/
  TEMPLATE-AUDIT.md    Every measurement, with how it was taken
  OPEN-QUESTIONS.md    The four things that need a decision
scripts/
  seed-admin.ts            First administrator / password recovery
  dashboard-shots.mjs      Theme, contrast and KPI verification + screenshots
  verify-template.ts       Pixel-diff harness
  make-reference.ps1       Regenerate the Word reference image
  smoke.mjs                End-to-end run of the built application
  responsive.mjs           Nine-width layout measurement in Chromium
  verify-db.ts             Read-only report on the configured database
  snapshot-invoices.ts     Fingerprint every invoice, to prove none changed
  check-draft-route.ts     Walk the draft-editor guards for one invoice id
  confirm-calculation-rule.ts  Record the business's confirmation of the rule
  set-company-name.ts      Change the display name only
```

### Decisions worth knowing

**One template, two outputs.** `InvoiceDocument.tsx` is rendered to the screen by
the preview and to HTML by the PDF path. There is no second layout to drift out
of step. Assets are inlined as data URIs, so rendering makes no network request
and does not depend on a session, DNS, or the app being mid-deploy.

**Money is integer pence, everywhere.** `decimal.js` with `ROUND_HALF_UP` does the
arithmetic; each line is rounded once, and the totals are summed from the already
rounded line figures, so the printed column always adds up to the printed total.

**Numbers are allocated at finalisation, never before.** A draft has no number.
Allocation is a single atomic `$inc` on a seeded counter document, with a unique
partial index on the collection as the backstop. If PDF rendering fails, the
invoice returns to draft and the allocated number is spent — gaps are acceptable,
duplicates are not.

**Finalised invoices are immutable.** They carry their own snapshot of the company
details, so a later change in Settings cannot alter a document already sent to a
customer. The correction path is void and reissue.

**Sessions are opaque tokens.** 32 random bytes in the cookie; only
`SHA-256(SESSION_SECRET + token)` is stored. Sessions are revocable server-side
and are revoked immediately on deactivation, role change or password reset.

**Authorisation is server-side.** Every route handler and every protected page
calls a permission guard. Hiding a button is presentation, not access control.

**The company display name and the legal name are two different things.**
Settings holds `companyName` as **Mobile Tyre Champions**, which is what the
application shows and what is stamped onto each invoice as it is issued. The
footer line keeps the full registered name, **Mobile Tyre Champions Ltd.**,
because a limited company must disclose its registered name on its business
documents (Companies Act 2006 s.82 and the Company, Limited Liability Partnership
and Business (Names and Trading Disclosures) Regulations 2015). Changing the
display name does not touch the footer, the registration number, the bank
details or the telephone number, and it never rewrites an invoice that has
already been issued: those carry their own snapshot.

**The dashboard is responsive by layout, not by duplication.** One sidebar
component renders in a fixed column from `lg` up and inside a drawer below it.
Wide tables render as a table from `md` up and as a stack of cards below it,
from the same array and the same handlers. Two layouts of the same data, never
two copies of it.

**Both charts are hand-drawn SVG.** The dashboard needs exactly two shapes, a
grouped bar chart and a donut, so there is no charting library: no dependency, no
bundle, and no defaults to fight. Every figure they plot is also present as text
in a legend or a table, so the charts are a summary rather than the only way to
read the data -- and every colour in them is a theme token, so a chart is never
a navy smudge on a near-black card.

**One component, two themes -- never two components.** `globals.css` holds one
set of semantic tokens with two sets of values, and every component reads the
token. There is no light variant and dark variant of anything to drift apart.
The payment states carry three values each rather than one (`--status-part`,
`--status-part-ink`, `--status-part-soft`) because a colour that reads as amber
in a 16 px donut arc is measurably too light to be legible as 12 px text.

**The theme is on `<html>` before the first paint.** A small inline script in
the root layout reads the stored choice and sets the class synchronously; the
React provider adopts whatever it decided. A provider that applied the theme in
an effect would paint the light theme first and correct it after -- the white
flash. `scripts/dashboard-shots.mjs` asserts the class is present at document
commit, so that cannot regress silently. The invoice document itself is **not**
themed: it is white paper with black ink in both, because that is what comes out
of the printer.

**An issued PDF is stored twice, and never regenerated.** Cloudinary is the
primary store; GridFS, in the same database as the invoice, is the second copy.
That is not a legacy path being wound down. An invoice is a financial record a
business must be able to produce for years, and making that depend on one
third-party account — one expired card, one deleted asset — is a poor trade
against two copies of a 260 KB file. Downloads try Cloudinary first and fall back
to the database, which is also why invoices issued before Cloudinary existed need
no migration. Opening or downloading an invoice never re-renders it: a document
that has been sent to a customer is fixed, and regenerating it risks handing out
a second, subtly different copy under the same number.

The browser is never given a storage URL of any kind. Uploads use
`type: 'authenticated'`, so a bare Cloudinary link will not serve an invoice, and
the download route fetches the bytes server-side and streams them through the
existing session and permission checks. Public ids are built server-side from the
invoice number and id — never from anything a client sent — and both the upload
and the delete path refuse any id that does not match
`mobiletyrechampions/invoices/invoice-<number>-<id>`, so a bug upstream cannot
become "delete an arbitrary asset from the account".

Nothing is recorded against an invoice until the upload is confirmed, byte count
and MD5 included; if saving the invoice fails afterwards, the uploaded asset is
deleted again and a failure to delete it is written to the audit trail. A
regenerated PDF gets its own asset rather than overwriting the old one, so the
copy a customer may already hold survives.

**PDF compression is about one per cent, and says so.** The pass is pdf-lib
folding cross-reference tables and object headers into compressed object
streams — lossless, structural, and measured at **0.96 %** on a real issued
invoice (260,767 → 258,253 bytes). Ghostscript is the usual answer and is not
available: Vercel has no system packages, and a Ghostscript build would not fit
beside the 75 MB Chromium pack.

One per cent is all there is to take. Chromium already emits a well-compressed
file: every stream is Flate-encoded, the three embedded typefaces are subset, and
183 KB of the 261 KB is the watermark image, already near the limit of a lossless
encoder. Reclaiming materially more would mean rasterising the page or
downsampling the watermark — which is 1562 px across, displayed at 374.75 pt,
i.e. exactly 300 dpi — and neither is acceptable on a document that gets printed
and posted. The one real saving left is in the source asset rather than the PDF:
the watermark is RGBA and every pixel is fully opaque, so a quarter of the image
is an alpha channel carrying no information. Fixing that changes what the
renderer is fed, so it belongs in its own change with a template
re-verification, not buried in a compression routine.

If the result is not smaller, the original is stored and the status records
`no-reduction`; if the pass fails, the original is stored and the status records
`failed`. A compression step that reports success while handing back a larger
file is worse than none, because the number gets believed.

**NoSQL injection is closed off at the boundary.** Every request body and query
string is parsed by a Zod schema that produces only primitives; filters are built
by our own code from those values, never by spreading a request body. See the
long comment in `src/lib/db.ts` for why the global `sanitizeFilter` setting is
deliberately not used, and `tests/security.test.ts` for the payloads this is
tested against.

---

## Deployment

Not yet deployed, by instruction. Nothing has been pushed, merged, deployed, or
pointed at a DNS record, and no production database has been touched.

When it is time:

1. Rotate the MongoDB credential and scope the database user to
   `mtc_invoice_generator` only (see docs/OPEN-QUESTIONS.md, item 4).
2. Set the environment variables in the hosting platform, never in the repository.
   If PDFs should go to Cloudinary, that includes `CLOUDINARY_CLOUD_NAME`,
   `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`. Without them the
   application still works and stores PDFs in the database only.
3. Make sure Chromium is available to the runtime. PDF rendering needs it, and
   the routes that use it already declare `maxDuration = 120` for a cold start.
4. Visit `/register` once to create the administrator account. Registration then
   closes itself; there is no token to remove.
5. Confirm the calculation rule in Settings. Finalisation stays off until then.
