/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

declare module "vitest" {
  interface ProvidedContext {
    /** Number of times `run` measures each test, from the `BENCHMARK_ITERATIONS` environment variable. */
    benchmarkIterations: number;
  }
}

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
  // browser tests can't read environment variables
  provide: { benchmarkIterations: Math.max(1, Number.parseInt(process.env.BENCHMARK_ITERATIONS ?? "1") || 1) },
};
