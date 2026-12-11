/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { Datasets } from "presentation-performance-test-utilities/datasets";
import { initialize, terminate } from "presentation-performance-test-utilities/backend";
import { LOGGER } from "presentation-performance-test-utilities/utils";
import { setLogger } from "../../hierarchies/Logging.js";

beforeAll(async () => {
  setLogger(LOGGER);
  await initialize();
  await Datasets.initialize();
});

afterAll(async () => {
  await terminate();
});
