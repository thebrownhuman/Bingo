import { configDefaults, defineConfig } from 'vitest/config';

// The server's vitest also runs the shared engine's tests (../shared/src),
// which have no package of their own.
export default defineConfig({
  test: {
    include: [...configDefaults.include, '../shared/src/**/*.test.ts'],
  },
});
