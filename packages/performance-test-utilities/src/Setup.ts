/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { IModelHost } from "@itwin/core-backend";
import { Logger, LogLevel } from "@itwin/core-bentley";
import { Datasets } from "./Datasets.js";

beforeAll(async () => {
  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.Warning);
  Logger.setLevel("i18n", LogLevel.Error);
  Logger.setLevel("SQLite", LogLevel.Error);
  Logger.setLevel("ECDb", LogLevel.None);

  await IModelHost.startup({ profileName: "presentation-performance-tests" });
  await Datasets.initialize();
  // Creating all datasets when they aren't cached takes several minutes.
}, 600_000);

afterAll(async () => {
  await IModelHost.shutdown();
});
