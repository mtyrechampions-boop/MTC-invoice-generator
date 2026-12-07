/**
 * Start a persistent local MongoDB server on 127.0.0.1:27017 using `.local-mongodb/`.
 *
 * Looks for an already-installed `mongod` executable (MongoDB Community Server
 * on PATH / standard install directory, or the locally cached MongoDB binary
 * in `~/.cache/mongodb-binaries`). Does NOT install software, modify Windows
 * services, require administrator access, or contact MongoDB Atlas.
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const PORT = 27017;
const HOST = '127.0.0.1';
const DB_PATH = resolve(process.cwd(), '.local-mongodb');

function isPortOpen(host, port) {
  return new Promise((resolvePromise) => {
    const sock = createConnection({ host, port });
    const done = (open) => {
      sock.removeAllListeners();
      sock.destroy();
      resolvePromise(open);
    };
    sock.setTimeout(500);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

function findMongodBinary() {
  // 1. Check PATH (`where` on Windows, `which` on POSIX)
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['mongod'], { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (out && existsSync(out)) return out;
  } catch {
    // Not on PATH.
  }

  // 2. Standard MongoDB Community Server directory on Windows
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\MongoDB\\Server';
    if (existsSync(base)) {
      const versions = readdirSync(base).sort().reverse();
      for (const ver of versions) {
        const candidate = join(base, ver, 'bin', 'mongod.exe');
        if (existsSync(candidate)) return candidate;
      }
    }
  }

  // 3. Cached binary already present on disk (e.g. ~/.cache/mongodb-binaries)
  const cacheDir = join(homedir(), '.cache', 'mongodb-binaries');
  if (existsSync(cacheDir)) {
    const bins = readdirSync(cacheDir)
      .filter((name) =>
        process.platform === 'win32' ? /^mongod.*\.exe$/i.test(name) : /^mongod/i.test(name),
      )
      .sort()
      .reverse();
    if (bins[0]) {
      return join(cacheDir, bins[0]);
    }
  }

  return null;
}

if (await isPortOpen(HOST, PORT)) {
  console.log(`Local MongoDB is already listening on ${HOST}:${PORT}.`);
  process.exit(0);
}

const mongodBin = findMongodBinary();
if (!mongodBin) {
  console.error('');
  console.error('Could not find a local `mongod` executable on this machine.');
  console.error('Install MongoDB Community Server or ensure `mongod` is available on PATH.');
  console.error('');
  process.exit(1);
}

mkdirSync(DB_PATH, { recursive: true });

console.log(`Starting persistent local MongoDB on ${HOST}:${PORT}...`);
console.log(`Binary: ${mongodBin}`);
console.log(`Data directory: ${DB_PATH}`);

const proc = spawn(
  mongodBin,
  ['--port', String(PORT), '--bind_ip', HOST, '--dbpath', DB_PATH],
  { stdio: 'inherit' },
);

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (proc.exitCode === null) {
      try {
        proc.kill('SIGINT');
      } catch {
        // Ignore.
      }
    }
  });
}

proc.on('exit', (code) => {
  process.exit(code ?? 0);
});
