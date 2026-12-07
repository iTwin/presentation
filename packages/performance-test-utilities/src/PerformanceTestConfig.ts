/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { fileURLToPath } from "url";
import { defineConfig, mergeConfig } from "vitest/config";
import TestReporter from "./TestReporter.js";

import type { ViteUserConfig } from "vitest/config";
import type { Summary } from "./MainThreadBlocksDetector.js";

declare module "vitest" {
  interface TaskMeta {
    /** Measured duration of the test, in milliseconds. */
    duration?: number;
    /** Main thread blocks detected while measuring the test. */
    blockingSummary?: Summary;
  }
}

/** Runs `src/test/performance` tests one file at a time and reports their measurements. */
export const basePerformanceTestConfig: ViteUserConfig = defineConfig({
  test: {
    include: ["src/test/performance/**/*.test.{ts,tsx}"],
    testTimeout: 600_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    reporters: [new TestReporter()],
  },
});

/** `basePerformanceTestConfig` with `IModelHost`, the datasets and explicit garbage collection set up for Node tests. */
export const performanceTestConfig: ViteUserConfig = mergeConfig(
  basePerformanceTestConfig,
  defineConfig({
    test: {
      pool: "forks",
      // `run` collects garbage before each measurement
      execArgv: ["--expose-gc"],
      setupFiles: [fileURLToPath(new URL("./Setup.js", import.meta.url))],
    },
  }),
);
