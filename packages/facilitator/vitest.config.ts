import { defineConfig } from 'vitest/config';

// the fork suites share one chain: run test files one after another
export default defineConfig({
  test: { fileParallelism: false, testTimeout: 120_000, hookTimeout: 60_000 },
});
