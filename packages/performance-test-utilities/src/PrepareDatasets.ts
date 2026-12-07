/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { IModelHost } from "@itwin/core-backend";
import { Datasets } from "./Datasets.js";

await IModelHost.startup({ profileName: "presentation-performance-tests" });
try {
  await Datasets.initialize();
} finally {
  await IModelHost.shutdown();
}
