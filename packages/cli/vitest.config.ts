import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 120_000,
    hookTimeout: 600_000,
    // e2e tests spawn many processes; keep files sequential for stable timing.
    fileParallelism: false,
  },
});
