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
          name: "tree-definitions-unit",
          include: ["src/test/unit/**/*.test.ts"],
          environment: "node",
          restoreMocks: true,
        },
      },
      {
        test: {
          ...nodePerformanceTestProjectOptions,
          name: "tree-definitions-performance",
          setupFiles: ["./src/test/performance/setup.ts"],
        },
      },
    ],
  },
});
