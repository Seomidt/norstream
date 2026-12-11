import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['src/testing/offline.ts'],
    include: ['src/**/*.test.ts'],
  },
});
