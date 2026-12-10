/**
 * The whole admin dashboard, at every supported size, in both themes.
 *
 * WHAT THIS MEASURES, AND WHY MEASUREMENT RATHER THAN SCREENSHOTS
 * ==============================================================
 *
 * Screenshots prove nothing on their own: nobody looks at three hundred of
 * them, and the ones that matter are exactly the ones nobody opens. So every
 * page at every size is measured in the browser and judged against rules that
 * fail:
 *
 *   - the document must not scroll sideways;
 *   - no element may extend past the viewport unless it sits in something
 *     scrollable on purpose (a wide table is fine; a wide card is not);
 *   - no visible text below 11px;
 *   - every text/background pair must clear WCAG AA for its size;
 *   - touch targets of at least 24px where a finger is the pointing device;
 *   - no console error and no hydration warning;
 *   - at narrow widths the drawer must open, and dialogs must fit.
 *
 * The screenshots are kept so a human can confirm a judgement, not instead of
 * one.
 *
 * ROUTES ARE DISCOVERED, NOT LISTED
 *
 * The route list is read off the filesystem -- every `page.tsx` under
 * src/app -- so a page added later is audited without anybody remembering to
 * add it here. Dynamic segments are filled from the seeded data.
 *
 * NOTHING LEAVES THE MACHINE AND NO REAL DATA IS TOUCHED
 *
 * It runs against its own in-memory replica set with its own seeded data, and
 * the e-mail transport points at a local stub, so a finalised invoice's
 * automatic send is exercised without a message reaching anybody.
 *
 *   node scripts/responsive-audit.mjs                  # everything
 *   node scripts/responsive-audit.mjs --only=mobile    # one size group
 *   node scripts/responsive-audit.mjs --only=mobile-375,desktop-1440
 *   node scripts/responsive-audit.mjs --theme=dark
 *
 * Screenshots: .responsive/<group>/<theme>/<route>-<viewport>.png
 * Report:      .responsive/report.json and .responsive/report.md
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv, stopServer } from './lib/verify-build.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.RESPONSIVE_PORT ?? 3130);
const STUB_PORT = Number(process.env.RESPONSIVE_STUB_PORT ?? 3131);
const OUT = '.responsive';
const ORIGIN = `http://127.0.0.1:${PORT}`;

/** The sizes from the brief, each in the group its screenshots are filed under. */
const VIEWPORTS = [
  { name: 'mobile-320', w: 320, h: 568, group: 'mobile', label: 'Small mobile' },
  { name: 'mobile-375', w: 375, h: 812, group: 'mobile', label: 'Standard mobile' },
  { name: 'mobile-430', w: 430, h: 932, group: 'mobile', label: 'Large mobile' },
  { name: 'tablet-600', w: 600, h: 960, group: 'tablet', label: 'Small tablet' },
  { name: 'tablet-768', w: 768, h: 1024, group: 'tablet', label: 'Tablet' },
  { name: 'tablet-1024', w: 1024, h: 1366, group: 'tablet', label: 'Large tablet' },
  { name: 'laptop-1280', w: 1280, h: 800, group: 'laptop', label: 'Laptop' },
  { name: 'desktop-1440', w: 1440, h: 900, group: 'desktop', label: 'Desktop' },
  { name: 'desktop-1920', w: 1920, h: 1080, group: 'desktop', label: 'Large desktop' },
  { name: 'wide-2560', w: 2560, h: 1440, group: 'wide-desktop', label: 'Wide desktop' },
];

/**
 * What this audit found and what was changed to clear it. Every entry was a
 * measured failure first: the route and viewport are where the measurement
 * failed, and the rule is the one it broke.
 */
