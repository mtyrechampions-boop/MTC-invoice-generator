/**
 * `next dev` targeting the configured MongoDB Atlas cluster (`mtc_invoice_generator`)
 * in local development mode.
 *
 * HOW SAFETY IS ENFORCED
 * ----------------------
 *
 *  - Validates that MONGODB_URI points to a non-loopback Atlas cluster URI and
 *    never silently falls back to local MongoDB (127.0.0.1 / localhost).
 *  - Validates that MONGODB_DB_NAME is strictly `mtc_invoice_generator`.
 *  - Verifies read-only reachability via `ping` before starting Next.js, without
 *    ever printing the URI or any credentials.
 *  - Passes `MTC_ATLAS_DEV=true` so local dev sessions isolate into `sessions_local`
 *    instead of touching live production `sessions`.
 *  - Keeps background workers disabled (`MTC_DISABLE_WORKERS=true`).
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { MongoClient } from 'mongodb';
import {
  PRODUCTION_DB_NAME,
  validateAtlasDevDatabaseConfig,
} from '../src/lib/local-db-guard.mjs';

const PORT = Number(process.env.PORT ?? 3000);
const require = createRequire(import.meta.url);

function fail(lines) {
  console.error('');
  for (const line of lines) console.error(line);
  console.error('');
  process.exit(1);
}

/**
 * Load environment variables from `.env*` in memory (matching Next.js
 * precedence: process.env > .env.development.local > .env.local) without
 * logging or exposing any values.
 */
function readEnvDefaults(files) {
  const loaded = {};
  for (const file of files) {
    let text;
    try {
      text = readFileSync(resolve(process.cwd(), file), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in loaded)) {
        loaded[key] = value;
      }
    }
  }
  return loaded;
}

// ---------------------------------------------------------------------------
// 1. Check port availability and existing Next.js processes before starting.
// ---------------------------------------------------------------------------

function portOwner(port) {
  const match = new RegExp(`:${port}\\s`);
  try {
    if (process.platform === 'win32') {
      const rows = execFileSync('netstat', ['-ano'], { encoding: 'utf8' })
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('TCP') && match.test(l.split(/\s+/)[1] + ' '));

      const listening = rows.find((l) => /LISTENING/.test(l));
      if (listening) {
        return { pid: listening.split(/\s+/).pop(), state: 'listening' };
      }
      const lingering = rows.find((l) => {
        const pid = l.split(/\s+/).pop();
        return pid && pid !== '0';
      });
      if (lingering) {
        const parts = lingering.split(/\s+/);
        return { pid: parts.pop(), state: parts[3] ?? 'lingering' };
      }
      const psOut = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -First 1 OwningProcess,State | ConvertTo-Json -Compress`,
        ],
        { encoding: 'utf8' },
      ).trim();
      if (psOut) {
        const info = JSON.parse(psOut);
        if (info?.OwningProcess && Number(info.OwningProcess) > 0) {
          return {
            pid: String(info.OwningProcess),
            state: info.State ? String(info.State).toLowerCase() : 'bound',
          };
        }
      }
      return null;
    }
    const pid = execFileSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf8' })
      .split('\n')[0]
      ?.trim();
    return pid ? { pid, state: 'listening' } : null;
  } catch {
    return null;
  }
}

function describePid(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
        ],
        { encoding: 'utf8' },
      ).trim();
      return out || null;
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

async function portIsFree(port) {
  return new Promise((resolvePromise) => {
    const probe = createServer();
    probe.once('error', () => resolvePromise(false));
    probe.once('listening', () => probe.close(() => resolvePromise(true)));
    probe.listen(port);
  });
}

if (!(await portIsFree(PORT))) {
  const owner = portOwner(PORT);
  const command = owner ? describePid(owner.pid) : null;
  fail([
    `Port ${PORT} is already in use, so this server would be started on a different`,
    `port and http://localhost:${PORT} would keep showing whatever is there now.`,
    '',
    owner
      ? `  Held by PID ${owner.pid} (${owner.state === 'listening' ? 'listening' : `no listener, sockets in ${owner.state}`})`
      : '  The holding process could not be identified.',
    ...(command ? [`  ${command}`] : []),
    '',
    'Nothing has been started and that process has NOT been touched. Stop it',
    'yourself if it is the stale one -- on Windows:',
    ...(owner ? [`    taskkill /PID ${owner.pid} /T /F`] : []),
    '',
    `-- or run this server on another port:  PORT=3100 npm run dev`,
  ]);
}

