/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { performanceTestConfig } from "presentation-performance-test-utilities/vitest";
import { defineConfig, mergeConfig } from "vitest/config";

export default mergeConfig(
  performanceTestConfig,
  defineConfig({ test: { setupFiles: ["./src/test/performance/setup.ts"] } }),
);
