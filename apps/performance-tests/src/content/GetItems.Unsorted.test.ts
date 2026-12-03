/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect } from "vitest";
import { createContentProvider, resolveContentSources } from "@itwin/presentation-content";
import { runContentTest } from "./ContentTestUtilities.js";
import { runSingleClassItemsTest } from "./SingleClassItems.js";

describe("Content items", () => {
  // Full iteration exposes repeated work per page, including default model and category label loading;
  // first-page timing separates latency from full iteration.
  runSingleClassItemsTest({ sorted: false, scope: "first page" });
  runSingleClassItemsTest({ sorted: false, scope: "all items" });

  runContentTest({
    testName: "all 50k items in 500 classes through 1 base class target, unsorted",
    imodelName: "50k elements in 500 classes",
    setup: async ({ imodelAccess, config, dataset: { meta } }) => {
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: `${meta.schema.name}.${meta.schema.baseClassName}` }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      await provider.getContentDescriptor();
      return { provider, expectedCount: meta.elementCount };
    },
    test: async ({ provider, expectedCount }) => {
      let count = 0;
      for await (const _ of provider.getItems()) {
        ++count;
      }
      expect(count).toBe(expectedCount);
    },
  });
});
