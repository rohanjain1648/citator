import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: "forks",
    // Vitest's experimental on-disk module cache intermittently served stale entries after new
    // test files were added ("Cannot read properties of undefined (reading 'config')" at describe).
    experimental: { fsModuleCache: false },
  },
});
