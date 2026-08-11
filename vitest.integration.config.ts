import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    testTimeout: 20000,
    hookTimeout: 20000,
    include: ["src/tests/integration/**/*.integration.test.ts"],
    // Integration tests share ONE real Postgres/Redis instance across every
    // test file, and each file's beforeEach does a full TRUNCATE. Vitest
    // runs different test files concurrently by default (fileParallelism),
    // and `singleThread` alone does NOT prevent that — it only limits worker
    // *threads*, while separate files' async code still gets interleaved on
    // the event loop. That interleaving is what caused foreign-key violations
    // and deadlocks (one file's TRUNCATE firing mid-way through another
    // file's fixture setup). Setting fileParallelism: false forces every
    // integration test FILE to run fully to completion before the next one
    // starts, which is required here since they share mutable, non-isolated
    // state (a real database) rather than each getting a fresh sandbox.
    fileParallelism: false,
    poolOptions: {
      threads: { singleThread: true },
    },
    setupFiles: ["./src/tests/setup.ts"],
  },
});
