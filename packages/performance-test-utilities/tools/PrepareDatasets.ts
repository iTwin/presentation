/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Datasets } from "../src/datasets/Datasets.js";
import { initialize, terminate } from "../src/utils/Environment.js";

await initialize();
await Datasets.initialize();
await terminate();