function otherNextServers() {
  const marker = join(resolve(process.cwd()), 'node_modules', 'next')
    .toLowerCase()
    .replace(/\//g, '\\');
  const found = [];

  const matches = (command) => {
    const flat = command.toLowerCase().replace(/\//g, '\\');
    return flat.includes(marker) && /bin\\next|start-server\.js/.test(flat);
  };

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
      if (!out) return found;
      const parsed = JSON.parse(out);
      for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
        const pid = Number(row.ProcessId);
        const command = String(row.CommandLine ?? '');
        if (!pid || pid === process.pid || !command) continue;
        if (matches(command)) found.push({ pid, command });
      }
    } else {
      const out = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
      for (const line of out.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number(m[1]);
        if (pid === process.pid) continue;
        if (matches(m[2])) found.push({ pid, command: m[2] });
      }
    }
  } catch {
    // Best-effort process inspection only.
  }
  return found;
}

const sharing = otherNextServers();
if (sharing.length > 0) {
  fail([
    'Another Next server is already running against this project.',
    '',
    ...sharing.flatMap((p) => [`  PID ${p.pid}`, `    ${p.command}`]),
    '',
    'Nothing has been started and those processes have NOT been touched.',
    'Stop the other server first:',
    ...sharing.map((p) => `    taskkill /PID ${p.pid} /T /F`),
  ]);
}

// ---------------------------------------------------------------------------
// 2. Validate Atlas cluster & exact production database configuration.
// ---------------------------------------------------------------------------

const fileEnv = readEnvDefaults(['.env.development.local', '.env.local', '.env']);
const candidateUri = process.env.MONGODB_URI?.trim() || fileEnv.MONGODB_URI?.trim() || '';
const candidateDb =
  process.env.MONGODB_DB_NAME?.trim() ||
  process.env.MONGODB_DB?.trim() ||
  fileEnv.MONGODB_DB_NAME?.trim() ||
  fileEnv.MONGODB_DB?.trim() ||
  '';
const expectedHost =
  process.env.MONGODB_ATLAS_HOST?.trim() || fileEnv.MONGODB_ATLAS_HOST?.trim() || '';

let validated;
try {
  validated = validateAtlasDevDatabaseConfig({
    uri: candidateUri,
    dbName: candidateDb,
    expectedHost,
  });
} catch (err) {
  fail([
    'Invalid MongoDB Atlas configuration for local development.',
    '',
    `  ${err instanceof Error ? err.message : String(err)}`,
    '',
    'Nothing was started, and this script will NOT fall back to local MongoDB.',
    `Expected: NODE_ENV=development, Atlas MONGODB_URI, and MONGODB_DB_NAME=${PRODUCTION_DB_NAME}.`,
  ]);
}

const { uri, dbName } = validated;
const readOnly = process.env.MTC_ATLAS_READ_ONLY === 'true';

const client = new MongoClient(uri, {
  serverSelectionTimeoutMS: 5000,
  connectTimeoutMS: 5000,
});

try {
  await client.connect();
  await client.db(dbName).command({ ping: 1 });
} catch (err) {
  const detail = err instanceof Error ? err.message : String(err);
  fail([
    'Unable to connect to MongoDB Atlas.',
    '',
    `  Database: ${dbName}`,
    `  Detail: ${detail}`,
    '',
    'Nothing was started, and this script does NOT fall back to local MongoDB.',
  ]);
} finally {
  await client.close().catch(() => {});
}

