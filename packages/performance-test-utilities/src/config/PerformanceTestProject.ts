/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/** Vitest project options for performance tests in `src/test/performance`. */
export const performanceTestProjectOptions = {
  include: ["src/test/performance/**/*.test.{ts,tsx}"],
  fileParallelism: false,
  testTimeout: 600_000,
  // creating missing datasets takes several minutes
  hookTimeout: 600_000,
  // `run` collects garbage before each measurement; worker threads don't accept `--expose-gc`
  pool: "forks" as const,
  execArgv: ["--expose-gc"],
};
