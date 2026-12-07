/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "Content tests",
    include: ["src/test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "src/test/performance/**"],
    testTimeout: 60000,
    env: { NODE_ENV: "development" },
    restoreMocks: true,
    clearMocks: true,
    mockReset: true,
    coverage: {
      provider: "v8",
      include: ["src/content/**/*.ts"],
      reportsDirectory: "./lib/test/coverage",
      reporter: ["text-summary", "lcov", "cobertura"],
      thresholds: { statements: 100, functions: 100, branches: 100, lines: 100 },
    },
  },
});
