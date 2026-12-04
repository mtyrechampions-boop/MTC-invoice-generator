/**
 * `server-only` is resolved by Next's bundler, not by Node, so a plain tsx
 * script that imports application modules cannot load it. These scripts ARE
 * server-side -- that is the whole point of them -- so an empty module is the
 * correct stand-in. tests/stubs/server-only.ts does the same for Vitest.
 */
export {};
