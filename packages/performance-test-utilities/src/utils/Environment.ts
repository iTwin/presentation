/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { IModelHost } from "@itwin/core-backend";
import { Logger, LogLevel } from "@itwin/core-bentley";
import { Datasets } from "../datasets/Datasets.js";

/** Starts `IModelHost` and initializes the datasets, creating any that are missing. */
export async function initialize() {
  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.Warning);
  Logger.setLevel("i18n", LogLevel.Error);
  Logger.setLevel("SQLite", LogLevel.Error);
  Logger.setLevel("ECDb", LogLevel.None);

  await IModelHost.startup({ profileName: "presentation-performance-tests" });
  await Datasets.initialize();
}

export async function terminate() {
  await IModelHost.shutdown();
}
