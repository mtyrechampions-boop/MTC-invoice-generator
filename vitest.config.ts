import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // 'server-only' throws unless a bundler resolves its react-server export.
      // Tests exercise the real server modules, so it is stubbed out here.
      'server-only': path.resolve(__dirname, 'tests/stubs/server-only.ts'),
      // cookies() and headers() only work inside a Next request. The stub gives
      // them an in-memory cookie jar so the tests can drive the real route
      // handlers rather than a reimplementation of them.
      'next/headers': path.resolve(__dirname, 'tests/stubs/next-headers.ts'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 240_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
  },
});
