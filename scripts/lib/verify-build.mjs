/**
 * The build the verification scripts run against.
 *
 * They must never build into `.next`. That directory belongs to `next dev`,
 * which keeps its manifests in memory and has no idea when something replaces
 * the files underneath it; a build that lands there leaves an open dev server
 * serving markup whose stylesheet no longer exists, and the dashboard renders as
 * unstyled HTML until the dev server is restarted. See the comment on `distDir`
 * in next.config.mjs, and `npm run verify:css`, which reproduces it.
 *
 * So everything here goes to `.next-verify`, read by next.config.mjs through
 * NEXT_DIST_DIR. Set it in both the build and the start, or the server looks in
 * the wrong place.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';

export const VERIFY_DIST_DIR = '.next-verify';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const useShell = process.platform === 'win32';

/**
 * What the build is made from. Anything here being newer than the build means
 * the build no longer represents the code, so it is thrown away.
 */
const SOURCES = ['src', 'public', 'next.config.mjs', 'tailwind.config.ts', 'package.json'];

/** The newest mtime under a file or directory, ignoring nothing. */
function newestMtime(path) {
  let newest = 0;
  const walk = (current) => {
    let info;
    try {
      info = statSync(current);
    } catch {
      return;
    }
    if (info.mtimeMs > newest) newest = info.mtimeMs;
    if (!info.isDirectory()) return;
    for (const entry of readdirSync(current)) walk(join(current, entry));
  };
  walk(path);
  return newest;
}

/**
 * Build into the isolated directory, unless a build is already there that is
 * newer than every source file it was made from.
 *
 * THE STALENESS CHECK IS NOT AN OPTIMISATION, IT IS THE POINT
 *
 * Reusing a build whenever BUILD_ID merely exists made these scripts report on
 * whatever was last built rather than on the code as it stands. That is worse
 * than slow: a responsive check passed, then failed on the next run with the
 * fix already applied, because the fix had never been built. A verification
 * script that can silently verify something else is not a verification script.
 *
 * The scripts call this themselves so a verification run is one command and
 * cannot be performed against a stale or half-written build.
 */
export async function ensureVerifyBuild({ force = false, quiet = true } = {}) {
  const dir = resolve(process.cwd(), VERIFY_DIST_DIR);
  if (!force && existsSync(resolve(dir, 'BUILD_ID'))) {
    const builtAt = statSync(resolve(dir, 'BUILD_ID')).mtimeMs;
    const sourceAt = Math.max(...SOURCES.map((entry) => newestMtime(resolve(process.cwd(), entry))));
    if (sourceAt <= builtAt) {
      console.log(`BUILD reusing ${VERIFY_DIST_DIR}`);
      return;
    }
    console.log(`BUILD ${VERIFY_DIST_DIR} is older than the source; rebuilding`);
  }
  console.log(`BUILD building into ${VERIFY_DIST_DIR} ...`);
  const code = await new Promise((done) => {
    const child = spawn(npx, ['next', 'build'], {
      env: { ...process.env, NODE_ENV: 'production', NEXT_DIST_DIR: VERIFY_DIST_DIR },
      stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit',
      shell: useShell,
    });
    child.on('exit', done);
  });
  if (code !== 0) throw new Error(`next build failed with exit code ${code}`);
  if (!existsSync(resolve(dir, 'BUILD_ID'))) {
    throw new Error(`next build reported success but ${VERIFY_DIST_DIR}/BUILD_ID is missing`);
  }
  console.log(`BUILD ok`);
}

/** The environment a verification server must be started with. */
export function verifyServerEnv(extra = {}) {
  return { ...process.env, NEXT_DIST_DIR: VERIFY_DIST_DIR, ...extra };
}

/**
 * Kill a server and everything it started. On Windows `next start` runs under a
 * shell, so killing the child we spawned kills the shell and leaves Next
 * listening; the next run then fails on "port in use", which is a confusing way
 * to be told the last run did not clean up.
 */
export function stopServer(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    } catch {
      /* fall through */
    }
  }
  child.kill();
}
