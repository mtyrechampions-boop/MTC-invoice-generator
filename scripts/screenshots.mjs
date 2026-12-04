/**
 * Capture the new and changed screens, including the states a page-load
 * screenshot never reaches: the confirmation dialogs, the finalisation success
 * panel, a sorted table.
 *
 * It starts the built application against a throwaway in-memory replica set, so
 * it never touches the real database and never uploads anything. Cloudinary is
 * not configured here, so PDFs are stored in the database only -- the panel
 * still shows the compression figures, which is what the screenshot is for.
 *
 *   npm run screenshots
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { rmSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv } from './lib/verify-build.mjs';

const PORT = Number(process.env.SCREENSHOT_PORT ?? 3113);
const SHOTS = '.screenshots';
const WIDTH = 1440;

await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', () =>
    reject(new Error(`Port ${PORT} is in use. Stop it, or set SCREENSHOT_PORT.`)),
  );
  probe.once('listening', () => probe.close(resolve));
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

const env = {
  ...process.env,
  MONGODB_URI: rs.getUri(),
  MONGODB_DB_NAME: 'mtc_invoice_generator_screenshots',
  SESSION_SECRET: 'screenshot-session-secret-at-least-32-characters',
  APP_URL: `http://127.0.0.1:${PORT}`,
  PORT: String(PORT),
  NODE_ENV: 'production',
  NEXT_DIST_DIR: '.next-verify',
  // Deliberately unset, so the screenshots show the no-Cloudinary path too.
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
};

const server = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['next', 'start', '-p', String(PORT)],
  { env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' },
);
server.stderr.on('data', (d) => process.stderr.write('[next:err] ' + d));

const ORIGIN = `http://127.0.0.1:${PORT}`;
const postHeaders = { 'Content-Type': 'application/json', origin: ORIGIN };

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

let browser;
let taken = 0;

async function shot(page, name) {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  taken += 1;
  console.log(`SHOT ${name}`);
}

try {
  await waitForServer();
  browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const register = await fetch(ORIGIN + '/api/auth/register', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Screenshot Admin',
      email: 'shots@example.com',
      password: 'ScreenshotPass12',
      confirmPassword: 'ScreenshotPass12',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  /**
   * Sign in through the API, not the form.
   *
   * Driving the form here was flaky: clicking the button before React hydrates
   * triggers the element's native submit, which lands back on /login. (That
   * flake is worth the trouble it caused -- it is how the missing method="post"
   * on the auth forms was found. See tests/security.test.ts.) This script's job
   * is to photograph pages, so it takes the deterministic route and lets the
   * tests cover the form.
   */
  const login = await fetch(ORIGIN + '/api/auth/login', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({ email: 'shots@example.com', password: 'ScreenshotPass12' }),
  });
  if (!login.ok) throw new Error(`login -> ${login.status}: ${await login.text()}`);

  const setCookie = login.headers.get('set-cookie') ?? '';
  const session = /mtc_session=([^;]+)/.exec(setCookie);
  if (!session) throw new Error('no session cookie was returned by the login endpoint');
  await context.addCookies([
    {
      name: 'mtc_session',
      value: session[1],
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  const cookie = `mtc_session=${session[1]}`;

  const body = (overrides = {}) => ({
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
      { partNumber: '225/55R17', description: 'Michelin CrossClimate 2 fitted', quantity: '4', price: '142.50' },
      { partNumber: 'VLV', description: 'Valve and balance', quantity: '4', price: '4.50' },
      { partNumber: 'DISP', description: 'Old tyre disposal', quantity: '4', price: '3.00' },
    ],
    amountPaid: '0',
    ...overrides,
  });

  async function createDraft(overrides) {
    const res = await fetch(ORIGIN + '/api/invoices', {
      method: 'POST',
      headers: { ...postHeaders, cookie },
      body: JSON.stringify(body(overrides)),
    });
    const { id } = await res.json();
    return id;
  }

  // Three issued invoices, so the table and the sorting have something to show.
  const issued = [];
  for (const amounts of [
    { amountPaid: '0' },
    { amountPaid: '300.00', customer: { name: 'Second Customer Ltd.', address: '1 Street, Aldershot GU11 1AA' } },
    // Paid in full. The lines total 600.00, and paying more than that is an
    // overpayment, which finalisation refuses without an explicit override.
    { amountPaid: '600.00', customer: { name: 'Aldershot Tyres & Exhaust', address: '9 Victoria Road, Aldershot GU11 1EN' } },
  ]) {
    const id = await createDraft(amounts);
    const res = await fetch(`${ORIGIN}/api/invoices/${id}/finalise`, {
      method: 'POST',
      headers: { ...postHeaders, cookie },
      body: JSON.stringify({ ...body(amounts), confirmed: true }),
    });
    if (res.status !== 200) throw new Error(`finalise -> ${res.status}`);
    issued.push(id);
  }

  // And two drafts left open.
  const draftId = await createDraft({ customer: { name: 'Draft Customer', address: '2 Lane, Fleet' } });
  await createDraft({ customer: { name: 'Another Draft', address: '3 Close, Camberley' } });

  // ---------------------------------------------------------------- captures

  await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
  await shot(page, '01-dashboard');

  // Part 3: the success panel, with the download button, exactly as it appears
  // the moment an invoice is issued.
  await page.goto(`${ORIGIN}/dashboard/invoices/${issued[0]}?finalised=1`, {
    waitUntil: 'networkidle',
  });
  await shot(page, '02-finalised-with-download');

  // The stored-PDF panel: size, compression result, where it lives.
  await page.goto(`${ORIGIN}/dashboard/invoices/${issued[0]}`, { waitUntil: 'networkidle' });
  await shot(page, '03-invoice-detail-stored-pdf');

  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
  await shot(page, '04-history');

  // Sorted by total, ascending: the heading state and the order both show.
  await page.goto(`${ORIGIN}/dashboard/history?sort=total&dir=asc`, { waitUntil: 'networkidle' });
  await shot(page, '05-history-sorted-by-total');

  // Part 4: the delete confirmation on an issued invoice.
  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
  await page.locator('button[aria-label^="Delete invoice"]:visible').first().click();
  await page.waitForTimeout(300);
  await shot(page, '06-delete-invoice-dialog');

  // Part 5: the drafts page, its search box and its delete confirmation.
  await page.goto(`${ORIGIN}/dashboard/drafts`, { waitUntil: 'networkidle' });
  await shot(page, '07-drafts');

  await page.locator('button[aria-label="Delete draft"]:visible').first().click();
  await page.waitForTimeout(300);
  await shot(page, '08-delete-draft-dialog');

  await page.goto(`${ORIGIN}/dashboard/drafts?search=Draft%20Customer`, {
    waitUntil: 'networkidle',
  });
  await shot(page, '09-drafts-search');

  await page.goto(`${ORIGIN}/dashboard/invoices/${draftId}/edit`, { waitUntil: 'networkidle' });
  await shot(page, '10-invoice-editor');

  await page.goto(`${ORIGIN}/dashboard/settings`, { waitUntil: 'networkidle' });
  await shot(page, '11-settings');

  await page.goto(`${ORIGIN}/dashboard/users`, { waitUntil: 'networkidle' });
  await shot(page, '12-users');

  // A deleted invoice, so the banner and the restore action are on record.
  const removed = await fetch(`${ORIGIN}/api/invoices/${issued[2]}`, {
    method: 'DELETE',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({ reason: 'Raised against a cancelled job.' }),
  });
  if (removed.status !== 200) throw new Error(`delete -> ${removed.status}`);
  await page.goto(`${ORIGIN}/dashboard/invoices/${issued[2]}`, { waitUntil: 'networkidle' });
  await shot(page, '13-deleted-invoice-restorable');

  // Mobile, since the delete actions had to work there too.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
  await shot(page, '14-history-mobile');
  await page.goto(`${ORIGIN}/dashboard/invoices/${issued[0]}?finalised=1`, {
    waitUntil: 'networkidle',
  });
  await shot(page, '15-finalised-mobile');

  console.log(`\nSHOTS ${taken} screenshots written to ${SHOTS}/`);
} finally {
  if (browser) await browser.close();
  stopServer();
  await rs.stop();
}

/**
 * Kill the server and everything it started.
 *
 * On Windows `next start` runs under a shell, so killing the child we spawned
 * kills the shell and leaves Next listening. The next run then fails on "port in
 * use", which is a confusing way to be told the last run did not clean up, so
 * the whole process tree goes.
 */
function stopServer() {
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      server.kill();
    }
  } else {
    server.kill();
  }
}