console.log('Environment: Local Development');
console.log('MongoDB Status: CONNECTED');
console.log(`Database: ${dbName}`);
console.log('Database Target: Existing Production Atlas');
console.log('Session Isolation: sessions_local (local logout will not affect live sessions)');
if (readOnly) {
  console.log('Business Write Operations: DISABLED (MTC_ATLAS_READ_ONLY=true)');
}
console.log('Background Workers: DISABLED');
console.log(`Local URL: http://localhost:${PORT}`);
console.log('');

// ---------------------------------------------------------------------------
// 3. Start Next.js with explicit Atlas-target and write-safety env flags.
// ---------------------------------------------------------------------------

let server = null;
let ready = false;
let stopPromise = null;
let signalReceived = false;

async function stopNextServer() {
  if (!server || !server.pid || server.exitCode !== null || server.signalCode !== null) {
    return;
  }

  const exited = new Promise((resolvePromise) => {
    server.once('exit', () => resolvePromise());
  });

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      try {
        server.kill('SIGKILL');
      } catch {
        // Already exited.
      }
    }
    let winTimer;
    await Promise.race([
      exited,
      new Promise((resolvePromise) => {
        winTimer = setTimeout(resolvePromise, 3000);
      }),
    ]);
    clearTimeout(winTimer);
    return;
  }

  try {
    server.kill('SIGTERM');
  } catch {
    return;
  }

  let killTimer;
  let waitTimer;
  await Promise.race([
    exited,
    new Promise((resolvePromise) => {
      killTimer = setTimeout(() => {
        if (server && server.exitCode === null && server.signalCode === null) {
          try {
            server.kill('SIGKILL');
          } catch {
            // Already exited.
          }
        }
      }, 5000);
      waitTimer = setTimeout(resolvePromise, 7000);
    }),
  ]);
  clearTimeout(killTimer);
  clearTimeout(waitTimer);
}

function stop(code) {
  if (stopPromise) return stopPromise;
  stopPromise = (async () => {
    await stopNextServer();
    process.exit(code ?? 0);
  })();
  return stopPromise;
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    signalReceived = true;
    void stop(0);
  });
}

const childEnv = {
  ...process.env,
  NODE_ENV: 'development',
  MONGODB_URI: uri,
  MONGODB_DB_NAME: dbName,
  MTC_ALLOW_PRODUCTION_DB: 'true',
  MTC_ATLAS_DEV: 'true',
  MTC_DISABLE_WORKERS: 'true',
  APP_URL: `http://localhost:${PORT}`,
  PORT: String(PORT),
};
delete childEnv.MTC_LOCAL_ONLY;
delete childEnv.MONGODB_DB;

const nextBin = require.resolve('next/dist/bin/next');
server = spawn(process.execPath, [nextBin, 'dev', '-p', String(PORT)], {
  env: childEnv,
  stdio: 'inherit',
});

// ---------------------------------------------------------------------------
// 4. Readiness check and shutdown hooks.
// ---------------------------------------------------------------------------

void (async () => {
  for (let i = 0; i < 120 && !stopPromise && !ready; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/login`, { redirect: 'manual' });
      if (res.status > 0) {
        ready = true;
        console.log('');
        console.log(`Ready on http://localhost:${PORT} -- connected to ${dbName}.`);
        console.log('Press Ctrl+C to stop Next.js.');
        console.log('');
        return;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
})();

server.on('exit', (code) => {
  if (!ready && !stopPromise && !signalReceived) {
    console.error('');
    console.error('The development server stopped before it served anything.');
    console.error('');
    void stop(code || 1);
    return;
  }
  void stop(code ?? 0);
});

server.on('error', (err) => {
  console.error(`Could not start the development server: ${err.message}`);
  void stop(1);
});
