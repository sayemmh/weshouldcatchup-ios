import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts"], maxWorkers: 4 } },
      {
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          globalSetup: "test/support/emulator.ts",
          // Contention tests wait for the emulator's lock timeouts, which take seconds.
          testTimeout: 60_000,
          hookTimeout: 60_000,
          maxWorkers: 4,
        },
      },
      {
        // The app's own Swift code against this server. Needs Swift 6, so `npm test` leaves it out.
        test: {
          name: "app",
          include: ["test/app/**/*.test.ts"],
          globalSetup: "test/support/emulator.ts",
          testTimeout: 600_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
