/**
 * Local smoke test: start an in-memory MongoDB, start the production server
 * against it, register the first administrator, sign in, and fetch every page.
 * Nothing touches a real database.
 *
 * This is the one check that exercises the built application end to end --
 * middleware, server components, the same-origin check and the real cookie jar
 * -- which the unit tests, driving route handlers directly, cannot.
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';

const PORT = Number(process.env.SMOKE_PORT ?? 3111);

/**
 * Refuse to start if the port is taken.
 *
 * Without this, a leftover server from an earlier run answers the requests and
 * the script silently tests stale code -- or hangs waiting on a server it never
 * started. Failing here with a clear message is much easier to act on.
 */
await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', (err) =>
    reject(
      new Error(
        err.code === 'EADDRINUSE'
          ? `Port ${PORT} is already in use. Stop whatever is listening on it (an earlier smoke run, perhaps) and try again, or set SMOKE_PORT.`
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

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
const uri = rs.getUri();
console.log('SMOKE mongo', uri);

const env = {
  ...process.env,
  MONGODB_URI: uri,
  MONGODB_DB_NAME: 'mtc_invoice_generator_smoke',
  SESSION_SECRET: 'smoke-test-session-secret-at-least-32-characters',
  APP_URL: `http://127.0.0.1:${PORT}`,
  PORT: String(PORT),
  NODE_ENV: 'production',
};

const server = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['next', 'start', '-p', String(PORT)], {
  env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32',
});
server.stdout.on('data', (d) => process.stdout.write('[next] ' + d));
server.stderr.on('data', (d) => process.stderr.write('[next:err] ' + d));

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/login`);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('server did not start');
}

let failures = 0;
try {
  await waitForServer();

  // The same-origin check rejects a state-changing request with no Origin, so
  // every POST below sends one, exactly as a browser would.
  const ORIGIN = `http://127.0.0.1:${PORT}`;
  const postHeaders = { 'Content-Type': 'application/json', Origin: ORIGIN };

  // First administrator: no token, open only because the database is empty.
  const register = await fetch(ORIGIN + '/api/auth/register', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Smoke Admin',
      email: 'smoke@example.com',
      password: 'SmokePassword12',
      confirmPassword: 'SmokePassword12',
    }),
  });
  console.log('SMOKE register', register.status, register.status === 201 ? 'created' : 'UNEXPECTED');
  if (register.status !== 201) failures += 1;

  // Registering must not sign anyone in.
  if ((register.headers.getSetCookie?.() ?? []).some((c) => c.startsWith('mtc_session='))) {
    console.log('SMOKE FAIL registration issued a session cookie');
    failures += 1;
  }

  // And the door must be shut behind it.
  const second = await fetch(ORIGIN + '/api/auth/register', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'Second Admin',
      email: 'second@example.com',
      password: 'SmokePassword12',
      confirmPassword: 'SmokePassword12',
    }),
  });
  console.log('SMOKE register-again', second.status, second.status === 409 ? 'refused' : 'UNEXPECTED');
  if (second.status !== 409) failures += 1;

  const loginRes = await fetch(ORIGIN + '/api/auth/login', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({ email: 'smoke@example.com', password: 'SmokePassword12' }),
  });
  const cookie = (loginRes.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  console.log('SMOKE login', loginRes.status, cookie ? 'cookie ok' : 'NO COOKIE');

  if (!cookie) failures += 1;

  // A draft, so the list pages have a row and the detail page has a target.
  const draft = await fetch(ORIGIN + '/api/invoices', {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-03',
      vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Transit', colour: 'White' },
      customer: { name: 'Smoke Customer', address: '1 Street' },
      items: [{ partNumber: 'T', description: 'Tyre', quantity: '4', price: '55.00' }],
      amountPaid: '0',
    }),
  });
  const { id } = await draft.json();
  console.log('SMOKE draft', draft.status, id);

  // Finalise it. The calculation rule is confirmed by default, so this must
  // succeed out of the box -- and the figures must follow the confirmed rule.
  const finalise = await fetch(`${ORIGIN}/api/invoices/${id}/finalise`, {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-03',
      vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Transit', colour: 'White' },
      customer: { name: 'Smoke Customer', address: '1 Street' },
      items: [
        { partNumber: 'T', description: 'Tyre', quantity: '4', price: '55.00' },
        { partNumber: '', description: 'Fitting', quantity: '2.5', price: '12.34' },
      ],
      amountPaid: '100.00',
      confirmed: true,
    }),
  });
  const issued = await finalise.json().catch(() => ({}));
  const numberOk = finalise.status === 200 && issued.invoiceNumber === 1021;
  if (!numberOk) failures += 1;
  console.log(`SMOKE ${numberOk ? 'PASS' : 'FAIL'} finalise -> ${finalise.status} #${issued.invoiceNumber}`);

  // Gross = Value, total = sum of Gross, no tax, balance = total - paid.
  // 4 x 55.00 = 220.00; 2.5 x 12.34 = 30.85; total 250.85; paid 100.00; due 150.85.
  // The finalise response carries only the number and status, so the stored
  // figures are read back through the invoice endpoint -- which is also what the
  // detail page renders from.
  const detail = await fetch(`${ORIGIN}/api/invoices/${id}`, { headers: { cookie } });
  // The render model is exactly what the preview and the PDF are drawn from, so
  // checking it checks what the customer sees.
  const figures = (await detail.json().catch(() => ({}))).model ?? {};
  const items = Array.isArray(figures.items) ? figures.items : [];
  const grossSum = items.reduce((sum, i) => sum + i.grossPence, 0);
  const valueSum = items.reduce((sum, i) => sum + i.valuePence, 0);
  const expected = { total: 25085, grossSum: 25085, valueSum: 25085, paid: 10000, balance: 15085 };
  const actual = {
    total: figures.totalAmountPence,
    grossSum,
    valueSum,
    paid: figures.amountPaidPence,
    balance: figures.balanceDuePence,
  };
  // Per line, Gross must equal Value.
  const linesOk = items.length === 2 && items.every((i) => i.grossPence === i.valuePence);
  if (!linesOk) {
    failures += 1;
    console.log('SMOKE FAIL per-line Gross does not equal Value');
  } else {
    console.log('SMOKE PASS per-line Gross equals Value on every line');
  }
  const figuresOk = Object.keys(expected).every((k) => actual[k] === expected[k]);
  if (!figuresOk) failures += 1;
  console.log(
    `SMOKE ${figuresOk ? 'PASS' : 'FAIL'} figures total=${actual.total} grossSum=${actual.grossSum} valueSum=${actual.valueSum} paid=${actual.paid} balance=${actual.balance}`,
  );

  // The PDF must exist and be a real PDF.
  const pdf = await fetch(`${ORIGIN}/api/invoices/${id}/pdf`, { headers: { cookie } });
  const bytes = pdf.ok ? Buffer.from(await pdf.arrayBuffer()) : Buffer.alloc(0);
  const pdfOk = pdf.ok && bytes.subarray(0, 5).toString() === '%PDF-' && bytes.length > 10_000;
  if (!pdfOk) failures += 1;
  console.log(`SMOKE ${pdfOk ? 'PASS' : 'FAIL'} pdf -> ${pdf.status} ${bytes.length} bytes`);

  // A draft that stays a draft, so the editor route has a live target.
  const draft2 = await fetch(ORIGIN + '/api/invoices', {
    method: 'POST',
    headers: { ...postHeaders, cookie },
    body: JSON.stringify({
      invoiceDate: '2026-12-03',
      vehicle: { registrationNumber: 'ZZ99 ZZZ', vehicleModel: 'Sprinter', colour: 'Silver' },
      customer: { name: 'Draft Customer', address: '2 Street' },
      items: [{ partNumber: 'D', description: 'Draft line', quantity: '1', price: '10.00' }],
      amountPaid: '0',
    }),
  });
  const { id: id2 } = await draft2.json();
  console.log('SMOKE draft2', draft2.status, id2);

  const pages = [
    '/', '/login', '/register',
    '/dashboard',
    '/dashboard/invoices/new', '/dashboard/history', '/dashboard/drafts',
    '/dashboard/settings', '/dashboard/settings/password', '/dashboard/users',
    `/dashboard/invoices/${id}`, `/dashboard/invoices/${id}/edit`,
    '/dashboard/history?search=smoke&status=draft&payment=outstanding&month=12&year=2026&page=1',
    '/dashboard/history?page=abc&pageSize=9999',
    '/dashboard/drafts?mine=0',
    '/dashboard/users?search=smoke&status=active&role=superadmin&page=1',
    '/dashboard/users?page=abc&pageSize=9999',
    '/no-such-page',
  ];

  for (const p of pages) {
    const res = await fetch(ORIGIN + p, { headers: { cookie }, redirect: 'manual' });
    const body = res.status < 400 ? await res.text() : '';
    const broken = body.includes('Something went wrong') || body.includes('Application error');
    const expected = p === '/no-such-page' ? [404] : [200, 307, 308];
    const ok = expected.includes(res.status) && !broken;
    if (!ok) failures += 1;
    console.log(`SMOKE ${ok ? 'PASS' : 'FAIL'} ${res.status} ${p}${broken ? ' (error boundary)' : ''}`);
  }
  /**
   * The reported 404 regression: a DRAFT's editor must answer 200 at the
   * /dashboard-prefixed path, and the unprefixed path must not exist. The
   * listing used to link to the second one, which is why clicking Edit on a
   * draft 404'd while the page itself was perfectly fine.
   */
  const draftEdit = await fetch(`${ORIGIN}/dashboard/invoices/${id2}/edit`, {
    headers: { cookie },
    redirect: 'manual',
  });
  const draftEditOk = draftEdit.status === 200;
  if (!draftEditOk) failures += 1;
  console.log(
    `SMOKE ${draftEditOk ? 'PASS' : 'FAIL'} draft editor /dashboard/invoices/<id>/edit -> ${draftEdit.status}`,
  );

  const unprefixed = await fetch(`${ORIGIN}/invoices/${id2}/edit`, {
    headers: { cookie },
    redirect: 'manual',
  });
  const unprefixedOk = unprefixed.status === 404;
  if (!unprefixedOk) failures += 1;
  console.log(
    `SMOKE ${unprefixedOk ? 'PASS' : 'FAIL'} unprefixed /invoices/<id>/edit -> ${unprefixed.status} (the reported URL; 404 is correct, the link was wrong)`,
  );

  // A protected page with no cookie must not render; it must redirect to /login.
  for (const p of ['/dashboard', '/dashboard/users', '/dashboard/history']) {
    const res = await fetch(ORIGIN + p, { redirect: 'manual' });
    const location = res.headers.get('location') ?? '';
    const ok = (res.status === 307 || res.status === 308) && location.includes('/login');
    if (!ok) failures += 1;
    console.log(`SMOKE ${ok ? 'PASS' : 'FAIL'} anonymous ${p} -> ${res.status} ${location}`);
  }

  // An API route must answer JSON 401, not an HTML redirect.
  const apiAnon = await fetch(ORIGIN + '/api/users', { redirect: 'manual' });
  const apiJson = (apiAnon.headers.get('content-type') ?? '').includes('application/json');
  const apiOk = apiAnon.status === 401 && apiJson;
  if (!apiOk) failures += 1;
  console.log(`SMOKE ${apiOk ? 'PASS' : 'FAIL'} anonymous /api/users -> ${apiAnon.status}`);

  // A cross-origin POST carrying a valid cookie must still be refused.
  const crossOrigin = await fetch(ORIGIN + '/api/invoices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example', cookie },
    body: JSON.stringify({ invoiceDate: '2026-12-03', items: [], amountPaid: '0' }),
  });
  const csrfOk = crossOrigin.status === 403;
  if (!csrfOk) failures += 1;
  console.log(`SMOKE ${csrfOk ? 'PASS' : 'FAIL'} cross-origin POST -> ${crossOrigin.status}`);
} catch (err) {
  failures += 1;
  console.error('SMOKE ERROR', err);
} finally {
  /**
   * On Windows the server was started through npx.cmd with a shell, so
   * server.kill() reaches cmd.exe and leaves the Node process behind -- still
   * holding the port, so the next run cannot start. taskkill /T takes the whole
   * tree.
   */
  if (process.platform === 'win32' && server.pid) {
    spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill();
  }
  await rs.stop();
}
console.log(failures === 0 ? 'SMOKE ALL PASS' : `SMOKE ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
