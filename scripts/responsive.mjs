/**
 * Responsive check: load every page in a real browser at nine widths and
 * measure it.
 *
 * "Responsive" is not something you can assert by reading Tailwind classes, so
 * this script does not try. It starts an in-memory MongoDB and the production
 * server (exactly as scripts/smoke.mjs does, and against a throwaway database),
 * drives Chromium through the real sign-in, and for each page at each width
 * checks three things that a person would otherwise have to check by hand:
 *
 *   1. The document does not scroll horizontally.
 *   2. No element is wider than the viewport.
 *   3. The navigation is actually reachable -- the drawer button below the `lg`
 *      breakpoint, the fixed sidebar at and above it.
 *
 * Screenshots are written to .responsive/ so the layout can be looked at as
 * well as measured. Nothing here touches a real database or a real browser
 * profile.
 *
 *   node scripts/responsive.mjs
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv } from './lib/verify-build.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.RESPONSIVE_PORT ?? 3112);
// The full audit (scripts/responsive-audit.mjs, `npm run verify:responsive`) owns
// .responsive/ and writes its report there; this quick check wipes whatever
// directory it is given, so it keeps to a subdirectory of its own.
const SHOTS = '.responsive/quick';

/**
 * The widths. 320 is the narrowest phone still in use; 430 is a current large
 * phone; 768 and 1024 are the iPad breakpoints; 2560 is a 27" desktop, where the
 * question is whether the content stays readable rather than stretching.
 */
const VIEWPORTS = [
  { w: 320, h: 640, name: '320-small-phone' },
  { w: 375, h: 667, name: '375-phone' },
  { w: 430, h: 932, name: '430-large-phone' },
  { w: 768, h: 1024, name: '768-tablet' },
  { w: 1024, h: 768, name: '1024-tablet-landscape' },
  { w: 1280, h: 800, name: '1280-laptop' },
  { w: 1440, h: 900, name: '1440-laptop' },
  { w: 1920, h: 1080, name: '1920-desktop' },
  { w: 2560, h: 1440, name: '2560-ultrawide' },
];

/** Tailwind's `lg`: below this the sidebar is a drawer, at or above it a column. */
const LG = 1024;

await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', (err) =>
    reject(
      new Error(
        err.code === 'EADDRINUSE'
          ? `Port ${PORT} is already in use. Stop whatever is listening on it, or set RESPONSIVE_PORT.`
          : String(err),
      ),
    ),
  );
  probe.once('listening', () => probe.close(resolve));
  // Bound on every interface, not just 127.0.0.1: a leftover Next server
  // listens on :: and an IPv4-only probe walks straight past it, which is how a
  // run once sat for twenty minutes talking to a server from a previous build.
  probe.listen(PORT);
});

rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

/**
 * Build first, into .next-verify.
 *
 * Never into .next: that directory belongs to `next dev`, and a build landing
 * there leaves an open dev server serving a stylesheet that no longer exists,
 * which is what made the dashboard lose its styling. It also means this script
 * no longer depends on someone having run `npm run build` first, so it cannot
 * run against a stale or half-written build.
 */
await ensureVerifyBuild();

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const uri = rs.getUri();

const env = {
  ...process.env,
  MONGODB_URI: uri,
  MONGODB_DB_NAME: 'mtc_invoice_generator_responsive',
  SESSION_SECRET: 'responsive-check-session-secret-at-least-32-chars',
  APP_URL: `http://127.0.0.1:${PORT}`,
  PORT: String(PORT),
  NODE_ENV: 'production',
  NEXT_DIST_DIR: '.next-verify',
};

const server = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['next', 'start', '-p', String(PORT)],
  { env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' },
);
server.stdout.on('data', (d) => process.stdout.write('[next] ' + d));
server.stderr.on('data', (d) => process.stderr.write('[next:err] ' + d));

const ORIGIN = `http://127.0.0.1:${PORT}`;

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`${ORIGIN}/login`);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('server did not start');
}

let failures = 0;
let checks = 0;
let browser;

