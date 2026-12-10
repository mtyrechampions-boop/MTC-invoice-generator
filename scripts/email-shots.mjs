/**
 * Invoice e-mail, verified in a real browser against a real HTTP round trip.
 *
 * NO MESSAGE CAN LEAVE THIS MACHINE
 * =================================
 *
 * The application is started with RESEND_BASE_URL pointing at a stub listening
 * on 127.0.0.1, so the REAL transport runs -- the real Resend SDK, the real
 * POST, the real base64-encoded attachment -- and the stub answers in Resend's
 * own shape. Every assertion below is therefore about the code that will run in
 * production, and the only thing replaced is the far end of the socket.
 *
 * The stub also records what it was sent, which is how the attachment is
 * checked: the bytes the browser's own download produces are compared with the
 * bytes the e-mail carried, so "the correct PDF was attached" is a measurement
 * rather than an assumption.
 *
 * What is checked:
 *
 *   1  An invoice finalised with NO e-mail is issued normally and produces no
 *      attempt, no row and no warning anywhere in the UI.
 *   2  An invoice finalised WITH an e-mail is sent automatically, once.
 *   3  The attachment is the stored PDF, byte for byte, under its real name.
 *   4  The history page shows a status column, and tells "no email provided"
 *      apart from "sent".
 *   5  A manual resend works and is recorded as a separate attempt.
 *   6  A failed attempt leaves the invoice finalised and its PDF intact.
 *   7  The Email Center: the navbar item, real figures, server-side search
 *      and filters, paging, the detail panel and a resend from the table.
 *   8  The template preview at three widths, and Send Test Email: fictional
 *      figures, a sample attachment, and figures counted apart from the
 *      customer ones.
 *   9  Both themes, desktop and mobile: no overflow, no text below 11px,
 *      AA contrast.
 *  10  No console error and no hydration warning.
 *
 * Screenshots go to .email-shots/.
 *
 *   node scripts/email-shots.mjs
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, verifyServerEnv, stopServer } from './lib/verify-build.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.EMAIL_SHOTS_PORT ?? 3118);
const STUB_PORT = Number(process.env.EMAIL_STUB_PORT ?? 3119);
const SHOTS = '.email-shots';
const ORIGIN = `http://127.0.0.1:${PORT}`;

const VIEWPORTS = [
  { name: 'desktop-1440', w: 1440, h: 980 },
  { name: 'mobile-390', w: 390, h: 844 },
];

let failures = 0;
let checks = 0;
let shots = 0;

const pass = (m) => { checks += 1; console.log(`MAIL PASS  ${m}`); };
const fail = (m) => { checks += 1; failures += 1; console.log(`MAIL FAIL  ${m}`); };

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

rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

// ----------------------------------------------------------------- the stub
/**
 * Resend, as far as the application is concerned.
 *
 * Answers POST /emails with the shape the SDK expects, records the message, and
 * can be told to refuse so the failure path is exercised against a real
 * rejection rather than a simulated one.
 */
const received = [];
let refuseNext = false;
let messageCounter = 0;

const stub = createHttpServer((req, res) => {
  if (req.method !== 'POST' || !req.url?.startsWith('/emails')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'not found' }));
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    if (refuseNext) {
      refuseNext = false;
      res.writeHead(422, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'validation_error', message: 'The stub was told to refuse this one.' }));
      return;
    }
    messageCounter += 1;
    const id = `stub-message-${messageCounter}`;
    try {
      received.push({ id, ...JSON.parse(body) });
    } catch {
      received.push({ id, unparsed: body.slice(0, 200) });
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id }));
  });
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));
console.log(`MAIL stub listening on http://127.0.0.1:${STUB_PORT}`);

await ensureVerifyBuild();

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });

const env = verifyServerEnv({
  MONGODB_URI: rs.getUri(),
  MONGODB_DB_NAME: 'mtc_invoice_generator_email_shots',
  SESSION_SECRET: 'email-shots-session-secret-at-least-32-chars',
  APP_URL: ORIGIN,
  PORT: String(PORT),
  NODE_ENV: 'production',
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
  // The real transport, pointed at the stub. Nothing leaves the machine.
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
      view, overflow: [], tiny: [], pairs: [],
    };
    const scrollable = (el) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
      }
      return false;
    };
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.right <= view + 1) continue;
      if (scrollable(el) || getComputedStyle(el).position === 'fixed') continue;
      out.overflow.push(`${el.tagName.toLowerCase()} right=${Math.round(r.right)}`);
      if (out.overflow.length >= 5) break;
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
    return out;
  });
}

function judge(label, m) {
  if (m.docWidth > m.view + 1) fail(`${label}: document scrolls horizontally (${m.docWidth}px in ${m.view}px)`);
  if (m.overflow.length) fail(`${label}: overflows -- ${m.overflow.join(' | ')}`);
  if (m.tiny.length) fail(`${label}: text below 11px -- ${m.tiny.slice(0, 3).join(', ')}`);
  const worst = [];
  for (const p of m.pairs) {
    const fg = parseRGB(p.fg); const bg = parseRGB(p.bg);
    if (!fg || !bg) continue;
    const ratio = contrast(fg, bg);
    const large = p.size >= 24 || (p.size >= 18.66 && Number(p.weight) >= 700);
    const required = large ? 3.0 : 4.5;
    if (ratio < required) worst.push(`"${p.text}" ${ratio.toFixed(2)}:1 (needs ${required})`);
  }
  if (worst.length) fail(`${label}: contrast below AA -- ${worst.slice(0, 4).join(' | ')}`);
  if (!m.overflow.length && !m.tiny.length && !worst.length && m.docWidth <= m.view + 1) {
    pass(`${label}: ${m.pairs.length} text pairs clear AA, no overflow`);
  }
}

