import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The CLI and stdio tests run the compiled program, so compile it first.
    globalSetup: ["test/build.ts"],
    // The integration tests drive real browsers against the local fixture server.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // One browser at a time. Three engines starting at once on a small CI runner is where flakes come from.
    fileParallelism: false,
  },
});