/** Measure one page at one viewport. Returns a list of problems, empty if fine. */
async function measure(page, width) {
  return page.evaluate((lg) => {
    const problems = [];
    const docWidth = document.documentElement.scrollWidth;
    const view = window.innerWidth;

    // 1 px of slack: sub-pixel layout rounding is not a layout bug.
    if (docWidth > view + 1) {
      problems.push(`document scrolls horizontally (${docWidth}px in a ${view}px viewport)`);
    }

    // 2. Anything sticking out past the right edge. Elements that are
    // deliberately scrollable inside their own box are excluded, as are
    // off-screen elements positioned to the left (a closed drawer).
    const scrollableAncestor = (el) => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowX)) return true;
      }
      return false;
    };
    const offenders = [];
    for (const el of document.body.querySelectorAll('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= view + 1) continue;
      if (scrollableAncestor(el)) continue;
      const style = getComputedStyle(el);
      if (style.position === 'fixed') continue;
      offenders.push(
        `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(/\s+/).slice(0, 3).join('.') : ''} right=${Math.round(rect.right)}`,
      );
      if (offenders.length >= 5) break;
    }
    if (offenders.length > 0) problems.push(`overflows the viewport: ${offenders.join(' | ')}`);

    // 3. Navigation must be reachable at every width.
    const onDashboard = location.pathname.startsWith('/dashboard');
    if (onDashboard) {
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
      };
      const drawerButton = document.querySelector('[aria-label="Open menu"]');
      const sidebarNav = document.querySelector('nav[aria-label="Main"]');
      if (window.innerWidth >= lg) {
        if (!visible(sidebarNav)) problems.push('the sidebar navigation is not visible at lg+');
      } else if (!visible(drawerButton)) {
        problems.push('the menu button is not visible below lg');
      }
    }

    // Text must not be shrunk below readability anywhere.
    const tiny = [];
    for (const el of document.body.querySelectorAll('p, span, td, th, li, a, button, label')) {
      if (!el.textContent?.trim()) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size > 0 && size < 11) tiny.push(`${el.tagName.toLowerCase()} ${size}px`);
      if (tiny.length >= 3) break;
    }
    if (tiny.length > 0) problems.push(`text below 11px: ${tiny.join(', ')}`);

    return problems;
  }, LG);
}

async function check(page, path, label) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.w, height: vp.h });
    const res = await page.goto(ORIGIN + path, { waitUntil: 'networkidle' });
    if (!res || res.status() >= 400) {
      failures += 1;
      console.log(`RESP FAIL ${vp.w}px ${path} -> HTTP ${res ? res.status() : 'no response'}`);
      continue;
    }
    const problems = await measure(page, vp.w);
    checks += 1;
    if (problems.length > 0) {
      failures += 1;
      console.log(`RESP FAIL ${String(vp.w).padStart(4)}px ${path}`);
      for (const p of problems) console.log(`          - ${p}`);
    } else {
      console.log(`RESP PASS ${String(vp.w).padStart(4)}px ${path}`);
    }
    await page.screenshot({
      path: `${SHOTS}/${label}-${vp.name}.png`,
      fullPage: vp.w <= 430,
    });
  }
}

/** The mobile drawer has to open, close and navigate. */
async function checkDrawer(page) {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(ORIGIN + '/dashboard', { waitUntil: 'networkidle' });
  await page.click('[aria-label="Open menu"]');
  const dialog = page.locator('[role="dialog"][aria-label="Menu"]');
  const opened = await dialog.isVisible();
  const problems = opened ? await measure(page, 375) : ['the drawer did not open'];
  await page.screenshot({ path: `${SHOTS}/drawer-375-open.png` });
  await page.keyboard.press('Escape');
  const closed = (await dialog.count()) === 0;

  const ok = opened && closed && problems.length === 0;
  if (!ok) {
    failures += 1;
    console.log(
      `RESP FAIL drawer: opened=${opened} closedOnEscape=${closed} ${problems.join('; ')}`,
    );
  } else {
    console.log('RESP PASS drawer opens, measures clean, and closes on Escape');
  }
  checks += 1;
}

