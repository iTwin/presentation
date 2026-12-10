/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { performanceTestProjectOptions } from "presentation-performance-test-utilities/config";
import { defineConfig } from "vitest/config";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "hierarchies-react-unit",
          include: ["src/test/unit/**/*.test.{ts,tsx}"],
          testTimeout: 60000,
          environment: "happy-dom",
          setupFiles: ["./src/test/unit/setup.ts"],
          clearMocks: true,
          restoreMocks: true,
          mockReset: true,
          css: false,
        },
      },
      {
        plugins: [react()],
        optimizeDeps: { include: ["@mui/material"] },
        test: {
          name: "hierarchies-react-components",
          include: ["src/test/components/**/*.test.{ts,tsx}"],
          setupFiles: ["./src/test/components/setup.tsx"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [{ browser: "chromium", viewport: { width: 800, height: 600 } }],
            expect: {
              toMatchScreenshot: {
                comparatorName: "pixelmatch",
                /* Any pixel differing by more than 5% (YIQ color distance) fails; tolerates only subtle antialiasing noise. */
                comparatorOptions: { threshold: 0.05 },
              },
            },
          },
        },
      },
      {
        // measure the same React Compiler output as the published build
        plugins: [react(), babel({ presets: [reactCompilerPreset({ target: "18" })] })],
        // `@itwin/core-backend` is only loaded by Node test setups
        optimizeDeps: { include: ["@mui/material"], exclude: ["@itwin/core-backend"] },
        test: {
          ...performanceTestProjectOptions,
          name: "hierarchies-react-performance",
          browser: {
            enabled: true,
            // lets tests collect garbage before measuring
            provider: playwright({ launchOptions: { args: ["--js-flags=--expose-gc"] } }),
            headless: true,
            screenshotFailures: false,
            instances: [{ browser: "chromium", viewport: { width: 800, height: 600 } }],
          },
        },
      },
    ],
    slowTestThreshold: 500,
  },
});
