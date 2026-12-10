/**
 * The guard for scripts that take `.next` away from whoever is using it.
 *
 * WHY THIS EXISTS SEPARATELY FROM THE BUILD GUARD
 *
 * `scripts/build-guard.mjs` protects `npm run build`, and it fails OPEN: if it
 * cannot inspect the process table it builds anyway, because refusing to build
 * on a hosting platform would be far worse than the collision it guards
 * against. Hosting platforms do not run `next dev`.
 *
 * `npm run verify:css` is the opposite case in every respect. It is run by a
 * developer, never by a hosting platform; it starts its OWN dev server on
 * `.next`; test 10 deliberately builds on top of that directory; and the run
 * ends by deleting it. If somebody else's dev server is reading `.next` at the
 * time, that server is left serving markup whose stylesheet and client manifest
 * no longer exist -- the exact fault the script was written to diagnose, now
 * inflicted on a working session. It has happened.
 *
 * So this guard fails CLOSED. Not knowing whether a server is running is not a
 * reason to go ahead and delete the directory it might be reading; it is a
 * reason to stop and say so. A developer on a machine where process inspection
 * is unavailable can still proceed deliberately with
 * MTC_SKIP_DEV_SERVER_CHECK=1, which is a decision someone makes rather than a
 * default that quietly destroys a session.
 *
 * The decision is kept pure and injectable so it can be tested without starting
 * a dev server, a browser or a database. See tests/css-guard.test.ts.
 */

/** The environment variable that lets a developer proceed deliberately. */
export const SKIP_CHECK_ENV = 'MTC_SKIP_DEV_SERVER_CHECK';

/**
 * Decide whether a destructive script may touch `distDir`.
 *
 * Pure: it is handed the result of process inspection rather than performing
 * it, so every branch is reachable from a test.
 *
 * @param {object}   options
 * @param {Array<{pid:number,command:string}>} [options.servers] Next servers found.
 * @param {boolean}  [options.detectionFailed] True when inspection could not run.
 * @param {Record<string,string|undefined>} [options.env]
 * @param {string}   [options.distDir] The directory at risk.
 * @param {string}   [options.script]  Name used in the message.
 * @returns {{allowed: boolean, reason: string, message: string, servers: Array<{pid:number,command:string}>}}
 */
export function evaluateDevServerGuard({
  servers = [],
  detectionFailed = false,
  env = process.env,
  distDir = '.next',
  script = 'npm run verify:css',
} = {}) {
  if (env[SKIP_CHECK_ENV] === '1') {
    return {
      allowed: true,
      reason: 'override',
      servers,
      message:
        `${SKIP_CHECK_ENV}=1 is set, so the running-server check was skipped. ` +
        `If a dev server is using ${distDir}, it will stop working when this run finishes.`,
    };
  }

  if (detectionFailed) {
    return {
      allowed: false,
      reason: 'detection-failed',
      servers,
      message: refusal(
        [
          `Not running ${script}: it could not be determined whether a Next server`,
          `is using ${distDir}, and this run would delete that directory.`,
        ],
        [],
        distDir,
      ),
    };
  }

  if (servers.length > 0) {
    return {
      allowed: false,
      reason: 'server-running',
      servers,
      message: refusal(
        [
          `Not running ${script}: a Next server is using ${distDir}, and this run`,
          `would take that directory away from it -- leaving it serving a page`,
          `whose stylesheet and client manifest no longer exist.`,
        ],
        servers,
        distDir,
      ),
    };
  }

  return { allowed: true, reason: 'clear', servers, message: '' };
}

/** Build the refusal text, including how to proceed. */
function refusal(lines, servers, distDir) {
  const out = ['', ...lines, ''];
  if (servers.length > 0) {
    for (const s of servers) {
      out.push(`  PID ${s.pid}`);
      out.push(`    ${String(s.command).replace(/\s+/g, ' ').trim()}`);
    }
    out.push('');
  }
  out.push(`Nothing has been run, ${distDir} has NOT been touched, and no process`);
  out.push('has been stopped. Stop the server yourself, then run this again.');
  out.push('');
  out.push('To proceed anyway, knowing the running server will break:');
  out.push(`    ${SKIP_CHECK_ENV}=1 npm run verify:css          (bash)`);
  out.push(`    $env:${SKIP_CHECK_ENV}="1"; npm run verify:css  (PowerShell)`);
  out.push('');
  return out.join('\n');
}

/**
 * Run the guard for real and stop the process when it refuses.
 *
 * Inspection is injected so a test can drive every branch; the default is the
 * build guard's own detector, so both guards agree on what counts as this
 * project's Next server and neither can drift from the other.
 *
 * @param {object} [options]
 * @param {() => {servers: Array<{pid:number,command:string}>, detectionFailed: boolean}} [options.inspect]
 * @param {Record<string,string|undefined>} [options.env]
 * @param {string} [options.distDir]
 * @param {string} [options.script]
 * @param {(message: string) => void} [options.log]
 * @param {(code: number) => void} [options.exit]
 */
export async function requireNoProjectNextServer({
  inspect,
  env = process.env,
  distDir = '.next',
  script = 'npm run verify:css',
  log = console.error,
  exit = (code) => process.exit(code),
} = {}) {
  const inspector = inspect ?? (await import('../build-guard.mjs')).inspectProjectNextServers;
  const found = inspector();
  const verdict = evaluateDevServerGuard({
    servers: found.servers,
    detectionFailed: found.detectionFailed,
    env,
    distDir,
    script,
  });
  if (!verdict.allowed) {
    log(verdict.message);
    return exit(1);
  }
  if (verdict.reason === 'override') log(`WARNING ${verdict.message}`);
  return verdict;
}
