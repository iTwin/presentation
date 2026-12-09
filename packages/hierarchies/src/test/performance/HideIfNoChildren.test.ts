/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Datasets } from "presentation-performance-test-utilities/datasets";
import { run } from "presentation-performance-test-utilities/utils";
import { describe, expect } from "vitest";
import { SnapshotDb } from "@itwin/core-backend";
import { createPredicateBasedHierarchyDefinition } from "../../hierarchies/imodel/PredicateBasedHierarchyDefinition.js";
import { StatelessHierarchyProvider } from "./StatelessHierarchyProvider.js";

import type { IModelDb } from "@itwin/core-backend";
import type { HierarchyLevelDefinition } from "../../hierarchies/imodel/IModelHierarchyDefinition.js";
import type { DefineInstanceNodeChildHierarchyLevelProps } from "../../hierarchies/imodel/PredicateBasedHierarchyDefinition.js";

describe("hide if no children", () => {
  const setup = () => SnapshotDb.openFile(Datasets.getDataset({ name: "50k elements in 500 classes" }).imodelPath);
  const cleanup = (imodel: IModelDb) => imodel.close();

  run({
    testName: `required to finalize root, w/o children`,
    setup,
    cleanup,
    test: async (iModel) => {
      const provider = await StatelessHierarchyProvider.create({
        iModel,
        getHierarchyFactory: (imodelAccess) => {
          return createPredicateBasedHierarchyDefinition({
            imodelAccess,
            hierarchy: {
              rootNodes: async ({ createSelectClause }) =>
                createPhysicalElementsHierarchyLevelDefinition({ createSelectClause, limit: 5 }),
              childNodes: [
                {
                  parentInstancesNodePredicate: `BisCore.PhysicalElement`,
                  definitions: async ({
                    parentNode,
                    createSelectClause,
                  }: DefineInstanceNodeChildHierarchyLevelProps) => {
                    const depth = parentNode.parentKeys.length + 1;
                    return createPhysicalElementsHierarchyLevelDefinition({
                      createSelectClause,
                      limit: 1000,
                      hideIfNoChildren: true,
                      hasChildren: depth >= 2 ? false : undefined,
                    });
                  },
                },
              ],
            },
          });
        },
        rowLimit: "unbounded",
      });
      const result = await provider.loadHierarchy({ depth: 1 });
      expect(result).toBe(5);
    },
  });

  run({
    testName: `required to finalize root, w/ children`,
    setup,
    cleanup,
    test: async (iModel) => {
      const provider = await StatelessHierarchyProvider.create({
        iModel,
        getHierarchyFactory: (imodelAccess) => {
          return createPredicateBasedHierarchyDefinition({
            imodelAccess,
            hierarchy: {
              rootNodes: async ({ createSelectClause }) =>
                createPhysicalElementsHierarchyLevelDefinition({ createSelectClause, limit: 5 }),
              childNodes: [
                {
                  parentInstancesNodePredicate: `BisCore.PhysicalElement`,
                  definitions: async ({
                    parentNode,
                    createSelectClause,
                  }: DefineInstanceNodeChildHierarchyLevelProps) => {
                    const depth = parentNode.parentKeys.length + 1;
                    return createPhysicalElementsHierarchyLevelDefinition({
                      createSelectClause,
                      limit: 1000,
                      hideIfNoChildren: true,
                      hasChildren: depth >= 2 ? true : undefined,
                    });
                  },
                },
              ],
            },
          });
        },
        rowLimit: "unbounded",
      });
      const result = await provider.loadHierarchy({ depth: 1 });
      expect(result).toBe(5);
    },
  });
});

async function createPhysicalElementsHierarchyLevelDefinition(props: {
  createSelectClause: DefineInstanceNodeChildHierarchyLevelProps["createSelectClause"];
  limit: number;
  hasChildren?: boolean;
  hideIfNoChildren?: boolean;
}): Promise<HierarchyLevelDefinition> {
  const { createSelectClause, limit, hasChildren, hideIfNoChildren } = props;
  return [
    {
      fullClassName: `BisCore.PhysicalElement`,
      query: {
        ecsql: `
          SELECT ${await createSelectClause({
            ecClassId: { selector: `this.ECClassId` },
            ecInstanceId: { selector: `this.ECInstanceId` },
            nodeLabel: { selector: `this.UserLabel` },
            hasChildren,
            hideIfNoChildren,
          })}
          FROM BisCore.PhysicalElement AS this
          LIMIT ${limit}
        `,
      },
    },
  ];
}
