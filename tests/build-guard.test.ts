/**
 * The guard on `npm run build`.
 *
 * `next build` empties the directory a running `next dev` is serving out of, and
 * the dev server goes on advertising chunk URLs that no longer exist. The
 * browser 404s them and webpack throws "Cannot read properties of undefined
 * (reading 'call')" from `options.factory`, because `__webpack_require__` reaches
 * for a module factory that the missing chunks never registered.
 *
 * Every verification script avoids this by building into `.next-verify`.
 * `npm run build` cannot -- its output has to land in `.next` -- so it declines
 * to build while a server is reading that directory. These tests cover the
 * decision, not the process scan: whether a given command line is a Next server
 * belonging to THIS project.
 *
 * Paths are built with `node:path` from `process.cwd()` so the expectations hold
 * on Windows and POSIX alike.
 */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  matchesProjectNextServer,
  targetDistDir,
} from '../scripts/build-guard.mjs';

const ROOT = process.cwd();
const nextBin = join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
const startServer = join(ROOT, 'node_modules', 'next', 'dist', 'server', 'lib', 'start-server.js');

describe('matchesProjectNextServer', () => {
  it("recognises this project's dev server", () => {
    expect(matchesProjectNextServer(`node ${nextBin} dev -p 3000`, ROOT)).toBe(true);
  });

  it('recognises the start-server child it spawns', () => {
    expect(matchesProjectNextServer(`node ${startServer}`, ROOT)).toBe(true);
  });

  it('recognises a production server reading the same directory', () => {
    expect(matchesProjectNextServer(`node ${nextBin} start -p 3000`, ROOT)).toBe(true);
  });

  it('ignores a Next server belonging to a different project', () => {
    const elsewhere = join(ROOT, '..', 'another-project', 'node_modules', 'next', 'dist', 'bin', 'next');
    expect(matchesProjectNextServer(`node ${elsewhere} dev -p 3001`, ROOT)).toBe(false);
  });

  it("ignores unrelated node processes, including this project's own tooling", () => {
    expect(matchesProjectNextServer('node scripts/dev-isolated.mjs', ROOT)).toBe(false);
    expect(matchesProjectNextServer('node scripts/build-guard.mjs', ROOT)).toBe(false);
    expect(matchesProjectNextServer(`node ${join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')}`, ROOT)).toBe(false);
  });

  it('ignores an empty or missing command line rather than throwing', () => {
    expect(matchesProjectNextServer('', ROOT)).toBe(false);
    expect(matchesProjectNextServer(undefined, ROOT)).toBe(false);
  });

  it('compares paths without regard to case or slash direction', () => {
    const mixed = `node ${nextBin.toUpperCase().split(String.fromCharCode(92)).join("/")} dev`;
    expect(matchesProjectNextServer(mixed, ROOT)).toBe(true);
  });
});

describe('targetDistDir', () => {
  it('is .next when NEXT_DIST_DIR is unset, which is the case that needs guarding', () => {
    expect(targetDistDir({})).toBe('.next');
    expect(targetDistDir({ NEXT_DIST_DIR: '   ' })).toBe('.next');
  });

  it('is the isolated directory when a script asks for one, which needs no guard', () => {
    expect(targetDistDir({ NEXT_DIST_DIR: '.next-verify' })).toBe('.next-verify');
  });
});