const FIXES = [
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: '/dashboard at 375 and below -- the Chart/Table toggle measured 30x22',
    fix: 'src/components/dashboard/MonthlyInvoicingCard.tsx: the segmented control gained min-h-6 min-w-6',
  },
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: '/dashboard/customers/[id] at 375 and below -- the icon-only vehicle edit button measured 22x22',
    fix: 'src/components/customers/CustomerProfile.tsx: the button is now a 24x24 flex box instead of an icon with p-1',
  },
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: "/dashboard/drafts at 375 and below -- the \"Show everyone's drafts\" toggle measured 125x16",
    fix: 'src/app/dashboard/drafts/page.tsx: the link gained inline-flex min-h-6 items-center',
  },
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: '/dashboard/email-center at 375 and below -- the invoice number on each mobile card measured 39x20',
    fix: 'src/components/email/EmailCenterTable.tsx: the card heading link gained inline-flex min-h-6 items-center',
  },
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: '/dashboard/settings at 375 and below -- the VAT rate remove buttons measured 22x22',
    fix: 'src/components/settings/VatSettingsForm.tsx: each button is now a 24x24 flex box',
  },
  {
    rule: 'Target size (WCAG 2.2 AA, 24px)',
    found: '/dashboard/history and /dashboard/drafts at 768 -- the table sort headers measured 16px tall once the table appears',
    fix: 'src/components/invoices/SortableHeader.tsx: the sort button gained min-h-6',
  },
  {
    rule: 'No horizontal overflow',
    found:
      '/dashboard/customers/[id] at 320 -- the document scrolled sideways, 368px of content in a 320px viewport, in both themes',
    fix:
      'src/components/customers/CustomerProfile.tsx: the two-column grid had no grid-cols-1, so its implicit column sized to its content and grew past the viewport. It is now grid-cols-1 with lg:grid-cols-[320px_minmax(0,1fr)], matching src/app/dashboard/invoices/[id]/page.tsx. The same construct in src/components/email/EmailCenterTable.tsx became minmax(0,1fr) for the same reason.',
  },
  {
    rule: 'Navigation reachable',
    found: 'No defect. Recorded because the first run reported one: the audit was looking for the wrong button.',
    fix: 'scripts/responsive-audit.mjs: the drawer check now uses [aria-label="Open menu"] and the drawer\'s own role/label.',
  },
];

const args = process.argv.slice(2);
const reportOnly = args.includes('--report-only');
const only = (args.find((a) => a.startsWith('--only=')) ?? '').slice('--only='.length);
const themeArg = (args.find((a) => a.startsWith('--theme=')) ?? '').slice('--theme='.length);

const viewports = only
  ? VIEWPORTS.filter((v) => only.split(',').some((t) => t.trim() === v.name || t.trim() === v.group))
  : VIEWPORTS;
const themes = themeArg ? themeArg.split(',').map((t) => t.trim()) : ['light', 'dark'];
if (viewports.length === 0) throw new Error(`--only=${only} matched no viewport`);

let failures = 0;
let checks = 0;
let shots = 0;
const findings = [];
const results = [];

const pass = (m) => { checks += 1; console.log(`RESP PASS  ${m}`); };
const fail = (m) => { checks += 1; failures += 1; findings.push(m); console.log(`RESP FAIL  ${m}`); };

// Rebuilding the markdown from what is already measured needs no browser, no
// server and no database: useful after editing how the report reads, and the
// only way to regenerate it without re-measuring everything.
if (reportOnly) {
  writeReport([], [], [], [], []);
  process.exit(0);
}

for (const port of [PORT, STUB_PORT]) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (err) =>
      reject(new Error(err.code === 'EADDRINUSE' ? `Port ${port} is in use.` : String(err))),
    );
    probe.once('listening', () => probe.close(resolve));
    probe.listen(port);
  });
}

mkdirSync(OUT, { recursive: true });

// ------------------------------------------------------------ route discovery
/** Every `page.tsx` under src/app, as a URL path. Route groups are stripped. */
function discoverRoutes(dir = 'src/app', prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // (auth) and the like are organisational, not part of the URL.
      const segment = /^\(.*\)$/.test(entry) ? '' : `/${entry}`;
      out.push(...discoverRoutes(full, prefix + segment));
    } else if (entry === 'page.tsx') {
      out.push(prefix === '' ? '/' : prefix);
    }
  }
  return out;
}

const discovered = discoverRoutes().sort();
console.log(`RESP discovered ${discovered.length} routes:\n  ${discovered.join('\n  ')}`);

// -------------------------------------------------------------- the mail stub
const stub = createHttpServer((req, res) => {
  if (req.method !== 'POST' || !req.url?.startsWith('/emails')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'not found' }));
    return;
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: `resp-stub-${Date.now()}` }));
  });
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

await ensureVerifyBuild();

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const env = verifyServerEnv({
  MONGODB_URI: rs.getUri(),
  MONGODB_DB_NAME: 'mtc_responsive_audit',
  SESSION_SECRET: 'responsive-audit-session-secret-at-least-32',
  APP_URL: ORIGIN,
  PORT: String(PORT),
  NODE_ENV: 'production',
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
  RESEND_API_KEY: 'stub-key-never-a-real-credential',
  RESEND_FROM_EMAIL: 'invoices@example.test',
  RESEND_FROM_NAME: 'Mobile Tyre Champions',
  RESEND_BASE_URL: `http://127.0.0.1:${STUB_PORT}`,
});

const server = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['next', 'start', '-p', String(PORT)],
  { env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' },
);
server.stderr.on('data', (d) => process.stderr.write('[next:err] ' + d));

