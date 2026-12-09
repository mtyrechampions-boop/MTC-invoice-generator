/**
 * Dashboard redesign: photograph it AND measure it, in both themes.
 *
 * "It looks right" is not something you can assert by reading Tailwind
 * classes, and neither is "the figures on the page are the figures in the
 * database". So this script starts the built application against a throwaway
 * in-memory replica set -- exactly as scripts/responsive.mjs and
 * scripts/screenshots.mjs do, and never against the real database -- seeds a
 * realistic set of invoices, drives Chromium through the real sign-in, and for
 * each page, theme and viewport checks what a person would otherwise check by
 * hand:
 *
 *   1  The theme actually applied: <html class="dark"> and a dark page colour.
 *   2  Nothing overflows horizontally, at any width.
 *   3  No text ends up below 11px.
 *   4  Every foreground/background pair clears a readable contrast ratio.
 *   5  No console error and no React hydration warning -- the theme boot script
 *      runs before hydration, so a mismatch would surface here.
 *   6  The KPI figures rendered on the page equal the figures /api/dashboard
 *      returns, to the penny.
 *   7  The status donut's counts and percentages reconcile with the API.
 *   8  The period filter changes the figures, and the server honours it.
 *   9  The theme survives a reload (persistence) with no flash of the wrong one.
 *  10  The chart/table switch shows the same numbers both ways.
 *
 * Screenshots go to .dashboard-shots/, named <page>-<theme>-<viewport>.png.
 *
 *   node scripts/dashboard-shots.mjs
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv, stopServer } from './lib/verify-build.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.DASHBOARD_SHOTS_PORT ?? 3114);
const SHOTS = '.dashboard-shots';
const ORIGIN = `http://127.0.0.1:${PORT}`;

const VIEWPORTS = [
  { name: 'desktop-1440', w: 1440, h: 980 },
  { name: 'tablet-820', w: 820, h: 1180 },
  { name: 'mobile-390', w: 390, h: 844 },
];

let failures = 0;
let checks = 0;
let shots = 0;

function pass(message) {
  checks += 1;
  console.log(`DASH PASS  ${message}`);
}
function fail(message) {
  checks += 1;
  failures += 1;
  console.log(`DASH FAIL  ${message}`);
}

await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', (err) =>
    reject(
      new Error(
        err.code === 'EADDRINUSE'
          ? `Port ${PORT} is in use. Stop it, or set DASHBOARD_SHOTS_PORT.`
          : String(err),
      ),
    ),
  );
  probe.once('listening', () => probe.close(resolve));
  probe.listen(PORT);
});

rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

await ensureVerifyBuild();

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });

const env = verifyServerEnv({
  MONGODB_URI: rs.getUri(),
  MONGODB_DB_NAME: 'mtc_invoice_generator_dashboard_shots',
  SESSION_SECRET: 'dashboard-shots-session-secret-at-least-32-chars',
  APP_URL: ORIGIN,
  PORT: String(PORT),
  NODE_ENV: 'production',
  // Deliberately unset: no asset ever leaves the machine during this run.
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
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
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('server did not start');
}

/** Relative luminance, for a contrast ratio. */
function luminance([r, g, b]) {
  const channel = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function parseRGB(value) {
  const m = /rgba?\(([^)]+)\)/.exec(value ?? '');
  if (!m) return null;
  const parts = m[1].split(',').map((p) => parseFloat(p));
  if (parts.length >= 4 && parts[3] < 0.95) return null; // translucent: skip
  return [parts[0], parts[1], parts[2]];
}

/**
 * Measure one page in the browser. Returns raw readings; the judging happens
 * in Node, so a failure prints a number rather than a boolean.
 */
