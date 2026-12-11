/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createIModelInstanceLabelSelectClauseFactory } from "@itwin/presentation-shared";
import { buildContentDefinition } from "./definition-building/BuildContentDefinition.js";
import { getInstanceKeys } from "./query/GetInstanceKeys.js";
import { getSize } from "./query/GetSize.js";
import { getItems } from "./query/value-loading/GetItems.js";
import {
  getRelatedInstances,
  getRelatedInstancesSize,
  getRelatedInstancesSizes,
} from "./query/value-loading/GetRelatedInstances.js";

import type { IInstanceLabelSelectClauseFactory, Props } from "@itwin/presentation-shared";
import type { ContentProvider, createContentProvider } from "./Content.js";
import type { ContentDefinition } from "./definition-building/BuildContentDefinition.js";

/**
 * Builds the stateful content provider returned by `createContentProvider`.
 *
 * The descriptor is built lazily on the first `getContentDescriptor` call and cached; the
 * remaining methods are query-stage concerns handled by later pipeline stages.
 */
export function createContentProviderImpl(props: Props<typeof createContentProvider>): ContentProvider {
  const { imodelAccess, sources, config } = props;
  let definition: Promise<ContentDefinition> | undefined;
  async function getContentDefinition() {
    definition ??= buildContentDefinition({ imodelAccess, sources, config });
    return definition;
  }
  // The default factory reads its label override rules lazily, on the first select clause it creates, so
  // content without navigation properties never pays for them.
  let labelsFactory: IInstanceLabelSelectClauseFactory | undefined;
  function getLabelsFactory() {
    labelsFactory ??= config?.labelsFactory ?? createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
    return labelsFactory;
  }

  return {
    async getContentDescriptor() {
      const contentDefinition = await getContentDefinition();
      return contentDefinition.descriptor;
    },
    async getSize(options) {
      return getSize({ imodelAccess, sources, filters: options?.filters });
    },
    getInstanceKeys(options) {
      return getInstanceKeys({ imodelAccess, sources, filters: options?.filters });
    },
    getItems(options) {
      return getItems({
        imodelAccess,
        getContentDefinition,
        sources,
        labelsFactory: getLabelsFactory(),
        filters: options?.filters,
        sorting: options?.sorting,
      });
    },
    async getRelatedInstancesSize(options) {
      return getRelatedInstancesSize({
        imodelAccess,
        primaryKey: options.primaryKey,
        pathFromTarget: options.pathFromTarget,
      });
    },
    async getRelatedInstancesSizes(options) {
      return getRelatedInstancesSizes({
        imodelAccess,
        primaryKey: options.primaryKey,
        pathsFromTarget: options.pathsFromTarget,
      });
    },
    getRelatedInstances(options) {
      return getRelatedInstances({
        imodelAccess,
        getContentDefinition,
        labelsFactory: getLabelsFactory(),
        primaryKey: options.primaryKey,
        pathFromTarget: options.pathFromTarget,
        page: options.page,
        includeLabels: options.includeLabels,
      });
    },
  };
}