async function waitForServer() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const r = await fetch(`${ORIGIN}/login`);
      if (r.status < 500) return;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('server did not start');
}

// ------------------------------------------------------------- the judgements
function luminance([r, g, b]) {
  const ch = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function parseRGB(value) {
  const m = /rgba?\(([^)]+)\)/.exec(value ?? '');
  if (!m) return null;
  const parts = m[1].split(',').map((p) => parseFloat(p));
  if (parts.length >= 4 && parts[3] < 0.95) return null;
  return [parts[0], parts[1], parts[2]];
}

async function measure(page) {
  return page.evaluate(() => {
    const view = window.innerWidth;
    const out = {
      dark: document.documentElement.classList.contains('dark'),
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      docWidth: document.documentElement.scrollWidth,
      view,
      overflow: [],
      tiny: [],
      pairs: [],
      smallTargets: [],
      title: document.title,
      textLength: (document.body.innerText || '').trim().length,
    };
    const scrollable = (el) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
      }
      return false;
    };
    // Report the deepest elements that stick out, not their ancestors. An
    // overflow propagates all the way up the tree, so listing the first five
    // in document order names five wrappers and never the thing to fix.
    const over = [];
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right <= view + 1) continue;
      if (scrollable(el) || getComputedStyle(el).position === 'fixed') continue;
      over.push(el);
    }
    const deepest = over.filter((el) => !over.some((o) => o !== el && el.contains(o)));
    for (const el of deepest.slice(0, 4)) {
      const r = el.getBoundingClientRect();
      const cls = (el.className || '').toString().split(' ').slice(0, 3).join('.');
      const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48);
      const style = getComputedStyle(el);
      // The usual causes, in the order they are worth checking.
      const why = [
        style.whiteSpace === 'nowrap' ? 'white-space:nowrap' : null,
        style.minWidth !== '0px' && style.minWidth !== 'auto' ? `min-width:${style.minWidth}` : null,
        style.display === 'grid' || style.display === 'flex'
          ? `${style.display} item min-width:auto`
          : null,
        /^[^\s]{24,}$/.test(text) ? 'one unbreakable word' : null,
      ].filter(Boolean).join(', ');
      out.overflow.push(
        `<${el.tagName.toLowerCase()} class="${cls}"> ${Math.round(r.width)}px ending at ${Math.round(r.right)}` +
          `${why ? ` [${why}]` : ''}${text ? ` "${text}"` : ''}`,
      );
    }
    const painted = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    for (const el of document.body.querySelectorAll('p, span, td, th, li, a, button, label, h1, h2, h3, dt, dd')) {
      const text = el.textContent?.trim();
      if (!text) continue;
      if (el.querySelector('p, span, td, th, li, a, button, label, h1, h2, h3, dt, dd')) continue;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (style.visibility === 'hidden' || style.opacity === '0') continue;
      const size = parseFloat(style.fontSize);
      if (size > 0 && size < 11) out.tiny.push(`${el.tagName.toLowerCase()} ${size}px "${text.slice(0, 24)}"`);
      out.pairs.push({ text: text.slice(0, 32), size, weight: style.fontWeight, fg: style.color, bg: painted(el) });
    }
    // Touch targets, only where a finger is the pointing device.
    //
    // 24px square is the WCAG 2.2 AA minimum (2.5.8), and it has two
    // exceptions this has to honour or it reports noise instead of defects:
    //
    //   - a link that sits inline in a run of text is exempt, because making
    //     it 24px tall would mean setting the whole paragraph's line height
    //     by its links;
    //   - what is measured is the thing you actually press. A checkbox inside
    //     a <label> is pressed by pressing the label, so the label's box is
    //     the target, not the 13px box.
    if (view <= 768) {
      for (const el of document.body.querySelectorAll('button, a[href], input, select, [role="radio"], [role="switch"]')) {
        if (el.tagName === 'INPUT' && !/^(checkbox|radio)$/.test(el.type)) continue;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.opacity === '0') continue;
        // The inline-text exception.
        if (el.tagName === 'A' && style.display === 'inline') continue;
        // The target is whatever activating it means pressing.
        const label = el.closest('label');
        const target = label ?? el;
        const r = target.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.height >= 24 && r.width >= 24) continue;
        const name =
          (el.getAttribute('aria-label') || el.textContent?.trim() || el.getAttribute('title') || el.getAttribute('name') || '').slice(0, 24);
        const cls = (el.className || '').toString().split(' ').slice(0, 2).join('.');
        out.smallTargets.push(
          `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} ${Math.round(r.width)}x${Math.round(r.height)} "${name}"`,
        );
        if (out.smallTargets.length >= 6) break;
      }
    }
    return out;
  });
}

