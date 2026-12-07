/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { basePerformanceTestConfig } from "presentation-performance-test-utilities/vitest";
import { defineConfig, mergeConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";

export default mergeConfig(
  basePerformanceTestConfig,
  defineConfig({
    plugins: [react()],
    optimizeDeps: { include: ["@mui/material"] },
    test: {
      browser: {
        enabled: true,
        provider: playwright(),
        headless: true,
        screenshotFailures: false,
        instances: [{ browser: "chromium", viewport: { width: 800, height: 600 } }],
      },
    },
  }),
);
