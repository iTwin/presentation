/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll } from "vitest";
import { initialize, terminate } from "presentation-performance-test-utilities/utils";

beforeAll(async () => {
  await initialize();
});

afterAll(async () => {
  await terminate();
});