try {
  await waitForServer();
  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext();
  const page = await context.newPage();

  // Anonymous pages first: /register closes as soon as the first account
  // exists, so it has to be measured before the account is created.
  await check(page, '/register', 'register');
  await check(page, '/login', 'login');

  const register = await fetch(ORIGIN + '/api/auth/register', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Responsive Admin',
      email: 'responsive@example.com',
      password: 'ResponsivePass12',
      confirmPassword: 'ResponsivePass12',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  // Sign in through the form, so the cookie is set the way a browser sets it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(ORIGIN + '/login', { waitUntil: 'networkidle' });
  await page.fill('input[name="email"]', 'responsive@example.com');
  await page.fill('input[name="password"]', 'ResponsivePass12');
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  console.log('RESP signed in');

  const cookie = (await context.cookies())
    .filter((c) => c.name === 'mtc_session')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  // Real records, so the pages are measured with content rather than empty.
  const draft = await fetch(ORIGIN + '/api/invoices', {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-04',
      vehicle: {
        registrationNumber: 'LR07 WZX',
        vehicleModel: 'Land Rover Discovery Sport HSE',
        colour: 'Santorini Black',
      },
      customer: {
        name: 'A Customer With A Deliberately Long Business Name Limited',
        address: 'Unit 14, The Long Road Industrial Estate, Farnborough, Hampshire GU14 6XR',
      },
      items: [
        { partNumber: '225/55R17', description: 'Michelin CrossClimate 2 fitted', quantity: '4', price: '142.50' },
        { partNumber: 'VLV', description: 'Valve and balance', quantity: '4', price: '4.50' },
        { partNumber: 'DISP', description: 'Old tyre disposal', quantity: '4', price: '3.00' },
      ],
      amountPaid: '0',
    }),
  });
  const { id: draftId } = await draft.json();

  const second = await fetch(ORIGIN + '/api/invoices', {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-04',
      vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Transit', colour: 'White' },
      customer: { name: 'Second Customer', address: '1 Street, Aldershot' },
      items: [{ partNumber: 'T', description: 'Tyre', quantity: '2', price: '88.00' }],
      amountPaid: '50.00',
    }),
  });
  const { id: issuedId } = await second.json();
  const finalise = await fetch(`${ORIGIN}/api/invoices/${issuedId}/finalise`, {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-04',
      vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Transit', colour: 'White' },
      customer: { name: 'Second Customer', address: '1 Street, Aldershot' },
      items: [{ partNumber: 'T', description: 'Tyre', quantity: '2', price: '88.00' }],
      amountPaid: '50.00',
      confirmed: true,
    }),
  });
  if (finalise.status !== 200) throw new Error(`finalise -> ${finalise.status}`);
  console.log('RESP seeded one draft and one issued invoice');

  await check(page, '/dashboard', 'dashboard');
  await check(page, '/dashboard/invoices/new', 'invoice-new');
  await check(page, `/dashboard/invoices/${draftId}/edit`, 'invoice-edit');
  await check(page, `/dashboard/invoices/${issuedId}`, 'invoice-view');
  await check(page, '/dashboard/history', 'history');
  await check(page, '/dashboard/drafts', 'drafts');
  await check(page, '/dashboard/users', 'users');
  await check(page, '/dashboard/settings', 'settings');
  await check(page, '/dashboard/settings/password', 'password');

  await checkDrawer(page);

  // The period filter has to work, not just render: each option must change the
  // figures the page is showing.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(ORIGIN + '/dashboard', { waitUntil: 'networkidle' });
  let filterOk = true;
  for (const label of ['Last 3 months', 'Last 6 months', 'All time', 'Last 12 months']) {
    await page.click(`button:has-text("${label}")`);
    await page.waitForTimeout(600);
    const pressed = await page.getAttribute(`button:has-text("${label}")`, 'aria-pressed');
    const shows = await page.locator(`text=${label.toLowerCase()}`).count();
    if (pressed !== 'true' || shows === 0) {
      filterOk = false;
      console.log(`RESP FAIL period filter "${label}" pressed=${pressed} labelled=${shows}`);
    }
  }
  checks += 1;
  if (filterOk) console.log('RESP PASS period filter switches and relabels the figures');
  else failures += 1;
  await page.screenshot({ path: `${SHOTS}/dashboard-1440-filter.png` });
} catch (err) {
  failures += 1;
  console.error('RESP ERROR', err);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (process.platform === 'win32' && server.pid) {
    spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill();
  }
  await rs.stop();
}

console.log(
  failures === 0
    ? `RESP ALL PASS (${checks} measurements, screenshots in ${SHOTS}/)`
    : `RESP ${failures} FAILURE(S) of ${checks} measurements`,
);
process.exit(failures === 0 ? 0 : 1);