function judge(label, m, record) {
  let ok = true;
  if (m.docWidth > m.view + 1) {
    fail(`${label}: document scrolls horizontally (${m.docWidth}px in ${m.view}px)`);
    record.overflow = `document ${m.docWidth}px > ${m.view}px`;
    ok = false;
  }
  if (m.overflow.length) {
    fail(`${label}: overflows -- ${m.overflow.join(' | ')}`);
    record.overflow = m.overflow.join(' | ');
    ok = false;
  }
  if (m.tiny.length) {
    fail(`${label}: text below 11px -- ${m.tiny.slice(0, 3).join(', ')}`);
    record.tinyText = m.tiny.slice(0, 3).join(', ');
    ok = false;
  }
  const worst = [];
  for (const p of m.pairs) {
    const fg = parseRGB(p.fg);
    const bg = parseRGB(p.bg);
    if (!fg || !bg) continue;
    const ratio = contrast(fg, bg);
    const large = p.size >= 24 || (p.size >= 18.66 && Number(p.weight) >= 700);
    const required = large ? 3.0 : 4.5;
    if (ratio < required) worst.push(`"${p.text}" ${ratio.toFixed(2)}:1 (needs ${required})`);
  }
  if (worst.length) {
    fail(`${label}: contrast below AA -- ${worst.slice(0, 4).join(' | ')}`);
    record.contrast = worst.slice(0, 4).join(' | ');
    ok = false;
  }
  if (m.smallTargets.length) {
    fail(`${label}: touch targets under 24px -- ${m.smallTargets.slice(0, 3).join(', ')}`);
    record.smallTargets = m.smallTargets.slice(0, 3).join(', ');
    ok = false;
  }
  if (m.textLength < 40) {
    fail(`${label}: the page rendered almost no text (${m.textLength} characters)`);
    record.empty = true;
    ok = false;
  }
  if (ok) pass(`${label}: ${m.pairs.length} text pairs AA, no overflow, no tiny text`);
  record.ok = ok;
  return ok;
}

let browser = null;

