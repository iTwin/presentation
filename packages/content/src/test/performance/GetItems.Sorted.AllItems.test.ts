/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { assert, describe, expect } from "vitest";
import { createContentProvider, resolveContentSources } from "../../content/Content.js";
import { getPropertyFields, runContentTest } from "./ContentTestUtilities.js";
import { runSingleClassItemsTest } from "./SingleClassItems.js";

import type { ContentTarget } from "../../content/ContentTarget.js";
import type { ContentFilters } from "./ContentSelectionScenarios.js";

describe("Content items", () => {
  runSingleClassItemsTest({ sorted: true, scope: "all items" });

  // Sorting separates key selection from page value lookups through the polymorphic base class.
  runContentTest({
    testName: "all 50k items in 500 classes through 1 base class target, sorted",
    imodelName: "50k elements in 500 classes",
    setup: async ({ imodelAccess, config, dataset: { meta } }) => {
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: `${meta.schema.name}.${meta.schema.baseClassName}` }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();
      const field = getPropertyFields({ descriptor, propertyName: meta.schema.propertyName })[0];
      assert(field);
      return { provider, field, expectedCount: meta.elementCount };
    },
    test: async ({ provider, field, expectedCount }) => {
      let count = 0;
      for await (const _ of provider.getItems({ sorting: [{ field, direction: "asc" }] })) {
        ++count;
      }
      expect(count).toBe(expectedCount);
    },
  });

  // Every class is a separate source, but the filter matches only one of them, so values must be loaded only for that
  // source's keys.
  runContentTest({
    testName: "all items sorted across 500 class targets, with a filter matching 1 of them",
    imodelName: "50k elements in 500 classes",
    setup: async ({ imodelAccess, config, dataset: { meta } }) => {
      const { schema, classCount, elementCount, propertyValuePrefix } = meta;
      const className = (index: number) => `${schema.name}.${schema.classNamePrefix}_${index}` as const;
      const sources = await resolveContentSources({
        imodelAccess,
        targets: Array.from({ length: classCount }, (_, i): ContentTarget => ({ primaryClass: className(i) })),
        config,
      });
      expect(sources).toHaveLength(classCount);
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();
      const field = getPropertyFields({ descriptor, propertyName: schema.propertyName })[0];
      assert(field);
      const matchingClassIndex = Math.floor(classCount / 2);
      const filters: ContentFilters = [
        { field, operator: "is-equal", value: `${propertyValuePrefix}_${matchingClassIndex}` },
      ];
      return {
        provider,
        field,
        filters,
        expectedClassName: className(matchingClassIndex),
        expectedCount: elementCount / classCount,
      };
    },
    test: async ({ provider, field, filters, expectedClassName, expectedCount }) => {
      let count = 0;
      for await (const item of provider.getItems({ filters, sorting: [{ field, direction: "asc" }] })) {
        expect(item.primaryKey.className).toBe(expectedClassName);
        ++count;
      }
      expect(count).toBe(expectedCount);
    },
  });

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
      }).filter((field) => !field.related);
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
