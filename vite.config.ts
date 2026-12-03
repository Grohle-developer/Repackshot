import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
  },
  server: {
    port: 5173,
  },
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    // Only to end a test that hangs: what a test checks is never how fast a busy machine is (the default, 5 s, failed there).
    testTimeout: 30000,
  },
});
