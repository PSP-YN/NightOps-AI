import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.ts"],
      exclude: ["src/web/**", "src/domain/types.ts"],
      thresholds: { lines: 90, statements: 85, functions: 80, branches: 75 },
      all: true
    }
  }
});
