/**
 * `npm run build` -- with the protection the rest of this project already has.
 *
 * THE FAULT THIS PREVENTS
 *
 * `next dev` serves the application out of its build directory and holds that
 * directory's manifests in memory: the chunk and stylesheet URLs it has already
 * put into the markup, and the client-component manifest it needs to render a
 * page at all. A `next build` empties that directory and writes a fresh one with
 * different names. The dev server is never told. From that moment it serves
 * markup pointing at `/_next/static/chunks/main-app.js` and friends, which no
 * longer exist, so the browser 404s them -- and webpack, having loaded its
 * runtime but none of the module factories those chunks register, throws
 *
 *     TypeError: Cannot read properties of undefined (reading 'call')
 *         at options.factory
 *         at __webpack_require__
 *
 * because `__webpack_require__` reaches for a factory that was never registered.
 * A refresh does not cure it: the directory is still wrong.
 *
 * next.config.mjs reads NEXT_DIST_DIR for exactly this reason, and every
 * verification script sets it to `.next-verify` so that `.next` belongs to the
 * dev server alone. `npm run build` was the one build in the project that did
 * not, because its output has to land in `.next` -- that is what `npm run start`
 * and the hosting platform read. So it cannot build elsewhere; it has to decline
 * to build at all while a server is reading that directory.
 *
 * WHAT THIS DOES
 *
 *  - NEXT_DIST_DIR set to anything but `.next`: no collision is possible, so the
 *    build runs straight through. This is the path every verification script and
 *    `npm run verify:css` takes, including the test that deliberately builds into
 *    `.next` to prove the fault is real -- it invokes `next build` directly and
 *    never comes through here.
 *  - A Next server running against this project: nothing is built and nothing is
 *    touched. The processes are named so they can be stopped deliberately.
 *  - Otherwise: `next build`, with every argument forwarded and its exit code
 *    passed back.
 *
 * Process inspection is best effort by design. If it cannot be done -- a locked
 * down CI container, an unexpected platform -- this reports nothing found and
 * builds, because refusing to build on a hosting platform would be far worse
 * than the fault it is guarding against. Hosting platforms do not run `next dev`.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/** Lowercased, backslash-separated, so Windows and POSIX compare alike. */
function flatten(value) {
  return value.toLowerCase().replace(/\//g, '\\');
}

/**
 * Is this command line a Next server reading THIS project's build directory?
 *
 * It has to be this project: a dev server for an unrelated project in another
 * folder shares nothing with this build. The test is therefore the project's own
 * `node_modules/next` path, plus the entry point of a server rather than of some
 * other Next subcommand -- `bin/next` as started by `next dev` or `next start`,
 * or the `start-server.js` child either of them spawns.
 *
 * Exported for tests/build-guard.test.ts.
 */
export function matchesProjectNextServer(command, projectRoot) {
  if (!command) return false;
  const marker = flatten(join(resolve(projectRoot), 'node_modules', 'next'));
  const flat = flatten(command);
  if (!flat.includes(marker)) return false;
  return /bin\\next|start-server\.js/.test(flat);
}

/**
 * Every Next server currently running against this project, as
 * `{ pid, command }`. Returns an empty list rather than throwing: see the note
 * on best-effort inspection above.
 *
 * This build guard treats "could not look" as "nothing found", deliberately --
 * see the header. Callers that need to tell those two apart, because what they
 * are about to do is destructive, use inspectProjectNextServers below.
 */
export function findProjectNextServers(options) {
  return inspectProjectNextServers(options).servers;
}

/**
 * The same inspection, reporting whether it could actually be performed.
 *
 * `detectionFailed` is true when the process table could not be read at all --
 * not when it was read and held no Next server. A script that is about to
 * delete a directory someone else may be serving from needs that distinction:
 * see scripts/lib/dev-server-guard.mjs, which refuses rather than guesses.
 */
export function inspectProjectNextServers({
  projectRoot = process.cwd(),
  excludePid = process.pid,
} = {}) {
  const found = [];
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8' },
      ).trim();
      if (!out) return { servers: found, detectionFailed: false };
      const parsed = JSON.parse(out);
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        const pid = Number(row.ProcessId);
        const command = String(row.CommandLine ?? '');
        if (!pid || pid === excludePid) continue;
        if (matchesProjectNextServer(command, projectRoot)) found.push({ pid, command });
      }
    } else {
      const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
      for (const line of out.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number(m[1]);
        if (pid === excludePid) continue;
        if (matchesProjectNextServer(m[2], projectRoot)) found.push({ pid, command: m[2] });
      }
    }
  } catch {
    // Best-effort only. Nothing found means the build goes ahead.
    return { servers: found, detectionFailed: true };
  }
  return { servers: found, detectionFailed: false };
}

/**
 * The directory this build would write to, as next.config.mjs resolves it.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function targetDistDir(env = process.env) {
  return env.NEXT_DIST_DIR?.trim() || '.next';
}

async function main() {
  const args = process.argv.slice(2);

  if (targetDistDir() !== '.next') {
    process.exit(await runBuild(args));
  }

  const servers = findProjectNextServers();
  if (servers.length > 0) {
    console.error('');
    console.error('Not building: a Next server is running against this project and');
    console.error('would be left serving build files that this build deletes.');
    console.error('');
    for (const s of servers) {
      console.error(`  PID ${s.pid}`);
      console.error(`    ${s.command.replace(/\s+/g, ' ').trim()}`);
    }
    console.error('');
    console.error('Nothing has been built and those processes have NOT been touched.');
    console.error('Stop the server first -- on Windows:');
    for (const s of servers) console.error(`    taskkill /PID ${s.pid} /T /F`);
    console.error('');
    console.error('Or build into a directory of its own, leaving the server alone:');
    console.error('    NEXT_DIST_DIR=.next-verify npm run build        (bash)');
    console.error('    $env:NEXT_DIST_DIR=".next-verify"; npm run build  (PowerShell)');
    console.error('');
    process.exit(1);
  }

  process.exit(await runBuild(args));
}

function runBuild(args) {
  const nextBin = require.resolve('next/dist/bin/next');
  return new Promise((done) => {
    const child = spawn(process.execPath, [nextBin, 'build', ...args], { stdio: 'inherit' });
    child.on('error', (err) => {
      console.error(`Could not start the build: ${err.message}`);
      done(1);
    });
    child.on('exit', (code, signal) => done(signal ? 1 : (code ?? 0)));
  });
}

// Importable for tests; only guards and builds when run as the entry point.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
