/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "Tree definitions",
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "src/test/performance/**"],
    environment: "node",
    restoreMocks: true,
  },
});
