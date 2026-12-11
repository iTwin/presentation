/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Datasets } from "presentation-performance-test-utilities/datasets";
import { run } from "presentation-performance-test-utilities/utils";
import { describe, expect } from "vitest";
import { SnapshotDb } from "@itwin/core-backend";
import { createStreamingIModelHierarchyProvider } from "@itwin/presentation-hierarchies";
import { createModelsTree } from "../../tree-definitions/trees/models-tree/CreateModelsTree.js";
import { StatelessHierarchyProvider } from "./StatelessHierarchyProvider.js";

import type { IModelDb } from "@itwin/core-backend";
import type { ECSqlQueryDef, InstanceKey } from "@itwin/presentation-shared";
import type { IModelAccess } from "./StatelessHierarchyProvider.js";

describe("models tree", () => {
  const getHierarchyFactory = (imodelAccess: IModelAccess) => createModelsTree({ imodelAccess }).hierarchyDefinition;
  const setup = () => SnapshotDb.openFile(Datasets.getDataset({ name: "baytown" }).imodelPath);
  const cleanup = (imodel: IModelDb) => imodel.close();

  run({
    testName: "initial (Baytown)",
    setup,
    cleanup,
    test: async (iModel) => {
      const provider = await StatelessHierarchyProvider.create({ iModel, getHierarchyFactory });
      const result = await provider.loadHierarchy({ depth: 2 });
      expect(result).toBeGreaterThan(0);
    },
  });

  run({
    testName: "full (Baytown)",
    setup,
    cleanup,
    test: async (iModel) => {
      const provider = await StatelessHierarchyProvider.create({ iModel, getHierarchyFactory });
      const result = await provider.loadHierarchy();
      expect(result).toBeGreaterThan(0);
    },
  });

  run({
    testName: "full streaming (Baytown)",
    setup,
    cleanup,
    test: async (iModel) => {
      const imodelAccess = await StatelessHierarchyProvider.createIModelAccess(iModel);
      using provider = createStreamingIModelHierarchyProvider({
        imodelAccess,
        hierarchyDefinition: getHierarchyFactory(imodelAccess),
      });
      const result = await new StatelessHierarchyProvider(provider).loadHierarchy();
      expect(result).toBeGreaterThan(0);
    },
  });

  const singleClassElementsDataset = () => Datasets.getDataset({ name: "50k single-class elements" });
  const setup50kElements = () => SnapshotDb.openFile(singleClassElementsDataset().imodelPath);
  // root subject, model and category nodes above the element nodes
  const singleClassElementsAncestorNodesCount = 3;

  run({
    testName: "full (50k single-class elements)",
    setup: setup50kElements,
    cleanup,
    test: async (iModel) => {
      // all elements are in a single hierarchy level, so the limit has to fit all of them
      const provider = await StatelessHierarchyProvider.create({ iModel, getHierarchyFactory, rowLimit: 100_000 });
      const result = await provider.loadHierarchy();
      // + 1 class grouping node for the elements
      expect(result).toBe(singleClassElementsDataset().meta.elementCount + singleClassElementsAncestorNodesCount + 1);
    },
  });

  run({
    testName: "full streaming (50k single-class elements)",
    setup: setup50kElements,
    cleanup,
    test: async (iModel) => {
      const imodelAccess = await StatelessHierarchyProvider.createIModelAccess(iModel);
      using provider = createStreamingIModelHierarchyProvider({
        imodelAccess,
        hierarchyDefinition: getHierarchyFactory(imodelAccess),
      });
      const result = await new StatelessHierarchyProvider(provider).loadHierarchy();
      expect(result).toBe(singleClassElementsDataset().meta.elementCount + singleClassElementsAncestorNodesCount);
    },
  });

  run<{ imodel: SnapshotDb; imodelAccess: IModelAccess; targetItems: Array<InstanceKey> }>({
    testName: "creates initial filtered view for 50k target items",
    setup: async () => {
      const { imodelPath, meta } = Datasets.getDataset({ name: "50k functional 3D elements" });
      const imodel = SnapshotDb.openFile(imodelPath);
      try {
        const imodelAccess = await StatelessHierarchyProvider.createIModelAccess(imodel, "unbounded");
        const targetItems = new Array<InstanceKey>();
        const query: ECSqlQueryDef = {
          ecsql: `SELECT CAST(IdToHex(ECInstanceId) AS TEXT) AS ECInstanceId FROM ${meta.physicalElementClassName}`,
        };
        for await (const row of imodelAccess.createQueryReader(query, { limit: "unbounded" })) {
          targetItems.push({ id: row.ECInstanceId, className: meta.physicalElementClassName });
        }
        expect(targetItems).toHaveLength(meta.elementCount);
        return { imodel, imodelAccess, targetItems };
      } catch (error) {
        imodel.close();
        throw error;
      }
    },
    cleanup: (props) => props.imodel.close(),
    test: async ({ imodelAccess, targetItems }) => {
      const abortSignal = new AbortController().signal;
      const modelsTree = createModelsTree({ imodelAccess });
      const search = { paths: await modelsTree.createSearchTree({ limit: "unbounded", targetItems, abortSignal }) };
      const countTargets = (nodes: typeof search.paths): number =>
        nodes.reduce(
          (acc, node) =>
            acc + (node.isTarget || !node.children ? 1 : 0) + (node.children ? countTargets(node.children) : 0),
          0,
        );
      expect(countTargets(search.paths)).toBe(targetItems.length);
      const provider = await StatelessHierarchyProvider.create({
        imodelAccess,
        getHierarchyFactory: () => modelsTree.hierarchyDefinition,
        search,
      });
      const result = await provider.loadHierarchy({ depth: 2 });
      // The physical model and its spatial category.
      expect(result).toBe(2);
    },
  });
});
