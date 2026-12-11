/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import { createBisCoreContentConfiguration } from "../../../../content/extensions/biscore/BisCoreContentConfiguration.js";
import { createBisCoreElementReferencesFieldsProvider } from "../../../../content/extensions/biscore/BisCoreElementReferencesFieldsProvider.js";
import {
  createBisCoreAspectsFieldsProvider,
  createBisCoreFieldsProvider,
} from "../../../../content/extensions/biscore/BisCoreFieldsProviders.js";
import { createBisCoreLinksFieldsProvider } from "../../../../content/extensions/biscore/BisCoreLinksFieldsProvider.js";
import { DEFAULT_BIS_CORE_LOCALIZED_STRINGS } from "../../../../content/extensions/biscore/BisCoreLocalizedStrings.js";

import type { ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentTarget } from "../../../../content/ContentTarget.js";

describe("createBisCoreContentConfiguration", () => {
  const createIModelAccess = (hasBisCore = false): ECSchemaProvider & ECSqlQueryExecutor => ({
    getSchema: async (name: string) =>
      hasBisCore && name === "BisCore"
        ? {
            name,
            version: { read: 1, write: 0, minor: 0 },
            isHidden: false,
            getClass: () => undefined,
            getEnumeration: () => undefined,
            getKindOfQuantity: () => undefined,
            getPropertyCategory: () => undefined,
          }
        : undefined,
    classDerivesFrom: async (derived: string, base: string) => derived === base,
    getHiddenClassesTree: async () => [],
    async *createQueryReader() {},
  });

  it("uses expanded related elements by default", async () => {
    const imodelAccess = createIModelAccess(true);
    const config = await createBisCoreContentConfiguration({ imodelAccess });
    expect(config.imodelFieldsProviders.map((provider) => provider.id)).to.deep.equal([
      createBisCoreAspectsFieldsProvider().id,
      createBisCoreFieldsProvider(DEFAULT_BIS_CORE_LOCALIZED_STRINGS).id,
    ]);
    expect(config.descriptorTransformers.length).to.equal(3);
    expect(config.externalFieldsProviders).toEqual([]);
  });

  it("does not register compact external providers when compactRelatedElements is enabled but BisCore schema is absent", async () => {
    const imodelAccess = createIModelAccess(false);
    const config = await createBisCoreContentConfiguration({ imodelAccess, compactRelatedElements: true });
    expect(config.imodelFieldsProviders.map((provider) => provider.id)).to.deep.equal([
      createBisCoreAspectsFieldsProvider().id,
      createBisCoreFieldsProvider(DEFAULT_BIS_CORE_LOCALIZED_STRINGS).id,
    ]);
    expect(config.descriptorTransformers.length).to.equal(4);
    expect(config.externalFieldsProviders).toEqual([]);
  });

  it("registers compact external providers and navigation transformer when compactRelatedElements is enabled and BisCore schema is present", async () => {
    const imodelAccess = createIModelAccess(true);
    const config = await createBisCoreContentConfiguration({ imodelAccess, compactRelatedElements: true });
    expect(config.descriptorTransformers.length).to.equal(4);
    expect(config.externalFieldsProviders.map((provider) => provider.id)).toEqual([
      "biscore-links_v1",
      "biscore-element-references_v1",
    ]);
  });

  it("forwards localizedStrings overrides to the fields provider", async () => {
    const imodelAccess = createIModelAccess();
    const target: ContentTarget = { primaryClass: "BisCore.Element" };

    const config = await createBisCoreContentConfiguration({
      imodelAccess,
      localizedStrings: { modelSource: "Custom Source Label" },
    });
    const [, fieldsProvider] = config.imodelFieldsProviders;
    const contribution = await fieldsProvider.getContribution({ imodelAccess, target });

    expect(contribution!.categories!.model_source.label).to.equal("Custom Source Label");
    // Unrelated strings still fall back to their English defaults.
    expect(contribution!.categories!.source_information.label).to.equal("Source Information");
  });

  it("builds link values from related instance labels, URLs, and other links", async () => {
    const imodelAccess = createIModelAccess(true);
    const provider = createBisCoreLinksFieldsProvider(imodelAccess, { links: "Links", otherLinks: "Other Links" });
    const otherLink = { key: { className: "BisCore.EmbeddedFileLink" as const, id: "0x10" }, label: "Doc" };

    expect(
      await provider.getValues({
        items: [
          {
            primaryKey: { className: "BisCore.Element", id: "0x1" },
            inputValues: {
              otherLinks: [otherLink],
              labels: ["Specified label", "No URL", undefined, undefined],
              urls: ["https://example.com/spec", "", undefined, "https://example.com/no-label"],
            },
          },
          {
            primaryKey: { className: "BisCore.Model", id: "0x1" },
            inputValues: { otherLinks: [], labels: [], urls: [] },
          },
          {
            primaryKey: { className: "BisCore.Element", id: "0x2" },
            inputValues: { otherLinks: [], labels: [], urls: [] },
          },
        ],
      }),
    ).toEqual([
      {
        links: [
          { label: "Specified label", url: "https://example.com/spec" },
          { label: "", url: "https://example.com/no-label" },
        ],
        otherLinks: [otherLink],
      },
      { links: undefined, otherLinks: undefined },
      { links: [], otherLinks: [] },
    ]);
  });

  it("builds forward and backward element references", async () => {
    const imodelAccess = createIModelAccess(true);
    const provider = createBisCoreElementReferencesFieldsProvider(imodelAccess);
    const targetRef = {
      relationshipClassName: "BisCore.ElementGroupsMembers" as const,
      key: { className: "BisCore.Element" as const, id: "0x2" },
      label: "Target",
    };
    const sourceRef = {
      relationshipClassName: "BisCore.ElementGroupsMembers" as const,
      key: { className: "BisCore.Element" as const, id: "0x3" },
      label: "Source",
    };

    expect(
      await provider.getValues({
        items: [
          {
            primaryKey: { className: "BisCore.Element", id: "0x1" },
            inputValues: { refersTo: [targetRef], referredBy: [sourceRef] },
          },
          { primaryKey: { className: "BisCore.Model", id: "0x1" }, inputValues: { refersTo: [], referredBy: [] } },
        ],
      }),
    ).toEqual([
      {
        references: [
          {
            relationship: "BisCore.ElementGroupsMembers",
            direction: "Forward",
            element: { key: targetRef.key, label: "Target" },
          },
          {
            relationship: "BisCore.ElementGroupsMembers",
            direction: "Backward",
            element: { key: sourceRef.key, label: "Source" },
          },
        ],
      },
      { references: undefined },
    ]);
  });
});
