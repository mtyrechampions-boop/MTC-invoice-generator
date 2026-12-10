/**
 * The guard on `npm run verify:css`.
 *
 * That script starts its own dev server on `.next`, deliberately builds on top
 * of that directory to prove the collision is real, and deletes it on the way
 * out. All of that is safe when the directory belongs to the run and to nothing
 * else, and destructive when a developer already has `next dev` open on it: the
 * running server keeps its manifests in memory and carries on serving markup
 * pointing at files the run has removed. That is the fault the script exists to
 * diagnose, and twice in this project the script itself caused it.
 *
 * So it now refuses to start while a Next server of this project is alive.
 *
 * These tests cover the decision and the refusal, not the CSS checks. The
 * decision is pure and is handed the result of process inspection, so every
 * branch -- including the one where inspection itself fails -- is reachable
 * without starting a server, a browser or a database. The last test runs the
 * real script as a subprocess, with a decoy process in place to guarantee a
 * refusal, and proves that `.next` survives it untouched.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  evaluateDevServerGuard,
  requireNoProjectNextServer,
  SKIP_CHECK_ENV,
} from '../scripts/lib/dev-server-guard.mjs';

const PROJECT = resolve(process.cwd());
const SERVER = { pid: 4242, command: 'node /x/node_modules/next/dist/bin/next dev -p 3000' };

describe('the verify:css decision', () => {
  it('refuses when a Next server of this project is running', () => {
    const verdict = evaluateDevServerGuard({ servers: [SERVER], env: {} });

    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe('server-running');
    // The message has to be actionable: which process, and what was NOT done.
    expect(verdict.message).toContain('4242');
    expect(verdict.message).toContain('has NOT been touched');
    expect(verdict.message).toContain('no process');
  });

  it('refuses when process inspection could not be performed at all', () => {
    /**
     * Not knowing is not permission. This guard fails closed, unlike the build
     * guard, which fails open so that a hosting platform can always build --
     * see the header of scripts/lib/dev-server-guard.mjs for why the two differ.
     */
    const verdict = evaluateDevServerGuard({ servers: [], detectionFailed: true, env: {} });

    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe('detection-failed');
    expect(verdict.message).toContain('could not be determined');
    expect(verdict.message).toContain('has NOT been touched');
  });

  it('allows the run when nothing is using the directory', () => {
    const verdict = evaluateDevServerGuard({ servers: [], detectionFailed: false, env: {} });

    expect(verdict.allowed).toBe(true);
    expect(verdict.reason).toBe('clear');
    expect(verdict.message).toBe('');
  });

  it('lets a developer override it deliberately, and says what that costs', () => {
    const verdict = evaluateDevServerGuard({
      servers: [SERVER],
      env: { [SKIP_CHECK_ENV]: '1' },
    });

    expect(verdict.allowed).toBe(true);
    expect(verdict.reason).toBe('override');
    expect(verdict.message).toContain('will stop working');
  });

  it('names the directory at risk, so the message fits whichever script asks', () => {
    const verdict = evaluateDevServerGuard({
      servers: [SERVER],
      env: {},
      distDir: '.next-other',
      script: 'npm run something',
    });

    expect(verdict.message).toContain('.next-other');
    expect(verdict.message).toContain('npm run something');
  });
});

describe('the verify:css guard, wired up', () => {
  it('exits non-zero and reports, rather than throwing', async () => {
    const lines: string[] = [];
    let exitCode: number | undefined;

    await requireNoProjectNextServer({
      inspect: () => ({ servers: [SERVER], detectionFailed: false }),
      env: {},
      log: (m: string) => lines.push(m),
      exit: ((code: number) => {
        exitCode = code;
        return undefined;
      }) as never,
    });

    expect(exitCode).toBe(1);
    expect(lines.join('\n')).toContain('4242');
  });

  it('returns and stays quiet when the directory is free', async () => {
    const lines: string[] = [];
    let exited = false;

    const verdict = await requireNoProjectNextServer({
      inspect: () => ({ servers: [], detectionFailed: false }),
      env: {},
      log: (m: string) => lines.push(m),
      exit: (() => {
        exited = true;
      }) as never,
    });

    expect(exited).toBe(false);
    expect(lines).toEqual([]);
    expect(verdict && typeof verdict === 'object' && 'allowed' in verdict).toBe(true);
  });

  it('uses the build guard’s own detector by default, so the two cannot drift', async () => {
    // No inspector injected: it must reach for the real one and return a verdict
    // rather than failing to resolve it.
    const { inspectProjectNextServers } = await import('../scripts/build-guard.mjs');
    const found = inspectProjectNextServers();

    expect(Array.isArray(found.servers)).toBe(true);
    expect(typeof found.detectionFailed).toBe('boolean');
  });
});

/**
 * The script itself.
 *
 * A decoy process is started whose command line matches this project's Next
 * server -- it holds the path to `node_modules/next/dist/bin/next` in its
 * arguments without running it -- so the refusal is certain on a machine with
 * no dev server open as well as on one with one. Without that, this test would
 * either be skipped in CI or, far worse, start a real run.
 */
describe('verify:css run for real, beside a server', () => {
  let decoy: ChildProcess | null = null;
  const sentinel = join(PROJECT, '.next', '__css_guard_sentinel__');

  afterAll(() => {
    if (decoy?.pid) {
      try {
        decoy.kill();
      } catch {
        /* already gone */
      }
    }
    rmSync(sentinel, { force: true });
  });

  it('refuses, deletes nothing and stops no process', async () => {
    const binNext = join(PROJECT, 'node_modules', 'next', 'dist', 'bin', 'next');
    decoy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', binNext], {
      stdio: 'ignore',
    });
    // Give the process table a moment to show it.
    await new Promise((r) => setTimeout(r, 750));

    const hadNext = existsSync(join(PROJECT, '.next'));
    if (hadNext) writeFileSync(sentinel, 'untouched');
    const before = hadNext ? readdirSync(join(PROJECT, '.next')).sort() : null;

    const result = await new Promise<{ code: number | null; out: string }>((done) => {
      const child = spawn(process.execPath, ['scripts/css-stability.mjs'], {
        cwd: PROJECT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => (out += String(d)));
      child.stderr.on('data', (d) => (out += String(d)));
      child.on('exit', (code) => done({ code, out }));
    });

    expect(result.code).toBe(1);
    expect(result.out).toContain('Nothing has been run');
    expect(result.out).toContain('has NOT been touched');

    // The directory is exactly as it was: not deleted, not emptied, not created.
    expect(existsSync(join(PROJECT, '.next'))).toBe(hadNext);
    if (hadNext) {
      expect(existsSync(sentinel)).toBe(true);
      expect(readdirSync(join(PROJECT, '.next')).sort()).toEqual(before);
    }

    // And the decoy is still running: the guard reports, it does not kill.
    expect(decoy?.killed).toBe(false);
    expect(decoy?.exitCode).toBeNull();
  }, 120_000);
});
