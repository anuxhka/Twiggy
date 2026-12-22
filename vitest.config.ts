import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Each test file gets its own in-memory Postgres (PGlite), so files can run in parallel.
    pool: "forks",
  },
});
