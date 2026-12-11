/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { initialize, terminate } from "../src/backend/Environment.js";
import { Datasets } from "../src/datasets/Datasets.js";

await initialize();
await Datasets.initialize();
await terminate();
