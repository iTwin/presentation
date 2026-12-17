/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { describe, expect } from "vitest";
import { createContentProvider, resolveContentSources } from "../../content/Content.js";
import { runContentTest } from "./ContentTestUtilities.js";

describe("Content items", () => {
  // A base class target over many concrete classes yields thousands of fields, while each item has values for only a
  // few of them, so the time depends on whether item loading scales with the descriptor or with the item's values.
  runContentTest({
    testName: "all Baytown elements through the BisCore.Element target, unsorted",
    imodelName: "baytown",
    setup: async ({ imodelAccess, config }) => {
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "BisCore.Element" }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      await provider.getContentDescriptor();
      const [countRow] = await collect(
        imodelAccess.createQueryReader({ ecsql: "SELECT COUNT(*) FROM BisCore.Element" }, { rowFormat: "Indexes" }),
      );
      return { provider, expectedCount: countRow[0] };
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
