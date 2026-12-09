/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { nodePerformanceTestProjectOptions } from "presentation-performance-test-utilities/config";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "content-unit",
          include: ["src/test/unit/**/*.test.ts"],
          testTimeout: 60000,
          env: { NODE_ENV: "development" },
          restoreMocks: true,
          clearMocks: true,
          mockReset: true,
        },
      },
      {
        test: {
          ...nodePerformanceTestProjectOptions,
          name: "content-performance",
          setupFiles: ["./src/test/performance/setup.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/content/**/*.ts"],
      reportsDirectory: "./lib/test/coverage",
      reporter: ["text-summary", "lcov", "cobertura"],
      thresholds: { statements: 100, functions: 100, branches: 100, lines: 100 },
    },
  },
});
