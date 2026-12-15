/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { getInstanceKeyString } from "./InstanceLabels";

import type { ContentItem } from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type { DeepReadonly, InstanceKey } from "@itwin/presentation-shared";

/*
 * Simulates a selection that includes an element from another iModel, as the test app opens one iModel at a time. The
 * simulated element is a copy of the first selected element with another ID, as if it was an element of the same class
 * in another iModel with the same schema, e.g. another discipline's model of the same project. It's shown like any
 * other element, except that it's of another iModel, so it shows how elements of different iModels are told apart.
 * Actions that need the element to be in the opened iModel, like selecting it in the view, skip it.
 *
 * A real selection spanning iModels needs instance keys that tell the iModel, which `InstanceKey` doesn't, and
 * content loaded from each iModel, with fields merged only when they're of the same schema property.
 */

/** Name of the iModel that the simulated element is in. */
export const SIMULATED_IMODEL_NAME = "Plant B";

/** An ID that the opened iModel doesn't have: the first element of briefcase 3, labeled "[3-1]" like iModel elements. */
const SIMULATED_ID = "0x30000000001";

const cache = new WeakMap<Content, Content>();
const elementCache = new WeakMap<Content, Content>();

/** Adds the simulated element to content, as a copy of its first item. */
export function withSimulatedElement(content: Content): Content {
  let result = cache.get(content);
  if (!result) {
    const source = content.items[0] as ContentItem | undefined;
    result = source
      ? {
          descriptor: content.descriptor,
          items: [
            ...content.items,
            {
              descriptor: source.descriptor,
              primaryKey: { className: source.primaryKey.className, id: SIMULATED_ID },
              values: source.values,
              getValue: (field) => source.getValue(field),
              getRelatedInstances: (props) => source.getRelatedInstances(props),
            },
          ],
        }
      : content;
    cache.set(content, result);
  }
  return result;
}

export function isSimulatedElement(key: DeepReadonly<InstanceKey>): boolean {
  return key.id === SIMULATED_ID;
}

/**
 * Content of the simulated element alone, for showing its properties when it's opened, e.g. from the list of selected
 * elements, as its properties can't be loaded from the opened iModel.
 */
export function getSimulatedElementContent(selectionContent: Content): Content {
  let result = elementCache.get(selectionContent);
  if (!result) {
    const content = withSimulatedElement(selectionContent);
    result = {
      descriptor: content.descriptor,
      items: content.items.filter((item) => isSimulatedElement(item.primaryKey)),
    };
    elementCache.set(selectionContent, result);
  }
  return result;
}

/** Labels of instances, with the simulated element labeled like elements of its class are, e.g. "Pump [3-1]". */
export function withSimulatedElementLabel(props: {
  instanceLabels: Map<string, string>;
  instanceKeys: ReadonlyArray<DeepReadonly<InstanceKey>>;
  classLabels: Map<string, string>;
}): Map<string, string> {
  const { instanceLabels, instanceKeys, classLabels } = props;
  const simulated = instanceKeys.find(isSimulatedElement);
  if (!simulated) {
    return instanceLabels;
  }
  const classLabel = classLabels.get(simulated.className) || simulated.className.split(".").pop() || "";
  return new Map(instanceLabels).set(getInstanceKeyString(simulated), `${classLabel} [3-1]`);
}

/**
 * iModels of the given elements, in the order their first elements are, with how many of the elements each has. More
 * than one means the elements are of different iModels.
 */
export function getElementIModels(
  keys: ReadonlyArray<DeepReadonly<InstanceKey>>,
  getIModelName: (key: DeepReadonly<InstanceKey>) => string,
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  keys.forEach((key) => counts.set(getIModelName(key), (counts.get(getIModelName(key)) ?? 0) + 1));
  return [...counts].map(([name, count]) => ({ name, count }));
}
