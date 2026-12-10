/**
 * The customer directory and customer profile: photograph them AND measure them.
 *
 * Same shape, and the same reasons, as scripts/dashboard-shots.mjs: the built
 * application is started against a throwaway in-memory replica set -- never
 * against the real database -- a small but realistic set of customers,
 * vehicles and invoices is seeded through the public API, and Chromium then
 * checks what a person would otherwise check by hand:
 *
 *   1  The theme actually applied: <html class="dark"> and a dark page colour.
 *   2  Nothing overflows horizontally, at any width.
 *   3  No text ends up below 11px.
 *   4  Every foreground/background pair clears a readable contrast ratio.
 *   5  No console error and no React hydration warning.
 *   6  The three money tiles on a customer's profile equal the figures the API
 *      returns, to the penny -- and Outstanding is Invoiced minus Received,
 *      which is the rule the whole application turns on.
 *   7  Only finalised invoices count towards those figures: a draft seeded for
 *      the same customer must not move them.
 *   8  The directory's search narrows the list server-side.
 *   9  A vehicle's invoice list shows that vehicle's invoices and no others.
 *
 * Screenshots go to .customer-shots/, named <page>-<theme>-<viewport>.png.
 *
 *   node scripts/customer-shots.mjs
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv, stopServer } from './lib/verify-build.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.CUSTOMER_SHOTS_PORT ?? 3116);
const SHOTS = '.customer-shots';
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
  console.log(`CUST PASS  ${message}`);
}
function fail(message) {
  checks += 1;
  failures += 1;
  console.log(`CUST FAIL  ${message}`);
}

// The port must be free before anything is built or started, so a stray server
// is reported as such rather than silently answering these assertions.
await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', (err) =>
    reject(
      new Error(
        err.code === 'EADDRINUSE'
          ? `Port ${PORT} is in use. Stop it, or set CUSTOMER_SHOTS_PORT.`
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
  MONGODB_DB_NAME: 'mtc_invoice_generator_customer_shots',
  SESSION_SECRET: 'customer-shots-session-secret-at-least-32-chars',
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
    } catch {
      /* not yet */
    }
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

