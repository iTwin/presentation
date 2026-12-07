/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { loadHierarchy } from "presentation-performance-test-utilities";
import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
import { createIModelHierarchyProvider, createLimitingECSqlQueryExecutor } from "@itwin/presentation-hierarchies";

import type { IModelDb } from "@itwin/core-backend";
import type {
  GetHierarchyNodesProps,
  HierarchyDefinition,
  HierarchyNode,
  HierarchySearchTree,
  LimitingECSqlQueryExecutor,
} from "@itwin/presentation-hierarchies";
import type { ECSchemaProvider } from "@itwin/presentation-shared";

interface ProviderOptionsBase {
  rowLimit?: number | "unbounded";
  getHierarchyFactory(imodelAccess: IModelAccess): HierarchyDefinition;
  search?: { paths: HierarchySearchTree[] };
}
type ProviderOptionsWithIModel = { iModel: IModelDb } & ProviderOptionsBase;

type ProviderOptionsWithIModelAccess = { imodelAccess: IModelAccess } & ProviderOptionsBase;

type ProviderOptions = ProviderOptionsWithIModel | ProviderOptionsWithIModelAccess;

const DEFAULT_ROW_LIMIT = 1000;

export type IModelAccess = ECSchemaProvider & LimitingECSqlQueryExecutor & { imodelKey: string };

export class StatelessHierarchyProvider<TNode extends HierarchyNode = HierarchyNode> {
  public constructor(
    private readonly _provider: { getNodes: (props: GetHierarchyNodesProps<TNode>) => AsyncIterableIterator<TNode> },
  ) {}

  public async loadHierarchy(props?: { depth?: number }): Promise<number> {
    return loadHierarchy(this._provider, props);
  }

  public static async create(props: ProviderOptions): Promise<StatelessHierarchyProvider> {
    const imodelAccess =
      "iModel" in props
        ? await StatelessHierarchyProvider.createIModelAccess(props.iModel, props.rowLimit)
        : props.imodelAccess;
    const hierarchyProvider = createIModelHierarchyProvider({
      imodelAccess,
      hierarchyDefinition: props.getHierarchyFactory(imodelAccess),
      queryCacheSize: 0,
      search: props.search ? { paths: props.search.paths } : undefined,
    });
    return new StatelessHierarchyProvider(hierarchyProvider);
  }

  public static async createIModelAccess(imodel: IModelDb, rowLimit?: number | "unbounded"): Promise<IModelAccess> {
    const schemaProvider = createECSchemaProvider(imodel);
    const rowLimitToUse = rowLimit ?? DEFAULT_ROW_LIMIT;
    const imodelAccess = {
      imodelKey: imodel.key,
      ...schemaProvider,
      ...createLimitingECSqlQueryExecutor(createECSqlQueryExecutor(imodel), rowLimitToUse),
    };
    return imodelAccess;
  }
}