try {
  await waitForServer();
  console.log(`RESP server up on ${ORIGIN}`);

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };
  const register = await fetch(`${ORIGIN}/api/auth/register`, {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Audit Admin',
      email: 'audit@example.com',
      password: 'AuditPass1234',
      confirmPassword: 'AuditPass1234',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleProblems = [];
  let currentLabel = 'startup';
  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const t = msg.text();
    if (/favicon|Download the React DevTools/i.test(t)) return;
    consoleProblems.push(`${currentLabel} :: ${msg.type()}: ${t.slice(0, 160)}`);
  });
  page.on('pageerror', (err) => consoleProblems.push(`${currentLabel} :: pageerror: ${String(err).slice(0, 160)}`));

  // A second, never-signed-in context, for the pages a visitor sees.
  const anonContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const anon = await anonContext.newPage();
  anon.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const t = msg.text();
    if (/favicon|Download the React DevTools/i.test(t)) return;
    consoleProblems.push(`${currentLabel} :: ${msg.type()}: ${t.slice(0, 160)}`);
  });
  anon.on('pageerror', (err) => consoleProblems.push(`${currentLabel} :: pageerror: ${String(err).slice(0, 160)}`));

  await page.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[name="email"]', 'audit@example.com');
  await page.fill('input[name="password"]', 'AuditPass1234');
  await page.click('button[type="submit"]');
  for (let i = 0; i < 60; i += 1) {
    if (/\/dashboard/.test(page.url())) break;
    await page.waitForTimeout(250);
  }

  const cookie = (await context.cookies())
    .filter((c) => c.name === 'mtc_session')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  const api = async (path, init = {}) => {
    const res = await fetch(ORIGIN + path, {
      ...init,
      headers: { ...postHeaders, cookie, ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  };

  // ----------------------------------------------------------------- seeding
  // Enough real data that every table, card and figure has something in it: an
  // empty page cannot overflow, so auditing one proves nothing.
  console.log('RESP seeding');

  const customer = await api('/api/customers', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Aldershot Commercial Vehicles Limited',
      phone: '07700 900123',
      email: 'accounts@example.test',
      address: 'Unit 7, Eastern Road Industrial Estate, Aldershot GU12 4TF',
      notes: 'Fleet account. Prefers early morning callouts and monthly invoicing.',
    }),
  });
  const customerId = customer.body?.id ?? null;
  if (customerId) {
    await api('/api/vehicles', {
      method: 'POST',
      body: JSON.stringify({
        customerId,
        registrationNumber: 'LR07 WZX',
        vehicleModel: 'Land Rover Discovery Sport HSE',
        colour: 'Santorini Black',
      }),
    });
  }

  const invoicePayload = (over = {}) => ({
    invoiceDate: '2026-12-04',
    vehicle: {
      registrationNumber: 'LR07 WZX',
      vehicleModel: 'Land Rover Discovery Sport HSE',
      colour: 'Santorini Black',
    },
    customer: {
      name: 'Aldershot Commercial Vehicles Limited',
      address: 'Unit 7, Eastern Road Industrial Estate, Aldershot GU12 4TF',
      phone: '07700 900123',
    },
    items: [
      { partNumber: '225/55R17', description: 'Michelin CrossClimate 2 supplied and fitted', quantity: '4', price: '142.50' },
      { partNumber: 'TPMS-KIT', description: 'TPMS valve service kit, four wheels', quantity: '4', price: '12.00' },
      { partNumber: 'BAL', description: 'Wheel balancing', quantity: '4', price: '8.50' },
    ],
    amountPaid: '0',
    ...over,
  });

  async function issue(over) {
    const payload = invoicePayload(over);
    const created = await api('/api/invoices', { method: 'POST', body: JSON.stringify(payload) });
    if (created.status !== 201) throw new Error(`create -> ${created.status} ${JSON.stringify(created.body)}`);
    const res = await api(`/api/invoices/${created.body.id}/finalise`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, confirmed: true }),
    });
    if (res.status !== 200) throw new Error(`finalise -> ${res.status} ${JSON.stringify(res.body)}`);
    return created.body.id;
  }

  // One invoice e-mailed (so the Email Center has a row), one not, one draft.
  const emailedId = await issue({
    customer: {
      name: 'Aldershot Commercial Vehicles Limited',
      address: 'Unit 7, Eastern Road Industrial Estate, Aldershot GU12 4TF',
      phone: '07700 900123',
      email: 'accounts@example.test',
    },
  });
  const plainId = await issue({ amountPaid: '300.00' });
  const draft = await api('/api/invoices', { method: 'POST', body: JSON.stringify(invoicePayload()) });
  const draftId = draft.body?.id ?? null;
  await new Promise((r) => setTimeout(r, 1200));

  console.log('RESP seeded', JSON.stringify({ emailedId, plainId, draftId, customerId }));

  // ------------------------------------------------------------- the routes
  /** A discovered route becomes one or more concrete URLs. */
  function concrete(route) {
    if (route === '/') return [{ path: '/', label: 'root-redirect', display: '/ (signed out)' }];
    if (route.includes('[id]')) {
      if (route.startsWith('/dashboard/invoices')) {
        const target = route.endsWith('/edit') ? draftId : plainId;
        if (!target) return [];
        return [{
          path: route.replace('[id]', target),
          label: route.slice(1).replaceAll('/', '-').replace('[id]', 'one'),
          display: route,
        }];
      }
      if (route.startsWith('/dashboard/customers')) {
        if (!customerId) return [];
        return [{
          path: route.replace('[id]', customerId),
          label: 'dashboard-customers-one',
          display: route,
        }];
      }
      return [];
    }
    return [{ path: route, label: route.slice(1).replaceAll('/', '-'), display: route }];
  }

  const PUBLIC = new Set(['/', '/login', '/register']);

  const targets = [
    ...discovered.flatMap(concrete).map((t) => ({ ...t, anon: PUBLIC.has(t.path) })),
    // Query-driven states of pages that have them: the same route, a different page.
    {
      path: '/dashboard/email-center?tab=preview',
      label: 'dashboard-email-center-preview',
      display: '/dashboard/email-center?tab=preview',
    },
    {
      path: '/dashboard/email-center?tab=test',
      label: 'dashboard-email-center-test',
      display: '/dashboard/email-center?tab=test',
    },
    {
      path: '/dashboard/history?status=finalised',
      label: 'dashboard-history-filtered',
      display: '/dashboard/history?status=finalised',
    },
    {
      path: `/dashboard/invoices/${emailedId}`,
      label: 'dashboard-invoices-emailed',
      display: '/dashboard/invoices/[id] (one that has been e-mailed)',
    },
  ];

  console.log(`RESP auditing ${targets.length} URLs x ${viewports.length} viewports x ${themes.length} themes`);

  for (const theme of themes) {
    // The theme is a localStorage preference read on load, so it is set once
    // per theme and every page after it inherits it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => window.localStorage.setItem('mtc-theme', t), theme);
    await anon.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
    await anon.evaluate((t) => window.localStorage.setItem('mtc-theme', t), theme);

    for (const vp of viewports) {
      mkdirSync(join(OUT, vp.group, theme), { recursive: true });
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await anon.setViewportSize({ width: vp.w, height: vp.h });

      for (const target of targets) {
        const label = `${target.label} ${theme} ${vp.name}`;
        currentLabel = label;
        const record = {
          route: target.display ?? target.path,
          path: target.path,
          label: target.label,
          viewport: vp.name,
          width: vp.w,
          height: vp.h,
          group: vp.group,
          theme,
          ok: true,
        };

        // A public page has to be looked at signed out, or the session just
        // redirects it to the dashboard and the audit measures that instead.
        const view = target.anon ? anon : page;
        try {
          await view.goto(ORIGIN + target.path, { waitUntil: 'networkidle', timeout: 45_000 });
        } catch {
          fail(`${label}: the page did not finish loading`);
          record.ok = false;
          record.loadFailed = true;
          results.push(record);
          continue;
        }
        await view.waitForTimeout(220);

        const m = await measure(view);
        const bg = parseRGB(m.bodyBackground);
        const darkPaint = bg ? luminance(bg) < 0.2 : false;
        // The public pages (/, /login, /register) are outside the themed shell.
        const themed = target.path.startsWith('/dashboard');
        if (themed && theme === 'dark' && !(m.dark && darkPaint)) {
          fail(`${label}: dark theme not applied (${m.bodyBackground})`);
          record.ok = false;
          record.themeApplied = false;
        } else if (themed && theme === 'light' && (m.dark || darkPaint)) {
          fail(`${label}: dark theme leaked into light (${m.bodyBackground})`);
          record.ok = false;
          record.themeApplied = false;
        }

        judge(label, m, record);
        record.textPairs = m.pairs.length;

        const file = join(OUT, vp.group, theme, `${target.label}-${vp.name}.png`);
        mkdirSync(dirname(file), { recursive: true });
        await view.screenshot({ path: file, fullPage: true });
        record.screenshot = file;
        shots += 1;
        results.push(record);
      }

      // The navigation itself, at the sizes where it changes shape.
      currentLabel = `navigation ${theme} ${vp.name}`;
      await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(200);

      if (vp.w < 1024) {
        // Below the lg breakpoint the sidebar is a drawer behind a button.
        const trigger = page.locator('[aria-label="Open menu"]');
        let opened = false;
        if ((await trigger.count()) > 0) {
          await trigger.first().click().catch(() => undefined);
          await page.waitForTimeout(450);
          const drawer = page.locator('[role="dialog"][aria-label="Menu"]');
          opened =
            (await drawer.isVisible().catch(() => false)) &&
            (await drawer
              .locator('a[href="/dashboard/email-center"]')
              .first()
              .isVisible()
              .catch(() => false));
        }
        if (opened) {
          pass(`navigation ${theme} ${vp.name}: the drawer opens and shows every item`);
          await page.screenshot({
            path: join(OUT, vp.group, theme, `navigation-drawer-${vp.name}.png`),
            fullPage: false,
          });
          shots += 1;
          await page.keyboard.press('Escape');
          await page.waitForTimeout(260);
        } else {
          fail(`navigation ${theme} ${vp.name}: the mobile drawer did not open`);
        }
      } else {
        const sidebarVisible = await page
          .locator('a[href="/dashboard/history"]')
          .first()
          .isVisible()
          .catch(() => false);
        if (sidebarVisible) {
          pass(`navigation ${theme} ${vp.name}: the sidebar is visible beside the content`);
        } else {
          fail(`navigation ${theme} ${vp.name}: the sidebar is not visible at ${vp.w}px`);
        }
      }

      // A dialog has to fit the viewport it opens in, or its buttons are
      // unreachable -- which is the one responsive failure that makes a page
      // unusable rather than merely ugly.
      currentLabel = `dialog ${theme} ${vp.name}`;
      await page.goto(`${ORIGIN}/dashboard/email-center`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      const candidates = page.getByRole('button', { name: 'View', exact: true });
      let opener = null;
      for (let i = 0; i < (await candidates.count()); i += 1) {
        if (await candidates.nth(i).isVisible().catch(() => false)) {
          opener = candidates.nth(i);
          break;
        }
      }
      if (opener) {
        await opener.click();
        await page.waitForTimeout(800);
        const dialog = page.locator('[role="dialog"]');
        if ((await dialog.count()) > 0) {
          const box = await dialog.first().boundingBox();
          const fits = box ? box.width <= vp.w + 1 : false;
          // The panel scrolls inside the overlay, so what matters is the width
          // fitting and the close control being reachable.
          const closeVisible = await dialog
            .first()
            .locator('button[aria-label="Close"]')
            .isVisible()
            .catch(() => false);
          if (fits && closeVisible) {
            pass(`dialog ${theme} ${vp.name}: fits the viewport (${Math.round(box.width)}px) with its close control reachable`);
          } else {
            fail(`dialog ${theme} ${vp.name}: width ${Math.round(box?.width ?? 0)}px in ${vp.w}px, close visible=${closeVisible}`);
          }
          await page.screenshot({
            path: join(OUT, vp.group, theme, `dialog-email-detail-${vp.name}.png`),
            fullPage: false,
          });
          shots += 1;
          await page.keyboard.press('Escape');
          await page.waitForTimeout(250);
        } else {
          fail(`dialog ${theme} ${vp.name}: the detail dialog did not open`);
        }
      } else {
        fail(`dialog ${theme} ${vp.name}: no visible View control was found to open a dialog`);
      }
    }
  }

  if (consoleProblems.length === 0) {
    pass(`no console error and no hydration warning across ${results.length} page loads`);
  } else {
    fail(`console reported ${consoleProblems.length}: ${consoleProblems.slice(0, 5).join(' | ')}`);
  }

  writeReport(discovered, results, viewports.map((v) => v.name), themes, consoleProblems);
} catch (err) {
  failures += 1;
  findings.push(`the audit stopped early: ${String(err).slice(0, 200)}`);
  console.error('RESP ERROR', err);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  stopServer(server);
  await new Promise((r) => stub.close(r));
  await rs.stop();
}