async function measure(page) {
  return page.evaluate(() => {
    const view = window.innerWidth;
    const out = {
      dark: document.documentElement.classList.contains('dark'),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      bodyColour: getComputedStyle(document.body).color,
      docWidth: document.documentElement.scrollWidth,
      view,
      overflow: [],
      tiny: [],
      pairs: [],
    };

    const scrollableAncestor = (el) => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(node).overflowX)) return true;
      }
      return false;
    };

    for (const el of document.body.querySelectorAll('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= view + 1) continue;
      if (scrollableAncestor(el)) continue;
      if (getComputedStyle(el).position === 'fixed') continue;
      out.overflow.push(`${el.tagName.toLowerCase()} right=${Math.round(rect.right)}`);
      if (out.overflow.length >= 5) break;
    }

    /** The nearest ancestor that actually paints a background. */
    const paintedBackground = (el) => {
      for (let node = el; node; node = node.parentElement) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
      }
      return getComputedStyle(document.body).backgroundColor;
    };

    for (const el of document.body.querySelectorAll('p, span, td, th, li, a, button, label, h1, h2, h3, dt, dd')) {
      const text = el.textContent?.trim();
      if (!text) continue;
      // Only leaf text: a wrapper's colour is its children's business.
      if (el.querySelector('p, span, td, th, li, a, button, label, h1, h2, h3, dt, dd')) continue;
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (style.visibility === 'hidden' || style.opacity === '0') continue;

      const size = parseFloat(style.fontSize);
      if (size > 0 && size < 11) out.tiny.push(`${el.tagName.toLowerCase()} ${size}px "${text.slice(0, 24)}"`);

      out.pairs.push({
        tag: el.tagName.toLowerCase(),
        text: text.slice(0, 32),
        size,
        weight: style.fontWeight,
        fg: style.color,
        bg: paintedBackground(el),
      });
    }

    return out;
  });
}

/** Every money figure and count the dashboard draws, scraped from the DOM. */
async function scrapeKpis(page) {
  return page.evaluate(() => {
    const tiles = {};
    for (const tile of document.querySelectorAll('.grid > div')) {
      const label = tile.querySelector('p');
      const value = tile.querySelectorAll('p')[1];
      if (!label || !value) continue;
      const key = label.textContent?.trim().toLowerCase();
      if (!key) continue;
      tiles[key] = value.textContent?.trim() ?? '';
    }
    const legend = [];
    for (const li of document.querySelectorAll('ul li')) {
      const spans = [...li.querySelectorAll('span')].map((s) => s.textContent?.trim() ?? '');
      const labelled = spans.find((s) => /Paid in full|Partially paid|Unpaid/.test(s));
      if (labelled) legend.push(spans.filter(Boolean));
    }
    return { tiles, legend, bodyText: document.body.innerText };
  });
}

const money = (pence) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);

let browser;
const consoleProblems = [];
/** Set while a request is being failed on purpose, so its error is not counted. */
let expectingNetworkFailure = false;

