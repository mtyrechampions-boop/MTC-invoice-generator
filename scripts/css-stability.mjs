/**
 * CSS stability: reproduce the fault, then prove the fix.
 *
 * THE FAULT
 *
 * The dashboard intermittently rendered as unstyled HTML -- default typography,
 * underlined links, no cards, no backgrounds -- at localhost:3000, and a refresh
 * did not cure it.
 *
 * THE CAUSE, measured not guessed
 *
 * `next dev` serves the application out of its build directory and holds that
 * directory's manifests in memory: the hashed stylesheet URL it has already put
 * in the markup, and the client-component manifest it needs to render a page at
 * all. `next build` deletes that directory and writes a fresh one with different
 * hashes. The dev server is not told, so from that moment it serves markup
 * pointing at a stylesheet that does not exist -- and, worse, cannot resolve its
 * own client components, so parts of the page stop rendering. It stays broken
 * until the dev server restarts, which is why a refresh did not help and why it
 * looked random.
 *
 * This project made the collision easy to hit: the verification scripts all run
 * a production build, and before the fix they all built into `.next`.
 *
 * THE FIX
 *
 * next.config.mjs reads NEXT_DIST_DIR, and every script that builds sets it to
 * `.next-verify`. `.next` now belongs to the dev server alone.
 *
 * WHAT THIS SCRIPT DOES
 *
 * Test 1  first load is styled
 * Test 2  hard refresh, cache disabled
 * Test 3  navigation between every dashboard route
 * Test 4  direct access to every dashboard route in a fresh tab
 * Test 5  a build into the ISOLATED directory does not disturb the dev server
 * Test 6  repeated refresh and navigation
 * Test 7  no failed stylesheet or static-asset request, correct content types
 * Test 8  no console errors, no hydration warnings
 * Test 9  the production server serves its styles too
 * Test 10 the regression itself: a build into `.next` DOES break the dev server
 *
 * Test 10 is the point of the whole file. It asserts the fault is real and that
 * the fix is the directory separation, not a coincidence -- so if someone later
 * removes `distDir` from next.config.mjs, test 5 starts failing and says why.
 *
 * WHY THIS REFUSES TO RUN BESIDE A DEV SERVER
 *
 * Everything above is done to `.next`: this script starts its own dev server on
 * that directory, test 10 builds on top of it, and the run ends by deleting it.
 * That is safe when the directory belongs to this run and to nothing else. It is
 * destructive when a developer already has `next dev` open on it, because that
 * server keeps its manifests in memory and carries on serving markup that points
 * at files this run has removed -- the very fault diagnosed here, inflicted on a
 * working session rather than demonstrated in a controlled one. It has happened
 * in this project, twice.
 *
 * So the first thing the script does, before touching a file, opening a port or
 * starting a database, is refuse to run while a Next server of this project is
 * alive. It does not stop that server: killing someone's session to run a
 * verification would be its own kind of rude. See scripts/lib/dev-server-guard.mjs.
 *
 *   npm run verify:css
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureVerifyBuild, VERIFY_DIST_DIR, stopServer } from './lib/verify-build.mjs';
import { requireNoProjectNextServer } from './lib/dev-server-guard.mjs';

const PORT = Number(process.env.CSS_PORT ?? 3151);
const PROD_PORT = PORT + 1;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PROD_ORIGIN = `http://127.0.0.1:${PROD_PORT}`;
const SHOTS = '.css-check';

const ROUTES = [
  '/dashboard',
  '/dashboard/invoices/new',
  '/dashboard/history',
  '/dashboard/drafts',
  '/dashboard/settings',
  '/dashboard/users',
];

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const useShell = process.platform === 'win32';

let failures = 0;
function report(ok, name, detail = '') {
  if (!ok) failures += 1;
  console.log(`CSS ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`);
}

// Before anything at all: no ports opened, no directories removed, no database
// started, no process touched. If this refuses, the repository is exactly as it
// was a moment ago.
await requireNoProjectNextServer({ distDir: '.next', script: 'npm run verify:css' });

for (const p of [PORT, PROD_PORT]) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error(`Port ${p} is in use. Stop it, or set CSS_PORT.`)));
    probe.once('listening', () => probe.close(resolve));
    probe.listen(p);
  });
}

rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });

function baseEnv(extra) {
  const env = {
    ...process.env,
    MONGODB_URI: rs.getUri(),
    MONGODB_DB_NAME: 'mtc_css_stability',
    SESSION_SECRET: 'css-stability-session-secret-at-least-32-characters',
    CLOUDINARY_CLOUD_NAME: '',
    CLOUDINARY_API_KEY: '',
    CLOUDINARY_API_SECRET: '',
    ...extra,
  };
  return env;
}

// The dev server, on the default .next, exactly as a developer runs it.
const devEnv = baseEnv({ APP_URL: ORIGIN, PORT: String(PORT) });
delete devEnv.NODE_ENV;
delete devEnv.NEXT_DIST_DIR;

const dev = spawn(npx, ['next', 'dev', '-p', String(PORT)], {
  env: devEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: useShell,
});
dev.stderr.on('data', () => {});
dev.stdout.on('data', () => {});

let prod = null;
let browser = null;

async function waitUp(origin, path = '/login') {
  for (let i = 0; i < 120; i += 1) {
    try {
      const r = await fetch(origin + path, { redirect: 'manual' });
      if (r.status < 500) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** Run a production build into a named directory and wait for it. */
