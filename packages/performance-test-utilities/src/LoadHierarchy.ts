/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { asyncScheduler, expand, filter, finalize, from, observeOn, of, tap } from "rxjs";
import { LOGGER } from "./Logging.js";

const LOG_CATEGORY = "Presentation.PerformanceTests.LoadHierarchy";

function log(messageOrCallback: string | (() => string)) {
  if (LOGGER.isEnabled(LOG_CATEGORY, "trace")) {
    LOGGER.logTrace(LOG_CATEGORY, typeof messageOrCallback === "string" ? messageOrCallback : messageOrCallback());
  }
}

/** Subset of `HierarchyNode`; this package can't depend on `@itwin/presentation-hierarchies`, which uses it. */
interface HierarchyNodeLike {
  label: string;
  children: boolean;
  parentKeys: unknown[];
}

/** Loads the hierarchy, or its first `depth` levels, and returns the number of loaded nodes. */
export async function loadHierarchy<TNode extends HierarchyNodeLike>(
  provider: { getNodes(props: { parentNode: TNode | undefined }): AsyncIterableIterator<TNode> },
  props?: { depth?: number },
): Promise<number> {
  const depth = props?.depth;

  let nodeCount = 0;
  return new Promise<number>((resolve, reject) => {
    const nodesObservable = of<TNode | undefined>(undefined).pipe(
      expand((parentNode) => {
        const parentNodeLabel = parentNode ? parentNode.label : "<root>";
        log(`Requesting children for ${parentNodeLabel}`);
        return from(provider.getNodes({ parentNode })).pipe(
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

function getNodeDepth(node: HierarchyNodeLike): number {
  return node.parentKeys.length + 1;
}