/** Measure one page in the browser. Judging happens in Node. */
async function measure(page) {
  return page.evaluate(() => {
    const view = window.innerWidth;
    const out = {
      dark: document.documentElement.classList.contains('dark'),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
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

const consoleProblems = [];
let browser = null;

try {
  await waitForServer();
  console.log('CUST server up on ' + ORIGIN);

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const text = msg.text();
    if (/favicon|Download the React DevTools/i.test(text)) return;
    consoleProblems.push(`${msg.type()}: ${text.slice(0, 200)}`);
  });

  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };

  const register = await fetch(`${ORIGIN}/api/auth/register`, {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Customer Admin',
      email: 'customers@example.com',
      password: 'CustomerPass12',
      confirmPassword: 'CustomerPass12',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  await page.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[name="email"]', 'customers@example.com');
  await page.fill('input[name="password"]', 'CustomerPass12');
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  console.log('CUST signed in');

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
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: res.status, body };
  };

  // --------------------------------------------------------------- empty state
  // The brand-new directory, which no later screenshot can show.
  await page.goto(`${ORIGIN}/dashboard/customers`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SHOTS}/customers-empty-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // ------------------------------------------------------------------- seeding
  async function addCustomer(input) {
    const res = await api('/api/customers', { method: 'POST', body: JSON.stringify(input) });
    if (res.status !== 201) throw new Error(`create customer -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.id;
  }
  async function addVehicle(input) {
    const res = await api('/api/vehicles', { method: 'POST', body: JSON.stringify(input) });
    if (res.status !== 201) throw new Error(`create vehicle -> ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.id;
  }

  const hampshireId = await addCustomer({
    name: 'Hampshire Haulage Limited',
    phone: '01252 884 120',
    email: 'accounts@hampshirehaulage.co.uk',
    address: 'Unit 14, The Long Road Industrial Estate, Farnborough, Hampshire GU14 6XR',
    notes: 'Fleet account. Purchase order required on every invoice.',
  });
  const soleTraderId = await addCustomer({
    name: 'D. Okonkwo',
    phone: '07700 900 311',
    address: '3 Ashdown Close, Camberley GU15 2AA',
  });

  const discoveryId = await addVehicle({
    customerId: hampshireId,
    registrationNumber: 'LR07 WZX',
    vehicleModel: 'Land Rover Discovery Sport HSE',
    colour: 'Santorini Black',
  });
  const transitId = await addVehicle({
    customerId: hampshireId,
    registrationNumber: 'BD51 SMR',
    vehicleModel: 'Ford Transit Custom 320 Limited',
    colour: 'Frozen White',
  });
  await addVehicle({
    customerId: soleTraderId,
    registrationNumber: 'YF18 KPA',
    vehicleModel: 'Volkswagen Golf GTI',
    colour: 'Tornado Red',
  });

  /**
   * The payload an invoice is both created and finalised with.
   *
   * Value = Quantity x Price, VAT = Value x rate, Gross = Value + VAT, and the
   * amount paid is VAT-inclusive: the figures this script later compares with
   * the profile tiles come from the application, never from arithmetic redone
   * here, so the tiles are being checked against the books and not against a
   * second opinion.
   */
  const invoice = (over = {}) => ({
    invoiceDate: '2026-12-04',
    customerId: hampshireId,
    vehicleId: discoveryId,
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
    const payload = invoice(over);
    const created = await api('/api/invoices', { method: 'POST', body: JSON.stringify(payload) });
    if (created.status !== 201) throw new Error(`create invoice -> ${created.status} ${JSON.stringify(created.body)}`);
    const id = created.body.id;
    const res = await api(`/api/invoices/${id}/finalise`, {
      method: 'POST',
      body: JSON.stringify({ ...payload, confirmed: true }),
    });
    if (res.status !== 200) throw new Error(`finalise -> ${res.status} ${JSON.stringify(res.body)}`);
    return id;
  }

  // Three issued invoices for the fleet account: one unpaid, one part-paid, one
  // settled -- so Outstanding is a figure and not a zero.
  await issue({});
  await issue({ amountPaid: '200.00' });
  const transitInvoiceId = await issue({
    vehicleId: transitId,
    vehicle: {
      registrationNumber: 'BD51 SMR',
      vehicleModel: 'Ford Transit Custom 320 Limited',
      colour: 'Frozen White',
    },
    items: [{ partNumber: '215/65R16C', description: 'Transit van tyre, fitted', quantity: '2', price: '98.00' }],
    amountPaid: '235.20',
  });

  // And one draft, which must not appear in any of the money figures.
  const draft = await api('/api/invoices', {
    method: 'POST',
    body: JSON.stringify(invoice({ amountPaid: '0' })),
  });
  if (draft.status !== 201) throw new Error(`create draft -> ${draft.status}`);

  // One invoice for the sole trader, so the directory has two rows that differ.
  await issue({
    customerId: soleTraderId,
    vehicleId: null,
    customer: { name: 'D. Okonkwo', address: '3 Ashdown Close, Camberley GU15 2AA' },
    vehicle: { registrationNumber: 'YF18 KPA', vehicleModel: 'Volkswagen Golf GTI', colour: 'Tornado Red' },
    items: [{ partNumber: '225/40R18', description: 'Front pair, fitted and balanced', quantity: '2', price: '115.00' }],
    amountPaid: '0',
  });

  console.log('CUST seeded 2 customers, 3 vehicles, 4 issued invoices and 1 draft');

  // ------------------------------------------------- the figures, against the API
  const profile = await api(`/api/customers/${hampshireId}`);
  if (profile.status !== 200) throw new Error(`profile -> ${profile.status}`);
  const money = profile.body.financials;

  const gbp = (pence) =>
    new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);

  await page.setViewportSize({ width: 1440, height: 980 });
  await page.goto(`${ORIGIN}/dashboard/customers/${hampshireId}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(250);

  const tiles = await page.evaluate(() => {
    const wanted = ['total invoiced', 'total received', 'outstanding'];
    const out = {};
    for (const label of document.querySelectorAll('p')) {
      const text = label.textContent?.trim().toLowerCase();
      if (!text || !wanted.includes(text)) continue;
      const value = label.nextElementSibling;
      if (value) out[text] = value.textContent.trim();
    }
    return out;
  });
  for (const [label, pence] of [
    ['total invoiced', money.totalInvoicedPence],
    ['total received', money.totalReceivedPence],
    ['outstanding', money.totalOutstandingPence],
  ]) {
    const shown = tiles[label];
    if (shown === gbp(pence)) pass(`"${label}" tile reads ${shown}, matching the API`);
    else fail(`"${label}" tile reads ${shown ?? '(not found)'}, API says ${gbp(pence)}`);
  }

  // Balance Due = Total Amount - Amount Paid, summed. The rule, on the page.
  if (money.totalOutstandingPence === money.totalInvoicedPence - money.totalReceivedPence) {
    pass(`outstanding is invoiced minus received (${money.totalInvoicedPence} - ${money.totalReceivedPence})`);
  } else {
    fail(
      `outstanding ${money.totalOutstandingPence} is not invoiced ${money.totalInvoicedPence} minus received ${money.totalReceivedPence}`,
    );
  }

  // Only finalised invoices count. Three were issued for this customer, and a
  // fourth was left a draft.
  if (money.invoiceCount === 3) pass('the draft is excluded: 3 issued invoices counted, not 4');
  else fail(`invoiceCount is ${money.invoiceCount}, expected 3 issued invoices`);

  const invoiceList = await api(`/api/customers/${hampshireId}/invoices`);
  if (invoiceList.status === 200 && invoiceList.body.rows.length === 4) {
    pass('the customer invoice list shows all 4 of its invoices, draft included');
  } else {
    fail(`customer invoice list -> ${invoiceList.status}, ${invoiceList.body?.rows?.length} rows (expected 4)`);
  }

  const vehicleInvoices = await api(`/api/vehicles/${transitId}/invoices`);
  const onlyTransit =
    vehicleInvoices.status === 200 &&
    vehicleInvoices.body.rows.length === 1 &&
    vehicleInvoices.body.rows[0].id === transitInvoiceId;
  if (onlyTransit) pass("the Transit's invoice list holds its one invoice and no other");
  else fail(`vehicle invoice list -> ${vehicleInvoices.status}, ${JSON.stringify(vehicleInvoices.body).slice(0, 160)}`);

  const vehicles = await api(`/api/customers/${hampshireId}/vehicles`);
  if (vehicles.status === 200 && vehicles.body.vehicles.length === 2) {
    pass('the fleet account lists both of its vehicles');
  } else {
    fail(`customer vehicles -> ${vehicles.status}, ${vehicles.body?.vehicles?.length} rows (expected 2)`);
  }

  // ----------------------------------------------------- the directory's search
  const all = await api('/api/customers');
  const narrowed = await api('/api/customers?search=Okonkwo');
  if (all.status === 200 && all.body.total === 2 && narrowed.status === 200 && narrowed.body.total === 1) {
    pass('the directory search narrows 2 customers to 1, server-side');
  } else {
    fail(`search: all total=${all.body?.total}, narrowed total=${narrowed.body?.total} (expected 2 then 1)`);
  }

  // -------------------------------------------------------- theme switching
  async function setTheme(theme) {
    await page.evaluate((t) => window.localStorage.setItem('mtc-theme', t), theme);
    await page.reload({ waitUntil: 'networkidle' });
  }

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
      const large = pair.size >= 24 || (pair.size >= 18.66 && Number(pair.weight) >= 700);
      const required = large ? 3.0 : 4.5;
      if (ratio < required) worst.push(`"${pair.text}" ${ratio.toFixed(2)}:1 (needs ${required})`);
    }
    if (worst.length > 0) fail(`${label}: contrast below AA -- ${worst.slice(0, 4).join(' | ')}`);

    if (m.overflow.length === 0 && m.tiny.length === 0 && worst.length === 0 && m.docWidth <= m.view + 1) {
      pass(`${label}: ${m.pairs.length} text pairs clear AA, no overflow`);
    }
  }

  const PAGES = [
    { path: '/dashboard/customers', label: 'customers' },
    { path: `/dashboard/customers/${hampshireId}`, label: 'customer-profile' },
    { path: `/dashboard/customers/${soleTraderId}`, label: 'customer-profile-small' },
  ];

  for (const theme of ['light', 'dark']) {
    await page.goto(`${ORIGIN}/dashboard/customers`, { waitUntil: 'networkidle' });
    await setTheme(theme);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      for (const target of PAGES) {
        await page.goto(ORIGIN + target.path, { waitUntil: 'networkidle' });
        await page.waitForTimeout(250);

        const m = await measure(page);

        const bg = parseRGB(m.bodyBackground);
        const isDarkPaint = bg ? luminance(bg) < 0.2 : false;
        if (theme === 'dark' && !(m.dark && isDarkPaint && m.colorScheme === 'dark')) {
          fail(
            `${target.label} ${theme} ${vp.name}: theme not applied (class=${m.dark}, colorScheme=${m.colorScheme}, background=${m.bodyBackground})`,
          );
        } else if (theme === 'light' && (m.dark || isDarkPaint)) {
          fail(`${target.label} ${theme} ${vp.name}: dark theme leaked in (background=${m.bodyBackground})`);
        } else {
          pass(`${target.label} ${theme} ${vp.name}: theme applied (${m.bodyBackground})`);
        }

        judge(`${target.label} ${theme} ${vp.name}`, m);

        await page.screenshot({
          path: `${SHOTS}/${target.label}-${theme}-${vp.name}.png`,
          fullPage: true,
        });
        shots += 1;
      }
    }
  }

  // ------------------------------------------------------------- the dialogs
  // The two forms are the only part of this module a screenshot of a page does
  // not reach, so they are opened and photographed in both themes.
  await page.setViewportSize({ width: 1440, height: 980 });
  for (const theme of ['light', 'dark']) {
    await page.goto(`${ORIGIN}/dashboard/customers`, { waitUntil: 'networkidle' });
    await setTheme(theme);
    const newCustomer = page.getByRole('button', { name: /add customer/i }).first();
    if (await newCustomer.count()) {
      await newCustomer.click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/customer-form-${theme}-desktop-1440.png` });
      shots += 1;
      await page.keyboard.press('Escape');
      pass(`the add-customer dialog opens and closes (${theme})`);
    } else {
      fail(`the add-customer button was not found (${theme})`);
    }
  }

  // --------------------------------------------------------------- the console
  if (consoleProblems.length === 0) {
    pass('no console error and no hydration warning in either theme');
  } else {
    fail(`console reported ${consoleProblems.length}: ${consoleProblems.slice(0, 4).join(' | ')}`);
  }
} catch (err) {
  failures += 1;
  console.error('CUST ERROR', err);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  stopServer(server);
  await rs.stop();
}

console.log(
  failures === 0
    ? `\nCUST ALL PASS (${checks} checks, ${shots} screenshots in ${SHOTS}/)`
    : `\nCUST ${failures} FAILURE(S) of ${checks} checks (${shots} screenshots in ${SHOTS}/)`,
);
process.exit(failures === 0 ? 0 : 1);
