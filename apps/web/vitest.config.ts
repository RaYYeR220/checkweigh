import { defineConfig } from 'vitest/config';

// unit tests only: pure modules under lib/, no network, no Next runtime
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
