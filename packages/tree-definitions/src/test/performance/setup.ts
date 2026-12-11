/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { setLogger } from "@itwin/presentation-hierarchies";
import { Datasets } from "presentation-performance-test-utilities/datasets";
import { initialize, terminate } from "presentation-performance-test-utilities/backend";
import { LOGGER } from "presentation-performance-test-utilities/utils";

beforeAll(async () => {
  setLogger(LOGGER);
  await initialize();
  await Datasets.initialize();
});

afterAll(async () => {
  await terminate();
});
