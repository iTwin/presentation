/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { LOGGER } from "presentation-performance-test-utilities/utils";
import { asyncScheduler, expand, filter, finalize, from, observeOn, of, tap } from "rxjs";
import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
import { createIModelHierarchyProvider } from "../../hierarchies/imodel/IModelHierarchyProvider.js";
import { createLimitingECSqlQueryExecutor } from "../../hierarchies/imodel/LimitingECSqlQueryExecutor.js";

import type { IModelDb } from "@itwin/core-backend";
import type { ECSchemaProvider } from "@itwin/presentation-shared";
import type { HierarchyNode } from "../../hierarchies/HierarchyNode.js";
import type { GetHierarchyNodesProps } from "../../hierarchies/HierarchyProvider.js";
import type { HierarchySearchTree } from "../../hierarchies/HierarchySearch.js";
import type { HierarchyDefinition } from "../../hierarchies/imodel/IModelHierarchyDefinition.js";
import type { LimitingECSqlQueryExecutor } from "../../hierarchies/imodel/LimitingECSqlQueryExecutor.js";

interface ProviderOptionsBase {
  rowLimit?: number | "unbounded";
  getHierarchyFactory(imodelAccess: IModelAccess): HierarchyDefinition;
  search?: { paths: HierarchySearchTree[] };
}
type ProviderOptionsWithIModel = { iModel: IModelDb } & ProviderOptionsBase;

type ProviderOptionsWithIModelAccess = { imodelAccess: IModelAccess } & ProviderOptionsBase;

type ProviderOptions = ProviderOptionsWithIModel | ProviderOptionsWithIModelAccess;

const LOG_CATEGORY = "Presentation.PerformanceTests.StatelessHierarchyProvider";

function log(messageOrCallback: string | (() => string)) {
  if (LOGGER.isEnabled(LOG_CATEGORY, "trace")) {
    LOGGER.logTrace(LOG_CATEGORY, typeof messageOrCallback === "string" ? messageOrCallback : messageOrCallback());
  }
}

const DEFAULT_ROW_LIMIT = 1000;

export type IModelAccess = ECSchemaProvider & LimitingECSqlQueryExecutor & { imodelKey: string };

export class StatelessHierarchyProvider<TNode extends HierarchyNode = HierarchyNode> {
  public constructor(
    private readonly _provider: { getNodes: (props: GetHierarchyNodesProps<TNode>) => AsyncIterableIterator<TNode> },
  ) {}

  public async loadHierarchy(props?: { depth?: number }): Promise<number> {
    const depth = props?.depth;

    let nodeCount = 0;
    return new Promise<number>((resolve, reject) => {
      const nodesObservable = of<TNode | undefined>(undefined).pipe(
        expand((parentNode) => {
          const parentNodeLabel = parentNode ? parentNode.label : "<root>";
          log(`Requesting children for ${parentNodeLabel}`);
          return from(this._provider.getNodes({ parentNode })).pipe(
            finalize(() => {
              log(`Got children for ${parentNodeLabel}`);
            }),
            tap(() => ++nodeCount),
            filter((node) => node.children && (!depth || getNodeDepth(node) < depth)),
            observeOn(asyncScheduler),
          );
        }, 1),
      );
      nodesObservable.subscribe({ complete: () => resolve(nodeCount), error: reject });
    });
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

function getNodeDepth(node: HierarchyNode): number {
  return node.parentKeys.length + 1;
}
