/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { setLogger } from "@itwin/presentation-hierarchies";
import { initialize, LOGGER, terminate } from "presentation-performance-test-utilities/utils";

setLogger(LOGGER);

beforeAll(async () => {
  await initialize();
});

afterAll(async () => {
  await terminate();
});
