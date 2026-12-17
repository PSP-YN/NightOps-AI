import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.ts"],
      exclude: ["src/web/**", "src/domain/types.ts", "src/overnight.ts"],
      thresholds: { lines: 90, statements: 80, functions: 70, branches: 70 },
      all: true
    }
  }
});
