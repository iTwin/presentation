/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { defineExternalFieldsProvider } from "../ExternalFieldsProvider.js";

import type { ECSchemaProvider } from "@itwin/presentation-shared";

/**
 * Collects forward and reverse `BisCore.ElementRefersToElements` relationships as labeled references. The direction
 * tells whether the target element is the relationship source (`Forward`) or target (`Backward`).
 */
export function createBisCoreElementReferencesFieldsProvider(imodelAccess: ECSchemaProvider) {
  const elementPath = {
    sourceClassName: "BisCore.Element",
    targetClassName: "BisCore.Element",
    relationshipName: "BisCore.ElementRefersToElements",
  } as const;

  return defineExternalFieldsProvider({
    id: "biscore-element-references_v1",
    fields: [
      {
        id: "references",
        label: "Element References",
        type: {
          kind: "array",
          elementType: {
            kind: "struct",
            className: "BisCore.ElementRefersToElements",
            members: [
              { name: "relationship", label: "Relationship", type: { kind: "primitive", type: "String" } },
              { name: "direction", label: "Direction", type: { kind: "primitive", type: "String" } },
              { name: "element", label: "Element", type: { kind: "navigation", targetClassName: "BisCore.Element" } },
            ],
          },
        },
      },
    ],
    inputs: {
      refersTo: {
        instance: true,
        includeRelationshipClassName: true,
        related: { path: [elementPath], cardinalityHint: "many" },
      },
      referredBy: {
        instance: true,
        includeRelationshipClassName: true,
        related: { path: [{ ...elementPath, relationshipReverse: true }], cardinalityHint: "many" },
      },
    },
    async getValues({ items }) {
      const elementClasses = new Set(
        await Promise.all(
          Array.from(new Set(items.map(({ primaryKey }) => primaryKey.className)), async (className) =>
            (await imodelAccess.classDerivesFrom(className, "BisCore.Element")) ? className : undefined,
          ),
        ),
      );
      return items.map(({ primaryKey, inputValues }) => ({
        references: elementClasses.has(primaryKey.className)
          ? [
              ...inputValues.refersTo.map((reference) => ({ ...reference, direction: "Forward" })),
              ...inputValues.referredBy.map((reference) => ({ ...reference, direction: "Backward" })),
            ].map(({ relationshipClassName, direction, key, label }) => ({
              relationship: relationshipClassName,
              direction,
              element: { key, label },
            }))
          : undefined,
      }));
    },
  });
}