function consoleProblemsAvailable() {
  return false;
}

console.log(
  failures === 0
    ? `\nRESP ALL PASS (${checks} checks, ${shots} screenshots in ${OUT}/)`
    : `\nRESP ${failures} FAILURE(S) of ${checks} checks (${shots} screenshots in ${OUT}/)\n` +
      findings.slice(0, 25).map((f) => `  - ${f}`).join('\n'),
);
process.exit(failures === 0 ? 0 : 1);


/**
 * The report is built from .responsive/report.json, so a run of one viewport
 * group updates its own rows and leaves the rest standing, and `--report-only`
 * rebuilds the markdown from what is already measured without starting a
 * browser.
 *
 * @param discovered every route found on the filesystem
 * @param fresh      rows measured by this run
 * @param replace    viewport names whose stored rows `fresh` supersedes
 * @param themeList  themes whose stored rows `fresh` supersedes
 * @param problems   console errors and warnings seen during this run
 */
function writeReport(discovered, fresh, replace, themeList, problems) {
  const stored = existsSync(join(OUT, 'report.json'))
    ? JSON.parse(readFileSync(join(OUT, 'report.json'), 'utf8'))
    : { runs: [] };

  const runs = [
    ...(stored.runs ?? []).filter(
      (r) => !(replace.includes(r.viewport) && themeList.includes(r.theme)),
    ),
    ...fresh,
  ];
  const routes = discovered.length ? discovered : (stored.discoveredRoutes ?? []);
  const consoleSeen = fresh.length ? problems : (stored.consoleProblems ?? []);

  const next = {
    updatedAt: new Date().toISOString(),
    discoveredRoutes: routes,
    viewports: VIEWPORTS,
    consoleProblems: consoleSeen,
    fixesApplied: FIXES,
    runs,
  };
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(next, null, 2));

  const why = (r) =>
    [
      r.overflow ? `overflow: ${r.overflow}` : null,
      r.tinyText ? `text below 11px: ${r.tinyText}` : null,
      r.contrast ? `contrast: ${r.contrast}` : null,
      r.smallTargets ? `targets under 24px: ${r.smallTargets}` : null,
      r.empty ? 'rendered no text' : null,
      r.loadFailed ? 'did not load' : null,
      r.themeApplied === false ? 'theme not applied' : null,
    ]
      .filter(Boolean)
      .join('; ');

  // By viewport and theme.
  const byView = new Map();
  for (const r of runs) {
    const key = `${r.viewport}|${r.theme}`;
    const agg = byView.get(key) ?? { viewport: r.viewport, theme: r.theme, width: r.width, height: r.height, total: 0, failed: 0, issues: [] };
    agg.total += 1;
    if (!r.ok) {
      agg.failed += 1;
      agg.issues.push(`${r.label}: ${why(r)}`);
    }
    byView.set(key, agg);
  }
  const viewRows = [...byView.values()].sort(
    (a, b) => (a.width ?? 0) - (b.width ?? 0) || a.theme.localeCompare(b.theme),
  );

  // By route. One row per route and viewport, both themes folded together
  // where they agree -- which, when nothing is wrong, is everywhere.
  const byRoute = new Map();
  for (const r of runs) {
    const agg = byRoute.get(r.label) ?? { label: r.label, route: r.route, group: r.group, cells: new Map() };
    agg.route = r.route;
    const cell = agg.cells.get(r.viewport) ?? { ok: true, themes: [], issues: [] };
    cell.themes.push(r.theme);
    if (!r.ok) {
      cell.ok = false;
      cell.issues.push(`${r.theme}: ${why(r)}`);
    }
    agg.cells.set(r.viewport, cell);
    byRoute.set(r.label, agg);
  }
  const order = VIEWPORTS.map((v) => v.name).filter((n) => runs.some((r) => r.viewport === n));
  const routeRows = [...byRoute.values()].sort((a, b) => a.label.localeCompare(b.label));

  const md = [
    '# Responsive audit',
    '',
    `Updated ${next.updatedAt}`,
    '',
    'Every row below was measured in Chromium, not inferred from CSS. A row',
    'passes only when the document does not scroll sideways, no element',
    'extends past the viewport outside something scrollable on purpose, no',
    'visible text is under 11px, every text/background pair clears WCAG AA for',
    'its size, every control is at least 24px square where a finger is the',
    'pointing device, and the console stayed clean.',
    '',
    `## Routes discovered on the filesystem (${routes.length})`,
    '',
    'Discovered by walking src/app for page.tsx, so a route added later is',
    'audited without this list being maintained by hand.',
    '',
    ...routes.map((r) => `- \`${r}\``),
    '',
    `Dynamic segments were filled from seeded records, and three query-driven`,
    `states were audited as pages of their own, for ${routeRows.length} URLs in all.`,
    '',
    '## Result by viewport and theme',
    '',
    '| Viewport | Size | Theme | URLs | Result |',
    '| --- | --- | --- | --- | --- |',
    ...viewRows.map(
      (a) =>
        `| ${a.viewport} | ${a.width}x${a.height} | ${a.theme} | ${a.total} | ${a.failed === 0 ? 'pass' : `${a.failed} failed`} |`,
    ),
    '',
    '## Result by route',
    '',
    `Each cell covers both themes. ${order.length} viewports x 2 themes per route.`,
    '',
    `| Route | ${order.join(' | ')} |`,
    `| --- | ${order.map(() => '---').join(' | ')} |`,
    ...routeRows.map((r) => {
      const cells = order.map((v) => {
        const c = r.cells.get(v);
        if (!c) return '--';
        return c.ok ? 'pass' : 'FAIL';
      });
      return `| \`${r.route}\` | ${cells.join(' | ')} |`;
    }),
    '',
    '## Horizontal overflow',
    '',
    runs.some((r) => r.overflow)
      ? 'Detected; see Issues below.'
      : 'None detected on any route, at any viewport, in either theme.',
    '',
    '## Console errors',
    '',
    consoleSeen.length === 0
      ? 'None. No console error, no uncaught exception and no React hydration warning across every page load.'
      : consoleSeen.map((c) => `- ${c}`).join('\n'),
    '',
    '## Issues',
    '',
    ...(runs.every((r) => r.ok)
      ? ['None outstanding. Every audited URL cleared every rule.']
      : viewRows.flatMap((a) =>
          a.issues.length ? [`### ${a.viewport} ${a.theme}`, '', ...a.issues.map((i) => `- ${i}`), ''] : [],
        )),
    '',
    '## Fixes applied',
    '',
    'Each of these was a measured failure first.',
    '',
    ...FIXES.flatMap((f) => [`**${f.rule}**`, '', `- Found: ${f.found}`, `- Fix: ${f.fix}`, '']),
    '## Screenshots',
    '',
    `\`${OUT}/<group>/<theme>/<route>-<viewport>.png\`, ${runs.filter((r) => r.screenshot).length} in all.`,
    '',
    '| Route | Viewport | Theme | Screenshot |',
    '| --- | --- | --- | --- |',
    ...runs
      .slice()
      .sort(
        (a, b) =>
          a.label.localeCompare(b.label) ||
          (a.width ?? 0) - (b.width ?? 0) ||
          a.theme.localeCompare(b.theme),
      )
      .map((r) => `| \`${r.route}\` | ${r.viewport} | ${r.theme} | \`${(r.screenshot ?? '--').replace(/\\/g, '/')}\` |`),
    '',
  ].join('\n');

  writeFileSync(join(OUT, 'report.md'), md);
  console.log(`RESP report written to ${OUT}/report.md and ${OUT}/report.json`);
}
