/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import TestReporter from "./src/util/TestReporter.js";

export default defineConfig({
  test: {
    testTimeout: 600000,
    hookTimeout: 60000,
    fileParallelism: false,
    reporters: [new TestReporter()],
    projects: [
      {
        extends: true,
        test: {
          name: "Performance tests",
          include: ["src/**/*.test.ts"],
          pool: "forks",
          setupFiles: ["./src/setup.ts"],
        },
      },
      {
        extends: true,
        plugins: [react()],
        optimizeDeps: { include: ["@mui/material"] },
        test: {
          name: "Browser performance tests",
          include: ["src/**/*.test.tsx"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            screenshotFailures: false,
            instances: [{ browser: "chromium", viewport: { width: 800, height: 600 } }],
          },
        },
      },
    ],
  },
});
