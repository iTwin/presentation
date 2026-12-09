/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { initialize, LOGGER, terminate } from "presentation-performance-test-utilities/utils";
import { setLogger } from "../../hierarchies/Logging.js";

setLogger(LOGGER);

beforeAll(async () => {
  await initialize();
});

afterAll(async () => {
  await terminate();
});