async function buildInto(dir) {
  const code = await new Promise((done) => {
    const child = spawn(npx, ['next', 'build'], {
      env: { ...process.env, NODE_ENV: 'production', NEXT_DIST_DIR: dir },
      stdio: ['ignore', 'ignore', 'ignore'],
      shell: useShell,
    });
    child.on('exit', done);
  });
  return code === 0;
}

/**
 * What the browser actually ended up with.
 *
 * The signals are the ones that cannot be absent from a working page: whether a
 * stylesheet is linked, how many rules the document holds, and the computed
 * background of the body. An earlier version of this check asked a button for
 * its background colour and read `null` -- which happens when the button is not
 * in the document at all, i.e. the worst case -- as "styled".
 */
async function measure(page, url, { reload = false } = {}) {
  const badRequests = [];
  const consoleErrors = [];
  const onResponse = (r) => {
    const u = r.url();
    if (!u.includes('/_next/')) return;
    if (r.status() >= 400) badRequests.push(`${r.status()} ${u.replace(ORIGIN, '')}`);
    else if (u.includes('.css')) {
      const type = r.headers()['content-type'] ?? '';
      if (!type.includes('text/css')) badRequests.push(`wrong type ${type} ${u.replace(ORIGIN, '')}`);
    }
  };
  const onConsole = (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200));
  };
  page.on('response', onResponse);
  page.on('console', onConsole);
  try {
    if (reload) await page.reload({ waitUntil: 'networkidle' });
    else await page.goto(url, { waitUntil: 'networkidle' });
    const m = await page.evaluate(() => {
      const links = [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href);
      let rules = 0;
      for (const sheet of document.styleSheets) {
        try {
          rules += sheet.cssRules.length;
        } catch {
          /* cross-origin, none here */
        }
      }
      const body = getComputedStyle(document.body);
      return {
        links: links.length,
        rules,
        bodyBg: body.backgroundColor,
        fontFamily: body.fontFamily,
      };
    });
    // A styled page has a stylesheet, hundreds of rules, and an opaque body.
    const styled = m.links > 0 && m.rules >= 100 && m.bodyBg !== 'rgba(0, 0, 0, 0)';
    return { ...m, styled, badRequests, consoleErrors };
  } finally {
    page.off('response', onResponse);
    page.off('console', onConsole);
  }
}

function describe(m) {
  return `${m.links} stylesheet(s), ${m.rules} rules, body ${m.bodyBg}`;
}