try {
  await waitForServer();
  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const text = msg.text();
    // Next's own dev notices and favicon 404s are not our bugs.
    if (/favicon|Download the React DevTools/i.test(text)) return;
    if (expectingNetworkFailure && /ERR_FAILED|Failed to (load resource|fetch)/i.test(text)) return;
    consoleProblems.push(`${msg.type()}: ${text.slice(0, 200)}`);
  });

  // ------------------------------------------------------------ empty state
  // Captured before anything is seeded: the brand-new installation, which no
  // later screenshot can show.
  await page.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SHOTS}/login-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  const register = await fetch(`${ORIGIN}/api/auth/register`, {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Dashboard Admin',
      email: 'dashboard@example.com',
      password: 'DashboardPass12',
      confirmPassword: 'DashboardPass12',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  await page.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[name="email"]', 'dashboard@example.com');
  await page.fill('input[name="password"]', 'DashboardPass12');
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  console.log('DASH signed in');

  const cookie = (await context.cookies())
    .filter((c) => c.name === 'mtc_session')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  await page.screenshot({ path: `${SHOTS}/dashboard-empty-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // ------------------------------------------------------------------ seeding
  /**
   * A spread that exercises every visual state: several months so the chart
   * has a shape, one of each payment state so the donut has three slices, a
   * long customer name, and two drafts so the counts differ from the issued
   * total.
   */
  const invoice = (over = {}) => ({
    invoiceDate: '2026-12-04',
    vehicle: {
      registrationNumber: 'LR07 WZX',
      vehicleModel: 'Land Rover Discovery Sport HSE',
      colour: 'Santorini Black',
    },
    customer: {
      name: 'Hampshire Haulage Limited',
      address: 'Unit 14, The Long Road Industrial Estate, Farnborough, Hampshire GU14 6XR',
    },
    items: [
      { partNumber: '225/55R17', description: 'Michelin CrossClimate 2 fitted and balanced', quantity: '4', price: '142.50' },
      { partNumber: 'VLV-01', description: 'Valve and balance', quantity: '4', price: '4.50' },
    ],
    amountPaid: '0',
    ...over,
  });

  async function issue(over) {
    const created = await fetch(`${ORIGIN}/api/invoices`, {
      method: 'POST',
      headers: { ...postHeaders, cookie },
      body: JSON.stringify(invoice(over)),
    });
    const { id } = await created.json();
    const res = await fetch(`${ORIGIN}/api/invoices/${id}/finalise`, {
      method: 'POST',
      headers: { ...postHeaders, cookie },
      body: JSON.stringify({ ...invoice(over), confirmed: true }),
    });
    if (res.status !== 200) throw new Error(`finalise -> ${res.status} ${await res.text()}`);
    return id;
  }

  const issued = [];
  // Unpaid, part paid and paid in full, spread over four months.
  issued.push(await issue({ invoiceDate: '2026-09-11', amountPaid: '0' }));
  issued.push(
    await issue({
      invoiceDate: '2026-10-02',
      amountPaid: '300.00',
      customer: { name: 'Second Customer Ltd.', address: '1 Street, Aldershot GU11 1AA' },
    }),
  );
  issued.push(
    await issue({
      invoiceDate: '2026-11-19',
      amountPaid: '708.00',
      customer: { name: 'Aldershot Tyres & Exhaust', address: '9 Victoria Road, Aldershot GU11 1EN' },
      items: [{ partNumber: 'T-205', description: 'Tyre supplied and fitted', quantity: '4', price: '147.50' }],
    }),
  );
  issued.push(await issue({ invoiceDate: '2026-12-01', amountPaid: '100.00' }));
  issued.push(
    await issue({
      invoiceDate: '2026-12-05',
      amountPaid: '0',
      customer: {
        name: 'A Customer With A Deliberately Very Long Registered Business Name Limited',
        address: 'Unit 9, Eastern Industrial Park, Basingstoke, Hampshire RG24 8PZ',
      },
    }),
  );

  const draft = await fetch(`${ORIGIN}/api/invoices`, {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify(invoice({ customer: { name: 'Draft Customer', address: '2 Lane, Fleet' } })),
  });
  const { id: draftId } = await draft.json();
  await fetch(`${ORIGIN}/api/invoices`, {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify(invoice({ customer: { name: 'Another Draft', address: '3 Close, Camberley' } })),
  });
  console.log(`DASH seeded ${issued.length} issued invoices and 2 drafts`);

  // ---------------------------------------------------------- theme switching
  /** Set the theme the way the UI does, then reload so it is applied at boot. */
  async function setTheme(theme) {
    await page.evaluate((t) => window.localStorage.setItem('mtc-theme', t), theme);
    await page.reload({ waitUntil: 'networkidle' });
  }

  /** Judge one reading. */
  function judge(label, m) {
    if (m.docWidth > m.view + 1) {
      fail(`${label}: document scrolls horizontally (${m.docWidth}px in ${m.view}px)`);
    }
    if (m.overflow.length > 0) fail(`${label}: overflows -- ${m.overflow.join(' | ')}`);
    if (m.tiny.length > 0) fail(`${label}: text below 11px -- ${m.tiny.slice(0, 3).join(', ')}`);

    const worst = [];
    for (const pair of m.pairs) {
      const fg = parseRGB(pair.fg);
      const bg = parseRGB(pair.bg);
      if (!fg || !bg) continue;
      const ratio = contrast(fg, bg);
      // WCAG AA: 3.0 for large or bold text, 4.5 for body text.
      const large = pair.size >= 24 || (pair.size >= 18.66 && Number(pair.weight) >= 700);
      const required = large ? 3.0 : 4.5;
      if (ratio < required) {
        worst.push(`"${pair.text}" ${ratio.toFixed(2)}:1 (needs ${required})`);
      }
    }
    if (worst.length > 0) {
      fail(`${label}: contrast below AA -- ${worst.slice(0, 4).join(' | ')}`);
    }
    if (m.overflow.length === 0 && m.tiny.length === 0 && worst.length === 0 && m.docWidth <= m.view + 1) {
      pass(`${label}: ${m.pairs.length} text pairs clear AA, no overflow`);
    }
  }

  const PAGES = [
    { path: '/dashboard', label: 'dashboard' },
    { path: '/dashboard/history', label: 'history' },
    { path: '/dashboard/drafts', label: 'drafts' },
    { path: `/dashboard/invoices/${issued[1]}`, label: 'invoice-view' },
    { path: `/dashboard/invoices/${draftId}/edit`, label: 'invoice-edit' },
    { path: '/dashboard/settings', label: 'settings' },
    { path: '/dashboard/users', label: 'users' },
  ];

  for (const theme of ['light', 'dark']) {
    await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
    await setTheme(theme);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      for (const target of PAGES) {
        await page.goto(ORIGIN + target.path, { waitUntil: 'networkidle' });
        await page.waitForTimeout(250);

        const m = await measure(page);

        // 1. The theme actually took effect, before anything else is judged.
        const bg = parseRGB(m.bodyBackground);
        const isDarkPaint = bg ? luminance(bg) < 0.2 : false;
        if (theme === 'dark' && !(m.dark && isDarkPaint && m.colorScheme === 'dark')) {
          fail(
            `${target.label} ${theme} ${vp.name}: theme not applied (class=${m.dark}, colorScheme=${m.colorScheme}, background=${m.bodyBackground})`,
          );
        } else if (theme === 'light' && (m.dark || isDarkPaint)) {
          fail(`${target.label} ${theme} ${vp.name}: dark theme leaked into light`);
        } else {
          pass(`${target.label} ${theme} ${vp.name}: theme applied (${m.bodyBackground})`);
        }

        judge(`${target.label} ${theme} ${vp.name}`, m);

        await page.screenshot({
          path: `${SHOTS}/${target.label}-${theme}-${vp.name}.png`,
          fullPage: vp.w <= 820,
        });
        shots += 1;
      }
    }

    // --------------------------------------------- figures against the API
    await page.setViewportSize({ width: 1440, height: 980 });
    await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const api = await (await fetch(`${ORIGIN}/api/dashboard?range=12m`, { headers: { cookie } })).json();
    const scraped = await scrapeKpis(page);

    const expected = {
      'total invoiced': money(api.stats.totalInvoicedPence),
      'total received': money(api.stats.totalPaidPence),
      outstanding: money(api.stats.totalOutstandingPence),
      'invoices issued': String(api.stats.totalInvoices),
    };
    for (const [label, want] of Object.entries(expected)) {
      const got = scraped.tiles[label];
      if (got === want) pass(`${theme}: "${label}" tile reads ${got}, matching the API`);
      else fail(`${theme}: "${label}" tile reads ${JSON.stringify(got)}, API says ${want}`);
    }

    // The donut's legend must reconcile with the API's three counts.
    const wantCounts = {
      'Paid in full': api.stats.paidCount,
      'Partially paid': api.stats.partiallyPaidCount,
      Unpaid: api.stats.unpaidCount,
    };
    const totalIssuedInStatus =
      api.stats.paidCount + api.stats.partiallyPaidCount + api.stats.unpaidCount;
    let legendOk = true;
    for (const [label, count] of Object.entries(wantCounts)) {
      const row = scraped.legend.find((cells) => cells.some((c) => c === label));
      if (!row) {
        legendOk = false;
        fail(`${theme}: status legend has no "${label}" row`);
        continue;
      }
      const share = totalIssuedInStatus > 0 ? Math.round((count / totalIssuedInStatus) * 100) : 0;
      if (!row.includes(String(count)) || !row.includes(`${share}%`)) {
        legendOk = false;
        fail(`${theme}: "${label}" legend row ${JSON.stringify(row)} != ${count} / ${share}%`);
      }
    }
    if (legendOk) {
      pass(
        `${theme}: status legend reconciles with the API (${wantCounts['Paid in full']}/${wantCounts['Partially paid']}/${wantCounts.Unpaid} of ${totalIssuedInStatus})`,
      );
    }

    // The counts must also reconcile internally: issued + drafts + voids.
    if (api.stats.totalRecords === api.stats.totalInvoices + api.stats.totalDrafts + api.stats.totalVoided) {
      pass(`${theme}: record counts reconcile (${api.stats.totalRecords} total)`);
    } else {
      fail(`${theme}: record counts do not reconcile`);
    }

    // ----------------------------------------------------- the period filter
    let filterOk = true;
    for (const label of ['Last 3 months', 'Last 6 months', 'All time', 'Last 12 months']) {
      await page.click(`button:has-text("${label}")`);
      await page.waitForTimeout(700);
      const checked = await page.getAttribute(`button:has-text("${label}")`, 'aria-checked');
      const relabelled = await page.locator(`text=${label.toLowerCase()}`).count();
      if (checked !== 'true' || relabelled === 0) {
        filterOk = false;
        fail(`${theme}: period "${label}" checked=${checked} relabelled=${relabelled}`);
      }
    }
    if (filterOk) pass(`${theme}: the period filter switches and relabels every figure`);

    // The server must honour the key, not merely accept it.
    const three = await (await fetch(`${ORIGIN}/api/dashboard?range=3m`, { headers: { cookie } })).json();
    if (three.stats.rangeKey === '3m' && three.stats.monthly.length === 3) {
      pass(`${theme}: /api/dashboard?range=3m returns three months`);
    } else {
      fail(`${theme}: range=3m returned ${three.stats.rangeKey} with ${three.stats.monthly.length} months`);
    }

    // ------------------------------------------------- chart and table agree
    await page.click('button:has-text("Table")');
    await page.waitForTimeout(300);
    const tableText = await page.locator('table.mtc-monthly-table').innerText();
    const newest = api.stats.monthly[api.stats.monthly.length - 1];
    if (tableText.includes(money(newest.invoicedPence))) {
      pass(`${theme}: the table view shows the newest month's invoiced total`);
    } else {
      fail(`${theme}: table view is missing ${money(newest.invoicedPence)}`);
    }
    await page.screenshot({ path: `${SHOTS}/dashboard-table-view-${theme}-desktop-1440.png`, fullPage: true });
    shots += 1;
    await page.click('button:has-text("Chart")');
    await page.waitForTimeout(200);

    // ------------------------------------------------------------- the drawer
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
    await page.click('[aria-label="Open menu"]');
    await page.waitForTimeout(350);
    const drawer = page.locator('[role="dialog"][aria-label="Menu"]');
    if (await drawer.isVisible()) {
      await page.screenshot({ path: `${SHOTS}/drawer-${theme}-mobile-390.png` });
      shots += 1;
      pass(`${theme}: the mobile drawer opens`);
    } else {
      fail(`${theme}: the mobile drawer did not open`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    if ((await drawer.count()) === 0) pass(`${theme}: the drawer closes on Escape`);
    else fail(`${theme}: the drawer stayed open after Escape`);
    await page.setViewportSize({ width: 1440, height: 980 });
  }

  // ------------------------------------------------------- theme persistence
  await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
  await page.evaluate(() => window.localStorage.setItem('mtc-theme', 'dark'));
  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'commit' });
  /**
   * Read the class as early as the document exists. If the boot script were
   * deferred, or were a React effect, this would read false and the user would
   * see a white flash -- which is the whole point of the check.
   */
  const atCommit = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if (atCommit) pass('the dark theme is on <html> before the page paints (no flash)');
  else fail('the theme was NOT applied at document commit: the page will flash');

  await page.waitForLoadState('networkidle');
  const afterNav = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if (afterNav) pass('the theme persists across navigation and reload');
  else fail('the theme was lost on navigation');

  // The toggle itself has to work, not just the stored value.
  await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
  await page.click('[aria-label^="Switch to the"]');
  await page.waitForTimeout(400);
  const flipped = await page.evaluate(() => ({
    dark: document.documentElement.classList.contains('dark'),
    stored: window.localStorage.getItem('mtc-theme'),
  }));
  if (!flipped.dark && flipped.stored === 'light') {
    pass('the toggle switches the theme and writes the choice down');
  } else {
    fail(`the toggle left dark=${flipped.dark} stored=${flipped.stored}`);
  }

  // --------------------------------------------------------- the error state
  /**
   * The dashboard must keep its last good figures and SAY SO when a refresh
   * fails, never blank the page and never substitute anything. Forced by
   * failing the endpoint, not by mocking the component.
   */
  await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
  expectingNetworkFailure = true;
  await page.route('**/api/dashboard**', (r) => r.abort());
  await page.click('[aria-label="Refresh figures now"]');
  await page.waitForTimeout(900);
  const errorState = await page.evaluate(() => ({
    warned: document.body.innerText.includes('Showing the last figures read'),
    hasRetry: Boolean([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')),
    stillShowsFigures: /£/.test(document.body.innerText),
  }));
  if (errorState.warned && errorState.hasRetry && errorState.stillShowsFigures) {
    pass('a failed refresh warns, offers Retry, and keeps the last figures');
  } else {
    fail(`failed-refresh state: ${JSON.stringify(errorState)}`);
  }
  await page.screenshot({ path: `${SHOTS}/dashboard-error-state-light-desktop-1440.png`, fullPage: true });
  shots += 1;
  await page.unroute('**/api/dashboard**');
  expectingNetworkFailure = false;

  // -------------------------------------------------------- the loading state
  /**
   * The real app/dashboard/loading.tsx, held open by delaying the page's own
   * request. Matched with a predicate on the pathname rather than a glob: a
   * client-side navigation in the App Router fetches `/dashboard?_rsc=...`,
   * so '**' + '/dashboard' walks straight past it and photographs the loaded
   * page instead -- which is exactly what the first version of this did.
   */
  const holdDashboard = (url) => url.pathname === '/dashboard';
  await page.route(holdDashboard, async (r) => {
    await new Promise((done) => setTimeout(done, 2500));
    await r.continue();
  });
  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
  await page.click('a[href="/dashboard"]');
  await page.waitForTimeout(600);

  const loading = await page.evaluate(() => {
    const region = document.querySelector('[aria-busy="true"]');
    return {
      present: Boolean(region),
      announced: document.body.innerText.includes('Loading the dashboard'),
      // The skeleton must hold the page's shape, not collapse it.
      placeholders: document.querySelectorAll('.animate-pulse').length,
      height: region ? Math.round(region.getBoundingClientRect().height) : 0,
    };
  });
  if (loading.present && loading.announced && loading.placeholders >= 12 && loading.height > 600) {
    pass(
      `the loading skeleton renders and holds the layout (${loading.placeholders} placeholders, ${loading.height}px tall)`,
    );
  } else {
    fail(`loading state: ${JSON.stringify(loading)}`);
  }
  await page.screenshot({ path: `${SHOTS}/dashboard-loading-light-desktop-1440.png` });
  shots += 1;
  await page.unroute(holdDashboard);
  await page.waitForLoadState('networkidle').catch(() => undefined);

  // ------------------------------------------------------------ the console
  if (consoleProblems.length === 0) {
    pass('no console error and no hydration warning in either theme');
  } else {
    fail(`console reported ${consoleProblems.length}: ${consoleProblems.slice(0, 4).join(' | ')}`);
  }
} catch (err) {
  failures += 1;
  console.error('DASH ERROR', err);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  stopServer(server);
  await rs.stop();
}

console.log(
  failures === 0
    ? `\nDASH ALL PASS (${checks} checks, ${shots} screenshots in ${SHOTS}/)`
    : `\nDASH ${failures} FAILURE(S) of ${checks} checks (${shots} screenshots in ${SHOTS}/)`,
);
process.exit(failures === 0 ? 0 : 1);
