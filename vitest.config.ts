import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    testTimeout: 20000,
    hookTimeout: 20000,
    // Default run (`npm test`) is unit tests only — no DB/Redis required.
    // Integration tests use their own config (vitest.integration.config.ts)
    // via `npm run test:integration`, since they need real infra and must
    // run single-threaded against a shared database.
    exclude: ["**/node_modules/**", "**/dist/**", "src/tests/integration/**"],
  },
});