try {
  if (!(await waitUp(ORIGIN))) throw new Error('the dev server did not start');

  browser = await chromium.launch({ args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // A signed-in session, so the dashboard routes render rather than redirect.
  const postHeaders = { 'Content-Type': 'application/json', origin: ORIGIN };
  const reg = await fetch(ORIGIN + '/api/auth/register', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({
      name: 'CSS Check',
      email: 'css@example.com',
      password: 'CssCheckPass12',
      confirmPassword: 'CssCheckPass12',
    }),
  });
  if (reg.status !== 201) throw new Error(`register -> ${reg.status}`);
  const login = await fetch(ORIGIN + '/api/auth/login', {
    method: 'POST',
    headers: postHeaders,
    body: JSON.stringify({ email: 'css@example.com', password: 'CssCheckPass12' }),
  });
  const session = /mtc_session=([^;]+)/.exec(login.headers.get('set-cookie') ?? '');
  if (!session) throw new Error('no session cookie');
  await context.addCookies([
    { name: 'mtc_session', value: session[1], domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' },
  ]);

  const page = await context.newPage();

  // ---------------------------------------------------------------- Test 1
  const first = await measure(page, `${ORIGIN}/dashboard`);
  report(first.styled, 'test 1: first load of /dashboard is styled', describe(first));
  await page.screenshot({ path: `${SHOTS}/01-first-load.png`, fullPage: true });

  // ---------------------------------------------------------------- Test 2
  await context.setExtraHTTPHeaders({ 'Cache-Control': 'no-cache', Pragma: 'no-cache' });
  const hard = await measure(page, `${ORIGIN}/dashboard`, { reload: true });
  report(hard.styled, 'test 2: hard refresh keeps the styling', describe(hard));
  await context.setExtraHTTPHeaders({});
  await page.screenshot({ path: `${SHOTS}/02-hard-refresh.png`, fullPage: true });

  // ---------------------------------------------------------------- Test 3
  // Client-side navigation, by clicking the sidebar rather than calling goto,
  // because the reported fault followed navigation.
  let navOk = true;
  const navDetail = [];
  for (const route of ROUTES) {
    const link = page.locator(`nav a[href="${route}"]`).first();
    if ((await link.count()) === 0) {
      await page.goto(`${ORIGIN}${route}`, { waitUntil: 'networkidle' });
    } else {
      await link.click();
      await page.waitForURL(`**${route}`, { timeout: 15_000 }).catch(() => {});
      await page.waitForLoadState('networkidle');
    }
    const m = await measure(page, page.url(), { reload: false });
    if (!m.styled) {
      navOk = false;
      navDetail.push(`${route}: ${describe(m)}`);
    }
  }
  report(navOk, 'test 3: styling survives navigating every dashboard route', navDetail.join(' | '));

  // ---------------------------------------------------------------- Test 4
  let directOk = true;
  const directDetail = [];
  for (const route of ROUTES) {
    const tab = await context.newPage();
    const m = await measure(tab, `${ORIGIN}${route}`);
    if (!m.styled) {
      directOk = false;
      directDetail.push(`${route}: ${describe(m)}`);
    }
    await tab.close();
  }
  report(directOk, 'test 4: direct access to every route in a fresh tab is styled', directDetail.join(' | '));

  // ---------------------------------------------------------------- Test 5
  // The fix. A production build into the isolated directory, with the dev
  // server still running, must leave the dev server alone.
  const builtIsolated = await buildInto(VERIFY_DIST_DIR);
  report(builtIsolated, `test 5a: production build into ${VERIFY_DIST_DIR} succeeds`);
  const afterIsolated = await measure(page, `${ORIGIN}/dashboard`);
  report(
    afterIsolated.styled,
    `test 5b: a build into ${VERIFY_DIST_DIR} does not disturb the dev server`,
    describe(afterIsolated),
  );
  await page.screenshot({ path: `${SHOTS}/05-after-isolated-build.png`, fullPage: true });

  // ---------------------------------------------------------------- Test 6
  let repeatOk = true;
  const repeatDetail = [];
  for (let i = 0; i < 3; i += 1) {
    for (const route of [ROUTES[0], ROUTES[2], ROUTES[4]]) {
      const m = await measure(page, `${ORIGIN}${route}`);
      if (!m.styled) {
        repeatOk = false;
        repeatDetail.push(`round ${i + 1} ${route}: ${describe(m)}`);
      }
      const again = await measure(page, page.url(), { reload: true });
      if (!again.styled) {
        repeatOk = false;
        repeatDetail.push(`round ${i + 1} ${route} reload: ${describe(again)}`);
      }
    }
  }
  report(repeatOk, 'test 6: three rounds of navigate-and-refresh stay styled', repeatDetail.join(' | '));

  // ---------------------------------------------------------------- Test 7
  const net = await measure(page, `${ORIGIN}/dashboard`);
  report(
    net.badRequests.length === 0,
    'test 7: no failed or mistyped /_next/ asset requests',
    net.badRequests.join(', '),
  );

  // ---------------------------------------------------------------- Test 8
  report(
    net.consoleErrors.length === 0,
    'test 8: no console errors on the dashboard',
    net.consoleErrors.join(' | '),
  );

  // ---------------------------------------------------------------- Test 9
  // The production server, from the isolated build, on its own port.
  await ensureVerifyBuild();
  prod = spawn(npx, ['next', 'start', '-p', String(PROD_PORT)], {
    env: baseEnv({
      APP_URL: PROD_ORIGIN,
      PORT: String(PROD_PORT),
      NODE_ENV: 'production',
      NEXT_DIST_DIR: VERIFY_DIST_DIR,
    }),
    stdio: ['ignore', 'ignore', 'pipe'],
    shell: useShell,
  });
  prod.stderr.on('data', () => {});
  if (!(await waitUp(PROD_ORIGIN))) {
    report(false, 'test 9: the production server starts');
  } else {
    const prodPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const m = await measure(prodPage, `${PROD_ORIGIN}/login`);
    report(m.styled, 'test 9: the production build serves its stylesheet', describe(m));
    await prodPage.screenshot({ path: `${SHOTS}/09-production.png`, fullPage: true });
    await prodPage.close();
  }

  // ---------------------------------------------------------------- Test 10
  /**
   * The regression assertion, and the evidence for the diagnosis.
   *
   * Build into `.next` -- the directory the dev server is using -- and the dev
   * server must break. If it does not, the explanation above is wrong and this
   * script should say so rather than quietly pass.
   *
   * It runs last because it leaves the dev server unusable on purpose.
   */
  const before = await measure(page, `${ORIGIN}/dashboard`);
  const builtOnTop = await buildInto('.next');
  const after = await measure(page, `${ORIGIN}/dashboard`);
  /**
   * What is being asserted here is that the dev server breaks -- not that the
   * build succeeds.
   *
   * On Windows the build usually fails partway, because the running dev server
   * holds open the very files the build is trying to replace. That does not
   * save the dev server: by then the directory has been emptied and rewritten
   * far enough that its stylesheet and client manifest are gone. A failed build
   * is in fact the worse case, since it leaves the directory half-written, and
   * it is how two incidents in this project's own tooling were caused.
   */
  const brokeAsPredicted = before.styled && !after.styled;
  report(
    brokeAsPredicted,
    'test 10: building into .next DOES break a running dev server (the diagnosis)',
    `before: ${describe(before)}; after: ${describe(after)}; the build itself ${builtOnTop ? 'completed' : 'failed partway, the dev server holding its files open'}`,
  );
  await page.screenshot({ path: `${SHOTS}/10-after-build-into-dotnext.png`, fullPage: true });
  if (!brokeAsPredicted) {
    console.log(
      'CSS NOTE the fault did not reproduce in this run, so the stated cause is not confirmed here.',
    );
  }

  console.log(
    `\nCSS ${failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`} -- screenshots in ${SHOTS}/`,
  );
} catch (e) {
  failures += 1;
  console.log('CSS ERROR', e instanceof Error ? e.stack : e);
} finally {
  if (browser) await browser.close().catch(() => {});
  stopServer(dev);
  if (prod) stopServer(prod);
  await rs.stop().catch(() => {});
  // `.next` was deliberately overwritten by test 10, and the dev server that
  // was using it is gone, so nothing is left in a surprising state. The
  // directory is a build artefact; it is rebuilt by the next build.
  if (existsSync('.next')) rmSync('.next', { recursive: true, force: true });
  process.exit(failures === 0 ? 0 : 1);
}