/**
 * Wait for the address bar to match, by polling it.
 *
 * NOT page.waitForURL, WHICH IS WRONG FOR THIS APPLICATION
 * =======================================================
 *
 * waitForURL waits for a navigation event, and its default is the `load`
 * event. Every in-app link and every router.push here is an App Router SOFT
 * navigation: the URL changes, the markup is swapped, and no `load` event ever
 * fires. So waitForURL times out after thirty seconds on a navigation that
 * completed in eighty milliseconds -- and worse, it sometimes passes, when an
 * unrelated load happens to land inside the window, which is how this arrived
 * as a flake rather than an outright failure.
 *
 * Polling the URL asks the question actually being asked: did the address
 * change to the one we expected?
 */
async function waitForUrl(page, pattern, timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (pattern.test(page.url())) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

const consoleProblems = [];
let browser = null;

try {
  await waitForServer();
  console.log('MAIL server up on ' + ORIGIN);

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 980 } });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const t = msg.text();
    if (/favicon|Download the React DevTools/i.test(t)) return;
    // The throttle test deliberately provokes a 429. A refusal arriving as a
    // refusal is the feature working; counting it as a page error would mean
    // the only way to pass is to stop testing the throttle.
    if (/429 \(Too Many Requests\)/.test(t)) return;
    consoleProblems.push(`${msg.type()}: ${t.slice(0, 200)}`);
  });

  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };
  const register = await fetch(`${ORIGIN}/api/auth/register`, {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Mail Admin', email: 'mail@example.com',
      password: 'MailPass1234', confirmPassword: 'MailPass1234',
    }),
  });
  if (register.status !== 201) throw new Error(`register -> ${register.status}`);

  await page.goto(`${ORIGIN}/login`, { waitUntil: 'networkidle' });
  await page.fill('input[name="email"]', 'mail@example.com');
  await page.fill('input[name="password"]', 'MailPass1234');
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });

  const cookie = (await context.cookies())
    .filter((c) => c.name === 'mtc_session')
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

  const api = async (path, init = {}) => {
    const res = await fetch(ORIGIN + path, { ...init, headers: { ...postHeaders, cookie, ...(init.headers ?? {}) } });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  };

  const invoice = (over = {}) => ({
    invoiceDate: '2026-12-04',
    vehicle: { registrationNumber: 'LR07 WZX', vehicleModel: 'Land Rover Discovery Sport', colour: 'Black' },
    customer: { name: 'Hampshire Haulage Limited', address: 'Unit 14, Farnborough GU14 6XR' },
    items: [{ partNumber: '225/55R17', description: 'Michelin CrossClimate 2 fitted', quantity: '4', price: '142.50' }],
    amountPaid: '0',
    ...over,
  });

  async function issue(over) {
    const payload = invoice(over);
    const created = await api('/api/invoices', { method: 'POST', body: JSON.stringify(payload) });
    if (created.status !== 201) throw new Error(`create -> ${created.status} ${JSON.stringify(created.body)}`);
    const id = created.body.id;
    const res = await api(`/api/invoices/${id}/finalise`, {
      method: 'POST', body: JSON.stringify({ ...payload, confirmed: true }),
    });
    if (res.status !== 200) throw new Error(`finalise -> ${res.status} ${JSON.stringify(res.body)}`);
    return id;
  }

  // ------------------------------------------- 1. an invoice with NO e-mail
  const silentId = await issue({});
  await new Promise((r) => setTimeout(r, 500));

  if (received.length === 0) pass('an invoice with no email address sent nothing at all');
  else fail(`an invoice with no email address produced ${received.length} message(s)`);

  const silentHistory = await api(`/api/invoices/${silentId}/email`);
  if (silentHistory.status === 200 && silentHistory.body.deliveries.length === 0 && silentHistory.body.invoiceEmail === '') {
    pass('it recorded no delivery attempt, and no error state');
  } else {
    fail(`no-email invoice history -> ${silentHistory.status} ${JSON.stringify(silentHistory.body).slice(0, 160)}`);
  }

  const silentInvoice = await api(`/api/invoices/${silentId}`);
  if (silentInvoice.body?.status === 'finalised' && silentInvoice.body?.invoiceNumber === 1021) {
    pass('and it was issued normally, as invoice #1021');
  } else {
    fail(`no-email invoice -> ${JSON.stringify(silentInvoice.body).slice(0, 160)}`);
  }

  // ----------------------------------------- 2. an invoice WITH an e-mail
  const mailedId = await issue({
    customer: { name: 'Hampshire Haulage Limited', address: 'Unit 14, Farnborough GU14 6XR', email: 'accounts@example.test' },
  });
  await new Promise((r) => setTimeout(r, 1000));

  if (received.length === 1) pass('an invoice with an email address was sent automatically, once');
  else fail(`expected exactly 1 message, the stub received ${received.length}`);

  const sent = received[0];
  if (sent?.subject === 'Your Mobile Tyre Champions Invoice #1022') {
    pass(`the subject is "${sent.subject}"`);
  } else {
    fail(`subject was ${JSON.stringify(sent?.subject)}`);
  }
  if (Array.isArray(sent?.to) ? sent.to[0] === 'accounts@example.test' : sent?.to === 'accounts@example.test') {
    pass('it went to the address entered on the invoice');
  } else {
    fail(`recipient was ${JSON.stringify(sent?.to)}`);
  }

  // --------------------------------------- 3. the attachment, byte for byte
  const attachment = sent?.attachments?.[0];
  if (attachment?.filename === 'MTC-Invoice-1022.pdf') pass('the attachment is named MTC-Invoice-1022.pdf');
  else fail(`attachment filename was ${JSON.stringify(attachment?.filename)}`);

  const download = await fetch(`${ORIGIN}/api/invoices/${mailedId}/pdf`, { headers: { cookie } });
  const storedBytes = Buffer.from(await download.arrayBuffer());
  const attachedBytes = Buffer.from(attachment?.content ?? '', 'base64');
  if (attachedBytes.length > 1000 && attachedBytes.equals(storedBytes)) {
    pass(`the attachment is the stored PDF, byte for byte (${attachedBytes.length} bytes)`);
  } else {
    fail(`attachment ${attachedBytes.length} bytes vs stored ${storedBytes.length} bytes`);
  }
  if (attachedBytes.subarray(0, 5).toString('latin1') === '%PDF-') pass('and it really is a PDF');
  else fail('the attachment does not begin with %PDF-');

  // ------------------------------------------------- 4. the history page
  await page.goto(`${ORIGIN}/dashboard/history`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const historyText = await page.locator('table').first().innerText().catch(() => '');
  if (/Email/i.test(await page.locator('thead').first().innerText().catch(() => ''))) {
    pass('the history table has an Email column');
  } else {
    fail('the history table has no Email column');
  }
  if (/No email provided/i.test(historyText)) pass('an invoice with no address reads "No email provided"');
  else fail('the "No email provided" state is not shown in the history');
  if (/\bSent\b/.test(historyText)) pass('and the emailed invoice reads "Sent"');
  else fail('the emailed invoice does not read "Sent" in the history');

  await page.screenshot({ path: `${SHOTS}/history-email-column-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // ------------------------------------------------ 5. a manual resend
  const resend = await api(`/api/invoices/${mailedId}/email`, {
    method: 'POST', body: JSON.stringify({ recipient: 'different@example.test' }),
  });
  if (resend.status === 429) {
    // The throttle is doing its job; wait it out rather than defeating it.
    await new Promise((r) => setTimeout(r, 21_000));
  }
  const resendAgain = resend.status === 429
    ? await api(`/api/invoices/${mailedId}/email`, {
        method: 'POST', body: JSON.stringify({ recipient: 'different@example.test' }),
      })
    : resend;

  if (resendAgain.status === 200) pass('a manual resend to a different address succeeded');
  else fail(`manual resend -> ${resendAgain.status} ${JSON.stringify(resendAgain.body).slice(0, 160)}`);

  const afterResend = await api(`/api/invoices/${mailedId}/email`);
  const deliveries = afterResend.body?.deliveries ?? [];
  if (deliveries.length === 2) pass('both attempts are in the history; the first was not overwritten');
  else fail(`expected 2 deliveries, found ${deliveries.length}`);
  if (deliveries[0]?.recipientOverridden === true && deliveries[1]?.recipientOverridden === false) {
    pass('the override is recorded on the resend and not on the automatic send');
  } else {
    fail('the recipient override was not recorded as an override');
  }
  if (afterResend.body?.invoiceEmail === 'accounts@example.test') {
    pass('and the finalised invoice still carries its original address');
  } else {
    fail(`the invoice email snapshot changed to ${JSON.stringify(afterResend.body?.invoiceEmail)}`);
  }

  // ------------------------------------------------ 6. a failed attempt
  refuseNext = true;
  await new Promise((r) => setTimeout(r, 21_000)); // past the resend throttle
  const refused = await api(`/api/invoices/${mailedId}/email`, { method: 'POST', body: JSON.stringify({}) });
  if (refused.status === 502 && refused.body?.ok === false) pass('a refused send is reported as a failure, not as a success');
  else fail(`refused send -> ${refused.status} ${JSON.stringify(refused.body).slice(0, 160)}`);

  const afterFailure = await api(`/api/invoices/${mailedId}`);
  if (afterFailure.body?.status === 'finalised' && afterFailure.body?.invoiceNumber === 1022) {
    pass('the invoice is still finalised, with its number, after the failure');
  } else {
    fail(`invoice after failure -> ${JSON.stringify(afterFailure.body).slice(0, 160)}`);
  }
  const stillDownloads = await fetch(`${ORIGIN}/api/invoices/${mailedId}/pdf`, { headers: { cookie } });
  if (stillDownloads.status === 200) pass('and its PDF still downloads');
  else fail(`PDF download after failure -> ${stillDownloads.status}`);

  // ------------------------------------------- 7. the Email Center
  await page.setViewportSize({ width: 1440, height: 980 });

  // The navbar item: it exists, it is labelled, and it goes where it says.
  await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
  const navLink = page.locator('a[href="/dashboard/email-center"]').first();
  if (await navLink.count() > 0) pass('the navbar carries an Email Center item');
  else fail('there is no Email Center item in the navbar');
  const navText = await navLink.innerText().catch(() => '');
  if (/Email Center/i.test(navText)) pass(`it is labelled "${navText.trim()}"`);
  else fail(`the navbar item reads ${JSON.stringify(navText)}`);

  // The dashboard widget's way through to the full page.
  const viewAll = page.locator('a[href="/dashboard/email-center"]:has-text("View all")').first();
  if (await viewAll.count() > 0) pass('the dashboard email panel has a View all link');
  else fail('the dashboard email panel has no View all link');

  await navLink.click();
  if (!(await waitForUrl(page, /email-center/))) fail('the navbar item did not navigate to the Email Center');
  await page.waitForTimeout(400);
  if (
    (await page
      .locator('nav a[href="/dashboard/email-center"][aria-current="page"], aside a[href="/dashboard/email-center"][aria-current="page"]')
      .count()) > 0
  ) {
    pass('and on the Email Center it is marked as the current page');
  } else {
    fail('the Email Center navbar item is not highlighted on its own page');
  }

  // The figures are the collection's, not a hardcoded set.
  const stats = (await api('/api/emails')).body;
  const centreText = await page.locator('main').innerText();
  const figureFor = (label) => {
    const m = new RegExp(label + '\\s*\\n\\s*(\\d+)', 'i').exec(centreText);
    return m ? Number(m[1]) : null;
  };
  const cards = {
    Submitted: figureFor('Submitted'),
    Delivered: figureFor('Delivered'),
    Pending: figureFor('Pending'),
    Failed: figureFor('Failed'),
    Bounced: figureFor('Bounced'),
  };
  if (
    cards.Submitted === stats.stats.submitted &&
    cards.Delivered === stats.stats.delivered &&
    cards.Pending === stats.stats.pending &&
    cards.Failed === stats.stats.failed &&
    cards.Bounced === stats.stats.bounced
  ) {
    pass(`all five figures match the database (${JSON.stringify(cards)})`);
  } else {
    fail(`cards ${JSON.stringify(cards)} do not match the database ${JSON.stringify(stats.stats)}`);
  }
  if (stats.total >= 3 && stats.rows.length === stats.total) {
    pass(`the table is showing ${stats.total} real delivery records`);
  } else {
    fail(`expected the seeded attempts to be listed; got total=${stats.total} rows=${stats.rows.length}`);
  }
  // An invoice with no address must not be counted as a failure anywhere.
  if (stats.stats.failed === 1 && stats.stats.total === stats.total) {
    pass('the invoice with no email address is counted nowhere, including not as failed');
  } else {
    fail(`figures suggest the no-email invoice was counted: ${JSON.stringify(stats.stats)}`);
  }

  await page.screenshot({ path: `${SHOTS}/email-center-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // Search, typed into the real box, resolved on the server.
  await page.fill('#email-search', '1022');
  await page.press('#email-search', 'Enter');
  if (!(await waitForUrl(page, /search=1022/))) {
    fail(`pressing Enter in the search box did not change the URL (it is ${page.url()})`);
  }
  await page.waitForTimeout(500);
  const byNumber = await page.locator('main').innerText();
  if (/#1022/.test(byNumber) && !/#1023/.test(byNumber)) pass('searching an invoice number narrows the table on the server');
  else fail('the invoice-number search did not narrow the table');

  await page.goto(`${ORIGIN}/dashboard/email-center?search=hampshire`, { waitUntil: 'networkidle' });
  if (/Hampshire Haulage/i.test(await page.locator('main').innerText())) pass('searching a customer name finds the attempt');
  else fail('the customer-name search found nothing');

  await page.goto(`${ORIGIN}/dashboard/email-center?search=different%40example.test`, { waitUntil: 'networkidle' });
  if (/different@example.test/.test(await page.locator('main').innerText())) pass('searching a recipient address finds the attempt');
  else fail('the recipient search found nothing');

  await page.goto(`${ORIGIN}/dashboard/email-center?search=nobody-at-all`, { waitUntil: 'networkidle' });
  if (/No emails match these filters/i.test(await page.locator('main').innerText())) {
    pass('a search that matches nothing shows an empty state, not an error');
  } else {
    fail('the empty state is not shown for a search that matches nothing');
  }
  await page.screenshot({ path: `${SHOTS}/email-center-empty-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // The filters.
  /**
   * The filters are judged on the table body alone.
   *
   * Reading the whole page here was wrong and silently so: the filter bar's own
   * <option> elements contain the words "Failed", "Manual" and "Automatic", so
   * an assertion against `main` passed whatever the table showed.
   */
  const tableText = () => page.locator('tbody').innerText().catch(() => '');

  await page.goto(`${ORIGIN}/dashboard/email-center?status=failed`, { waitUntil: 'networkidle' });
  const failedRows = await tableText();
  if (/Failed/.test(failedRows) && !/\bSent\b|Delivered/.test(failedRows)) {
    pass('the status filter returns only the failed attempt');
  } else {
    fail(`the status filter returned ${JSON.stringify(failedRows.slice(0, 120))}`);
  }

  await page.goto(`${ORIGIN}/dashboard/email-center?kind=automatic`, { waitUntil: 'networkidle' });
  const autoRows = await tableText();
  if (/Automatic/.test(autoRows) && !/Manual/.test(autoRows)) {
    pass('the type filter returns only automatic sends');
  } else {
    fail(`the automatic filter returned ${JSON.stringify(autoRows.slice(0, 120))}`);
  }

  await page.goto(`${ORIGIN}/dashboard/email-center?kind=manual`, { waitUntil: 'networkidle' });
  const manualRows = await tableText();
  if (/Manual/.test(manualRows) && !/Automatic/.test(manualRows)) {
    pass('and the manual filter returns only manual resends');
  } else {
    fail(`the manual filter returned ${JSON.stringify(manualRows.slice(0, 120))}`);
  }

  await page.goto(`${ORIGIN}/dashboard/email-center?from=2020-01-01&to=2020-01-02`, { waitUntil: 'networkidle' });
  if (/No emails match these filters/i.test(await page.locator('main').innerText())) {
    pass('a date range with nothing in it shows the empty state');
  } else {
    fail('the date-range filter did not apply');
  }

  // The detail panel.
  // Filtered to an accepted attempt: a refused one has no provider id, and
  // asking it for one would be testing the wrong row.
  await page.goto(`${ORIGIN}/dashboard/email-center?status=sent`, { waitUntil: 'networkidle' });
  await page.locator('tbody tr').first().locator('button:has-text("View")').click();
  await page.waitForTimeout(800);
  const detailText = await page.locator('body').innerText();
  const detailChecks = ['Invoice', 'Sent to', 'Subject', 'Status', 'Submitted', 'Previous attempts'];
  const missing = detailChecks.filter((label) => !new RegExp(label, 'i').test(detailText));
  if (missing.length === 0) pass('the detail panel shows the invoice, recipient, subject, status and history');
  else fail(`the detail panel is missing: ${missing.join(', ')}`);
  if (/stub-message-/.test(detailText)) pass('and it reports the provider message id it was given');
  else fail('the detail panel does not report the provider message id');
  await page.screenshot({ path: `${SHOTS}/email-center-detail-light-desktop-1440.png`, fullPage: true });
  shots += 1;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // A resend from the table: a new record, the old ones untouched.
  const thirdId = await issue({
    invoiceDate: '2026-12-06',
    customer: { name: 'Basingstoke Plant Hire', address: '7 Dummer Yard RG25 2AN', email: 'plant@example.test' },
  });
  await new Promise((r) => setTimeout(r, 1200));
  const beforeResend = (await api(`/api/invoices/${thirdId}/email`)).body?.deliveries ?? [];
  // Past the per-invoice throttle, which this page is deliberately subject to.
  await new Promise((r) => setTimeout(r, 21_000));

  await page.goto(`${ORIGIN}/dashboard/email-center?search=plant%40example.test`, { waitUntil: 'networkidle' });
  await page
    .locator('tbody tr')
    .first()
    .getByRole('button', { name: 'Resend', exact: true })
    .click();
  await page.waitForTimeout(600);
  const dialogText = await page.locator('body').innerText();
  if (/plant@example.test/.test(dialogText)) pass('the resend dialog shows the address it will use');
  else fail('the resend dialog does not show the recipient');
  if (/the invoice keeps the address it was issued with/i.test(dialogText)) {
    pass('and says plainly that an override does not change the invoice');
  } else {
    fail('the resend dialog does not explain what an override does');
  }
  await page.screenshot({ path: `${SHOTS}/email-center-resend-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // Override the address for this copy only.
  await page.fill('#resend-recipient', 'override@example.test');
  await page
    .locator('[role="dialog"]')
    .getByRole('button', { name: 'Send', exact: true })
    .click();
  await page.waitForTimeout(3000);
  const afterUiResend = (await api(`/api/invoices/${thirdId}/email`)).body ?? {};
  const uiDeliveries = afterUiResend.deliveries ?? [];
  if (uiDeliveries.length === beforeResend.length + 1) {
    pass('the resend added one record and left the earlier one in place');
  } else {
    fail(`expected ${beforeResend.length + 1} records, found ${uiDeliveries.length}`);
  }
  if (uiDeliveries[0]?.recipient === 'override@example.test' && uiDeliveries[0]?.recipientOverridden === true) {
    pass('the override is recorded on the new record');
  } else {
    fail(`the new record reads ${JSON.stringify(uiDeliveries[0]?.recipient)}`);
  }
  if (afterUiResend.invoiceEmail === 'plant@example.test') {
    pass("and the finalised invoice's own email snapshot is unchanged");
  } else {
    fail(`the invoice snapshot changed to ${JSON.stringify(afterUiResend.invoiceEmail)}`);
  }

  /**
   * Paging, in the browser, on the smallest page the schema allows.
   *
   * The query schema's floor is five rows a page -- a floor worth having,
   * because a page size taken from a URL is a way to ask the server for one
   * row at a time ten thousand times. So the fixture has to produce more than
   * five records rather than the page being made artificially small.
   */
  for (const n of [1, 2, 3]) {
    await issue({
      invoiceDate: '2026-12-07',
      customer: {
        name: `Paging Fixture ${n} Ltd.`,
        address: `${n} Pagination Row, Aldershot GU11 1AA`,
        email: `paging${n}@example.test`,
      },
    });
  }
  await new Promise((r) => setTimeout(r, 1500));

  const paged = await api('/api/emails?pageSize=5');
  if (paged.body?.total >= 7 && paged.body.pageCount >= 2 && paged.body.rows.length === 5) {
    pass(`the server pages the results (${paged.body.total} records, ${paged.body.pageCount} pages)`);
  } else {
    fail(`paging -> ${JSON.stringify(paged.body?.stats ? { total: paged.body.total, pageCount: paged.body.pageCount } : paged.body).slice(0, 160)}`);
  }

  await page.goto(`${ORIGIN}/dashboard/email-center?pageSize=5`, { waitUntil: 'networkidle' });
  const firstPageRows = await page.locator('tbody tr').allInnerTexts();
  await page.click('button:has-text("Next")');
  if (!(await waitForUrl(page, /page=2/, 30_000))) {
    fail(`Next did not move to page 2 (the URL is ${page.url()})`);
  }
  await page.waitForTimeout(600);
  const secondPageRows = await page.locator('tbody tr').allInnerTexts();
  const overlap = secondPageRows.filter((row) => firstPageRows.includes(row));
  if (firstPageRows.length === 5 && secondPageRows.length > 0 && overlap.length === 0) {
    pass('Next shows a different set of rows, so paging is real and nothing repeats');
  } else {
    fail(`page 1 had ${firstPageRows.length} rows, page 2 had ${secondPageRows.length}, ${overlap.length} repeated`);
  }
  if (/Showing/.test(await page.locator('main').innerText())) {
    pass('and the control says which records are being shown');
  } else {
    fail('the pagination control does not say which records are shown');
  }
  await page.screenshot({ path: `${SHOTS}/email-center-page-2-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // ------------------------------- 8. the preview and the test email
  await page.setViewportSize({ width: 1440, height: 980 });

  // The three sections exist and are reachable.
  await page.goto(`${ORIGIN}/dashboard/email-center`, { waitUntil: 'networkidle' });
  const tabs = await page.locator('[role="tablist"] [role="tab"]').allInnerTexts();
  if (tabs.length === 3 && /Email history/i.test(tabs[0]) && /Template preview/i.test(tabs[1]) && /Test email/i.test(tabs[2])) {
    pass(`the Email Center has three sections: ${tabs.map((t) => t.trim()).join(', ')}`);
  } else {
    fail(`sections were ${JSON.stringify(tabs)}`);
  }

  // The route has a loading state, which is what makes a click on a tab or a
  // page number commit immediately instead of appearing to do nothing while
  // the server counts.
  const slow = await fetch(`${ORIGIN}/dashboard/email-center`, { headers: { cookie, RSC: '1' } })
    .then((r) => r.status)
    .catch(() => 0);
  if (slow === 200) pass('the Email Center answers an RSC navigation request');
  else fail(`an RSC navigation request returned ${slow}`);

  // The tabs are real links, and they point where their labels say.
  const tabHrefs = await page.locator('[role="tablist"] [role="tab"]').evaluateAll((els) =>
    els.map((el) => `${el.textContent?.trim()} -> ${el.getAttribute('href')}`),
  );
  if (
    tabHrefs.some((t) => /Template preview -> .*tab=preview/.test(t)) &&
    tabHrefs.some((t) => /Test email -> .*tab=test/.test(t))
  ) {
    pass('each section is a real link to its own URL');
  } else {
    fail(`the section links are ${JSON.stringify(tabHrefs)}`);
  }

  await page.locator('[role="tab"]:has-text("Template preview")').click();
  if (await waitForUrl(page, /tab=preview/, 30_000)) {
    pass('clicking the Template preview tab opens it');
  } else {
    fail(`clicking the Template preview tab left the URL at ${page.url()}`);
  }

  // The template preview: the REAL template, in an iframe, at three widths.
  // Opened by URL so this section stands on its own.
  await page.goto(`${ORIGIN}/dashboard/email-center?tab=preview`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  const frame = page.frameLocator('iframe[title*="Invoice email preview"]');
  const frameBody = await frame.locator('body').innerText().catch(() => '');
  if (/attached to this email/i.test(frameBody) && /Invoice #1001/i.test(frameBody)) {
    pass('the preview renders the real invoice email template');
  } else {
    fail(`the preview did not render the template: ${JSON.stringify(frameBody.slice(0, 120))}`);
  }
  if (/Sample Customer \(Example Ltd\.\)/.test(frameBody) && /SA99 MPL/.test(frameBody)) {
    pass('with clearly fictional sample details');
  } else {
    fail('the preview is not using the fictional sample details');
  }
  if (/576\.00/.test(frameBody) && /200\.00/.test(frameBody) && /376\.00/.test(frameBody)) {
    pass('and the sample figures obey the invoice rules (576.00 total, 200.00 paid, 376.00 due)');
  } else {
    fail('the sample figures are not those of the shared sample model');
  }

  for (const [label, expected] of [['Desktop', 760], ['Tablet', 600], ['Mobile', 375]]) {
    await page.locator(`[role="group"][aria-label="Preview width"] button:has-text("${label}")`).click();
    await page.waitForTimeout(350);
    const box = await page.locator('iframe[title*="Invoice email preview"]').boundingBox();
    const width = Math.round(box?.width ?? 0);
    // Capped at the container, so a wide frame on a narrow page cannot push
    // the dashboard sideways. At 1440 the container is wider than 760.
    if (Math.abs(width - expected) <= 2) pass(`the ${label.toLowerCase()} preview is ${width}px wide`);
    else fail(`the ${label.toLowerCase()} preview measured ${width}px, expected ${expected}px`);

    const m = await measure(page);
    judge(`email-preview-${label.toLowerCase()} light desktop-1440`, m);
    await page.screenshot({ path: `${SHOTS}/email-preview-${label.toLowerCase()}-light-desktop-1440.png`, fullPage: true });
    shots += 1;
  }

  // The plain-text alternative is shown from the same render.
  await page.locator('button:has-text("Show the plain-text version")').click();
  await page.waitForTimeout(300);
  const textVersion = await page.locator('pre').innerText().catch(() => '');
  if (/Invoice number: #1001/.test(textVersion) && /Balance due/.test(textVersion)) {
    pass('the plain-text alternative is shown from the same template');
  } else {
    fail('the plain-text alternative is missing or empty');
  }

  // Send Test Email. Nothing may be sent until an address is typed and confirmed.
  const beforeTest = (await api('/api/emails')).body.stats;
  const stubBefore = received.length;

  await page.goto(`${ORIGIN}/dashboard/email-center?tab=test`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  if (received.length === stubBefore) pass('opening the Test email section sent nothing');
  else fail('opening the Test email section sent a message');

  const recipientField = page.locator('#test-recipient');
  if ((await recipientField.inputValue()) === '') pass('and the recipient field starts empty');
  else fail('the recipient field is pre-filled, so a stray click could send');

  // A malformed address is refused before anything leaves.
  await recipientField.fill('not-an-address');
  await page.locator('button:has-text("Send test email")').click();
  await page.waitForTimeout(400);
  if (/valid email address/i.test(await page.locator('main').innerText())) {
    pass('a malformed address is refused with a message, not sent');
  } else {
    fail('a malformed address did not produce validation feedback');
  }
  if (received.length === stubBefore) pass('and nothing was submitted');
  else fail('a malformed address still produced a message');

  // A good address asks for confirmation first.
  await recipientField.fill('admin-test@example.test');
  await page.locator('button:has-text("Send test email")').click();
  await page.waitForTimeout(400);
  const confirmText = await page.locator('main').innerText();
  if (/Send a test email to this address\?/i.test(confirmText) && /admin-test@example\.test/.test(confirmText)) {
    pass('a valid address asks for confirmation and shows the address');
  } else {
    fail('the confirmation step did not appear');
  }
  if (received.length === stubBefore) pass('and still nothing has been sent');
  else fail('the confirmation step sent the message anyway');
  await page.screenshot({ path: `${SHOTS}/email-test-confirm-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  await page.locator('button:has-text("Yes, send it")').click();
  await page.waitForTimeout(3500);
  if (received.length === stubBefore + 1) pass('confirming sent exactly one test message');
  else fail(`expected 1 test message, the stub received ${received.length - stubBefore}`);

  const test = received[received.length - 1];
  if (test?.subject === '[TEST] Mobile Tyre Champions Invoice Email Preview') {
    pass(`the test subject is "${test.subject}"`);
  } else {
    fail(`the test subject was ${JSON.stringify(test?.subject)}`);
  }
  if (/TEST EMAIL/.test(test?.html ?? '') && /not a real invoice/i.test(test?.html ?? '')) {
    pass('and the body states plainly that it is a test and not a real invoice');
  } else {
    fail('the test email does not say that it is a test');
  }
  if (/Sample Customer/.test(test?.html ?? '') && !/Hampshire Haulage/.test(test?.html ?? '')) {
    pass('it carries fictional sample details and no customer data');
  } else {
    fail('the test email contains customer data');
  }
  const sampleAttachment = test?.attachments?.[0];
  const sampleBytes = Buffer.from(sampleAttachment?.content ?? '', 'base64');
  if (sampleAttachment?.filename === 'MTC-Invoice-1001-SAMPLE.pdf' && sampleBytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    pass(`the attachment is a sample PDF (${sampleAttachment.filename}, ${sampleBytes.length} bytes)`);
  } else {
    fail(`the sample attachment was ${JSON.stringify(sampleAttachment?.filename)}`);
  }

  if (/Test email submitted/i.test(await page.locator('main').innerText())) {
    pass('the page reports success');
  } else {
    fail('the page did not report the test as submitted');
  }
  await page.screenshot({ path: `${SHOTS}/email-test-sent-light-desktop-1440.png`, fullPage: true });
  shots += 1;

  // The figures: the test counted on its own, the customer ones untouched.
  const afterTest = (await api('/api/emails')).body.stats;
  if (
    afterTest.submitted === beforeTest.submitted &&
    afterTest.failed === beforeTest.failed &&
    afterTest.bounced === beforeTest.bounced &&
    afterTest.total === beforeTest.total
  ) {
    pass('the customer figures did not move');
  } else {
    fail(`customer figures changed: ${JSON.stringify(beforeTest)} -> ${JSON.stringify(afterTest)}`);
  }
  if (afterTest.test.submitted === beforeTest.test.submitted + 1 && afterTest.test.total === beforeTest.test.total + 1) {
    pass(`and the admin test figures did (${afterTest.test.submitted} submitted)`);
  } else {
    fail(`test figures did not move: ${JSON.stringify(afterTest.test)}`);
  }

  // A second press inside the minute is refused.
  await page.goto(`${ORIGIN}/dashboard/email-center?tab=test`, { waitUntil: 'networkidle' });
  await page.fill('#test-recipient', 'admin-test@example.test');
  await page.locator('button:has-text("Send test email")').click();
  await page.waitForTimeout(300);
  await page.locator('button:has-text("Yes, send it")').click();
  await page.waitForTimeout(2500);
  if (received.length === stubBefore + 1) pass('a second test inside the minute is refused and nothing is sent');
  else fail('the test throttle did not hold');
  if (/wait a minute/i.test(await page.locator('main').innerText())) pass('and the refusal is explained on the page');
  else fail('the throttle refusal is not explained on the page');

  // It is in the history, marked as a test, filterable, and not resendable.
  await page.goto(`${ORIGIN}/dashboard/email-center?kind=admin-test`, { waitUntil: 'networkidle' });
  const testRows = await page.locator('tbody').innerText().catch(() => '');
  if (/Admin test/.test(testRows) && /admin-test@example\.test/.test(testRows)) {
    pass('the test appears in the history, labelled Admin test');
  } else {
    fail(`the admin-test filter showed ${JSON.stringify(testRows.slice(0, 120))}`);
  }
  if (/Test email/.test(testRows) && !/#10/.test(testRows)) {
    pass('with no invoice number, because it has no invoice');
  } else {
    fail('the test row claims an invoice');
  }
  const resendOnTest = await page.locator('tbody tr').first().getByRole('button', { name: 'Resend', exact: true }).count();
  if (resendOnTest === 0) pass('and it offers no Resend, because resending a test is not a thing');
  else fail('a test row offers Resend');

  // ------------------------------------------- 9. both themes, both pages
  const PAGES = [
    { path: `/dashboard/invoices/${mailedId}`, label: 'invoice-email-section' },
    { path: `/dashboard/invoices/${silentId}`, label: 'invoice-no-email' },
    { path: '/dashboard/history', label: 'history' },
    { path: '/dashboard', label: 'dashboard-email-panel' },
    { path: '/dashboard/email-center', label: 'email-center' },
    { path: '/dashboard/email-center?status=failed', label: 'email-center-filtered' },
    { path: '/dashboard/email-center?tab=preview', label: 'email-center-preview' },
    { path: '/dashboard/email-center?tab=test', label: 'email-center-test' },
  ];

  for (const theme of ['light', 'dark']) {
    await page.goto(`${ORIGIN}/dashboard`, { waitUntil: 'networkidle' });
    await page.evaluate((t) => window.localStorage.setItem('mtc-theme', t), theme);
    await page.reload({ waitUntil: 'networkidle' });

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      for (const target of PAGES) {
        await page.goto(ORIGIN + target.path, { waitUntil: 'networkidle' });
        await page.waitForTimeout(300);
        const m = await measure(page);
        const bg = parseRGB(m.bodyBackground);
        const darkPaint = bg ? luminance(bg) < 0.2 : false;
        if (theme === 'dark' && !(m.dark && darkPaint)) {
          fail(`${target.label} ${theme} ${vp.name}: theme not applied (${m.bodyBackground})`);
        } else if (theme === 'light' && (m.dark || darkPaint)) {
          fail(`${target.label} ${theme} ${vp.name}: dark theme leaked in`);
        } else {
          pass(`${target.label} ${theme} ${vp.name}: theme applied`);
        }
        judge(`${target.label} ${theme} ${vp.name}`, m);
        await page.screenshot({ path: `${SHOTS}/${target.label}-${theme}-${vp.name}.png`, fullPage: true });
        shots += 1;
      }
    }
  }

  // The invoice with no e-mail must say so, and say nothing alarming.
  await page.setViewportSize({ width: 1440, height: 980 });
  await page.goto(`${ORIGIN}/dashboard/invoices/${silentId}`, { waitUntil: 'networkidle' });
  const silentText = await page.locator('body').innerText();
  if (/No customer email was provided/i.test(silentText)) {
    pass('the invoice page states plainly that no customer email was provided');
  } else {
    fail('the no-email invoice page does not state that no address was provided');
  }
  if (!/failed|error|problem/i.test(silentText.split('No customer email was provided')[1]?.slice(0, 400) ?? '')) {
    pass('and shows no failure or error wording around it');
  } else {
    fail('the no-email invoice page shows failure wording');
  }

  // ------------------------------------------------------ 10. the console
  if (consoleProblems.length === 0) pass('no console error and no hydration warning in either theme');
  else fail(`console reported ${consoleProblems.length}: ${consoleProblems.slice(0, 4).join(' | ')}`);

  // Final tally of what the stub actually saw.
  console.log(`MAIL stub received ${received.length} message(s) in total; none left this machine.`);
} catch (err) {
  failures += 1;
  console.error('MAIL ERROR', err);
  // What the browser was complaining about matters more than the stack: a
  // timeout waiting for a navigation is usually a page whose JavaScript threw
  // during hydration, and the console says which.
  if (consoleProblems.length) {
    console.error('MAIL CONSOLE at failure:');
    for (const problem of consoleProblems.slice(0, 10)) console.error('  ' + problem);
  } else {
    console.error('MAIL CONSOLE at failure: nothing reported');
  }
} finally {
  if (browser) await browser.close().catch(() => undefined);
  stopServer(server);
  await new Promise((r) => stub.close(r));
  await rs.stop();
}

console.log(
  failures === 0
    ? `\nMAIL ALL PASS (${checks} checks, ${shots} screenshots in ${SHOTS}/)`
    : `\nMAIL ${failures} FAILURE(S) of ${checks} checks (${shots} screenshots in ${SHOTS}/)`,
);
process.exit(failures === 0 ? 0 : 1);
