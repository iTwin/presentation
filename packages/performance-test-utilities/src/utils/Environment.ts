/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Logger, LogLevel } from "@itwin/core-bentley";

export async function initialize() {
  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.Warning);
  Logger.setLevel("i18n", LogLevel.Error);
  Logger.setLevel("SQLite", LogLevel.Error);
  Logger.setLevel("ECDb", LogLevel.None);

  // imported on demand so that browser tests can import `run` from the same entry point
  const { IModelHost } = await import("@itwin/core-backend");
  await IModelHost.startup({ profileName: "presentation-performance-tests" });
}

export async function terminate() {
  const { IModelHost } = await import("@itwin/core-backend");
  await IModelHost.shutdown();
}
