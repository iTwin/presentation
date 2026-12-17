/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IModelHost } from "@itwin/core-backend";
import { Logger, LogLevel } from "@itwin/core-bentley";

let cacheDir: string | undefined;

export async function initialize() {
  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.Warning);
  Logger.setLevel("i18n", LogLevel.Error);
  Logger.setLevel("SQLite", LogLevel.Error);
  Logger.setLevel("ECDb", LogLevel.None);

  cacheDir = await mkdtemp(join(tmpdir(), "presentation-performance-tests-"));
  await IModelHost.startup({ cacheDir });
}

export async function terminate() {
  await IModelHost.shutdown();
  if (cacheDir !== undefined) {
    await rm(cacheDir, { recursive: true, force: true });
    cacheDir = undefined;
  }
}
