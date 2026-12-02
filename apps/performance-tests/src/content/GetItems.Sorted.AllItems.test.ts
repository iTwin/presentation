/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect } from "vitest";
import { createContentProvider, resolveContentSources } from "@itwin/presentation-content";
import { getPropertyFields, runContentTest } from "./ContentTestUtilities.js";
import { runSingleClassItemsTest } from "./SingleClassItems.js";

describe("Content items", () => {
  runSingleClassItemsTest({ sorted: true, scope: "all items" });

  // Both class hierarchies contribute to the same sorted stream, with only two possible sort values.
  runContentTest({
    testName: "all definition elements and models sorted together by IsPrivate",
    imodelName: "50k subcategories",
    setup: async ({ imodelAccess, config }) => {
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "BisCore.DefinitionElement" }, { primaryClass: "BisCore.Model" }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const fields = getPropertyFields({
        descriptor: await provider.getContentDescriptor(),
        propertyName: "IsPrivate",
      }).filter((field) => field.pathFromTarget.length === 0);
      expect(fields).toHaveLength(2);
      return {
        provider,
        sorting: fields.map((field) => ({ field, direction: "asc" as const })),
        expectedCount: await provider.getSize(),
      };
    },
    test: async ({ provider, sorting, expectedCount }) => {
      let count = 0;
      for await (const _ of provider.getItems({ sorting })) {
        ++count;
      }
      expect(count).toBe(expectedCount);
    },
  });
});
