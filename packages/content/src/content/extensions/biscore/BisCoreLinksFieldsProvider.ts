/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createDefaultValueFormatter, formatConcatenatedValue } from "@itwin/presentation-shared";
import { defineExternalFieldsProvider } from "../ExternalFieldsProvider.js";

import type { ECSchemaProvider } from "@itwin/presentation-shared";
import type { NonEmptyRelationshipPath } from "../../ContentTarget.js";

const linkClass = "BisCore.UrlLink";
const valueFormatter = createDefaultValueFormatter();
const linksPath: NonEmptyRelationshipPath = [
  {
    sourceClassName: "BisCore.Element",
    targetClassName: "BisCore.UrlLink",
    relationshipName: "BisCore.ElementHasLinks",
  },
];
const otherLinksPath: NonEmptyRelationshipPath = [
  {
    sourceClassName: "BisCore.Element",
    targetClassName: "BisCore.LinkElement",
    relationshipName: "BisCore.ElementHasLinks",
    instanceFilter: { expression: "this.ECClassId IS NOT (BisCore.UrlLink)" },
  },
];

/**
 * Collects direct element links: URL links as label/URL pairs from their preloaded inputs, and other
 * links as labeled instance references.
 */
export function createBisCoreLinksFieldsProvider(
  imodelAccess: ECSchemaProvider,
  labels: { links: string; otherLinks: string },
) {
  return defineExternalFieldsProvider({
    id: "biscore-links_v1",
    fields: [
      {
        id: "links",
        label: labels.links,
        type: {
          kind: "array",
          elementType: {
            kind: "struct",
            className: linkClass,
            members: [
              { name: "label", label: "Label", type: { kind: "primitive", type: "String" } },
              { name: "url", label: "Path", type: { kind: "primitive", type: "String" } },
            ],
          },
        },
      },
      {
        id: "otherLinks",
        label: labels.otherLinks,
        type: { kind: "array", elementType: { kind: "navigation", targetClassName: "BisCore.LinkElement" } },
      },
    ],
    inputs: {
      otherLinks: { instance: true, related: { path: otherLinksPath, cardinalityHint: "many" } },
      labels: { instanceLabel: true, related: { path: linksPath, cardinalityHint: "many" } },
      urls: {
        propertyClassName: linkClass,
        propertyName: "Url",
        related: { path: linksPath, cardinalityHint: "many" },
      },
    },
    async getValues({ items }) {
      const elementClassNames = new Set(
        await Promise.all(
          Array.from(new Set(items.map(({ primaryKey }) => primaryKey.className)), async (className) =>
            (await imodelAccess.classDerivesFrom(className, "BisCore.Element")) ? className : undefined,
          ),
        ),
      );
      return Promise.all(
        items.map(async ({ primaryKey, inputValues }) => {
          if (!elementClassNames.has(primaryKey.className)) {
            return { links: undefined, otherLinks: undefined };
          }
          const links: Array<{ label: string; url: string }> = [];
          for (const [index, rawUrl] of inputValues.urls.entries()) {
            if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
              continue;
            }
            const labelValue = inputValues.labels[index];
            const linkLabel =
              labelValue === undefined ? "" : await formatConcatenatedValue({ value: labelValue, valueFormatter });
            links.push({ label: linkLabel, url: rawUrl });
          }
          return { links, otherLinks: inputValues.otherLinks };
        }),
      );
    },
  });
}
