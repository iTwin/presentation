/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  insertPhysicalElement,
  insertPhysicalModelWithPartition,
  insertPhysicalType,
  insertSpatialCategory,
} from "presentation-test-utilities";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withEditTxn } from "@itwin/core-backend";
import { BisCodeSpec, Code, IModel } from "@itwin/core-common";
import { RulesetEmbedder } from "@itwin/presentation-backend";
import {
  createIModelInstanceLabelSelectClauseFactory,
  parseFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import { createIModelAccess } from "../hierarchies/Utils.js";
import { buildTestIModel } from "../IModelUtils.js";
import { initialize, terminate } from "../IntegrationTests.js";
import { importSchema } from "../SchemaUtils.js";

import type { IModelConnection } from "@itwin/core-frontend";
import type { Ruleset } from "@itwin/presentation-common";
import type { InstanceKey } from "@itwin/presentation-shared";

describe("iModel instance labels", () => {
  beforeAll(async () => {
    await initialize();
  });

  afterAll(async () => {
    await terminate();
  });

  it("falls back to default factory when `PresentationRules` schema is absent", async () => {
    const { imodelConnection } = await buildTestIModel();
    const imodelAccess = createIModelAccess(imodelConnection);
    const factory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
    // Must not throw; falls back to BIS default label factory when PresentationRules schema is missing
    await expect(factory.createSelectClause({ classAlias: "x" })).resolves.toBeTruthy();
  });

  it("applies `InstanceLabelOverride` `Property` spec from embedded ruleset", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel) => {
      const target = withEditTxn(imodel, (txn) => {
        const { id: modelId } = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        return insertPhysicalElement({ txn, modelId, categoryId, userLabel: "ExpectedLabel" });
      });
      const ruleset: Ruleset = {
        id: "label-override-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: parseFullClassName(target.className),
            values: [{ specType: "Property", propertyName: "UserLabel" }],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return { target };
    });
    expect(await selectInstanceLabel({ imodel: imodelConnection, instanceKey: keys.target })).toBe("ExpectedLabel");
  });

  it("higher-priority override wins over lower-priority override", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel) => {
      const target = withEditTxn(imodel, (txn) => {
        const model = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const category = insertSpatialCategory({ txn, codeValue: "category" });
        return insertPhysicalElement({
          txn,
          modelId: model.id,
          categoryId: category.id,
          userLabel: "HighWins",
          codeValue: "LowLoses",
        });
      });
      // Low-priority rule listed first in source; high-priority should still win
      const ruleset: Ruleset = {
        id: "priority-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalObject" },
            priority: 500,
            values: [{ specType: "Property", propertyName: "CodeValue" }],
          },
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalObject" },
            priority: 1000,
            values: [{ specType: "Property", propertyName: "UserLabel" }],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return { target };
    });
    expect(await selectInstanceLabel({ imodel: imodelConnection, instanceKey: keys.target })).toBe("HighWins");
  });

  it("applies `Property` spec with `propertySource` - label from parent's property", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel) => {
      const child = withEditTxn(imodel, (txn) => {
        const { id: modelId } = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        const parent = insertPhysicalElement({ txn, modelId, categoryId, userLabel: "ParentLabel" });
        return insertPhysicalElement({ txn, modelId, categoryId, parentId: parent.id });
      });
      const ruleset: Ruleset = {
        id: "property-source-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalObject" },
            values: [
              {
                specType: "Property",
                propertyName: "UserLabel",
                propertySource: {
                  relationship: { schemaName: "BisCore", className: "PhysicalElementAssemblesElements" },
                  direction: "Backward",
                },
              },
            ],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return { child };
    });
    expect(await selectInstanceLabel({ imodel: imodelConnection, instanceKey: keys.child })).toBe("ParentLabel");
  });

  it("applies `RelatedInstanceLabel` spec - label from related PhysicalType", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel) => {
      const element = withEditTxn(imodel, (txn) => {
        const { id: modelId } = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        const physicalType = insertPhysicalType({ txn, userLabel: "MyTypeName" });
        return insertPhysicalElement({ txn, modelId, categoryId, typeDefinitionId: physicalType.id });
      });
      const ruleset: Ruleset = {
        id: "related-instance-label-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalObject" },
            values: [
              {
                specType: "RelatedInstanceLabel",
                pathToRelatedInstance: {
                  relationship: { schemaName: "BisCore", className: "PhysicalElementIsOfType" },
                  direction: "Forward",
                },
              },
            ],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return { element };
    });
    expect(await selectInstanceLabel({ imodel: imodelConnection, instanceKey: keys.element })).toBe("MyTypeName");
  });

  it("applies `RelatedInstanceLabel` spec with recursive override for the related class", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel) => {
      const element = withEditTxn(imodel, (txn) => {
        const { id: modelId } = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        const physicalType = insertPhysicalType({
          txn,
          userLabel: "IgnoredUserLabel",
          code: new Code({
            spec: txn.iModel.codeSpecs.getByName(BisCodeSpec.nullCodeSpec).id,
            scope: IModel.dictionaryId,
            value: "TypeCodeValue",
          }),
        });
        return insertPhysicalElement({ txn, modelId, categoryId, typeDefinitionId: physicalType.id });
      });
      const ruleset: Ruleset = {
        id: "related-instance-label-override-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalObject" },
            values: [
              {
                specType: "RelatedInstanceLabel",
                pathToRelatedInstance: {
                  relationship: { schemaName: "BisCore", className: "PhysicalElementIsOfType" },
                  direction: "Forward",
                },
              },
            ],
          },
          {
            ruleType: "InstanceLabelOverride",
            class: { schemaName: "Generic", className: "PhysicalType" },
            values: [{ specType: "Property", propertyName: "CodeValue" }],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return { element };
    });
    expect(await selectInstanceLabel({ imodel: imodelConnection, instanceKey: keys.element })).toBe("TypeCodeValue");
  });

  it("selects labels of models, elements and mixin instances when class name is not specified", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel, testName) => {
      return await withEditTxn(imodel, async (txn) => {
        const schema = await importSchema(
          testName,
          imodel,
          `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <ECSchemaReference name="CoreCustomAttributes" version="01.00.03" alias="CoreCA" />
            <ECEntityClass typeName="IMixin" modifier="Abstract">
              <ECCustomAttributes>
                <IsMixin xmlns="CoreCustomAttributes.01.00.03">
                  <AppliesToEntityClass>bis:PhysicalElement</AppliesToEntityClass>
                </IsMixin>
              </ECCustomAttributes>
            </ECEntityClass>
            <ECEntityClass typeName="X">
              <BaseClass>bis:PhysicalElement</BaseClass>
              <BaseClass>IMixin</BaseClass>
            </ECEntityClass>
          `,
        );

        const model = insertPhysicalModelWithPartition({ txn, codeValue: "ModelLabel" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        const element = insertPhysicalElement({ txn, modelId: model.id, categoryId, codeValue: "ElementLabel" });
        const mixinElement = insertPhysicalElement({
          txn,
          classFullName: schema.items.X.fullName,
          modelId: model.id,
          categoryId,
          codeValue: "MixinElementLabel",
        });
        return { model, element, mixinElement, mixinClassName: schema.items.IMixin.fullName };
      });
    });
    const factory = createIModelInstanceLabelSelectClauseFactory({
      imodelAccess: createIModelAccess(imodelConnection),
    });
    const selectClause = await factory.createSelectClause({ classAlias: "x" });
    const selectLabels = async (className: string, id: string) => {
      const { schemaName, className: name } = parseFullClassName(className);
      const labels = [];
      for await (const row of imodelConnection.createQueryReader(
        `SELECT ${selectClause} FROM [${schemaName}].[${name}] AS x WHERE x.ECInstanceId = ${id}`,
      )) {
        labels.push(parseInstanceLabel(row[0]));
      }
      return labels;
    };
    expect(await selectLabels("BisCore.Model", keys.model.id)).toEqual(["ModelLabel"]);
    expect(await selectLabels("BisCore.Element", keys.element.id)).toEqual(["ElementLabel"]);
    expect(await selectLabels(keys.mixinClassName, keys.mixinElement.id)).toEqual(["MixinElementLabel"]);
  });

  it("applies label rule referencing derived class property when selecting by base class", async () => {
    const { imodelConnection, ...keys } = await buildTestIModel(async (imodel, testName) => {
      const elements = await withEditTxn(imodel, async (txn) => {
        const schema = await importSchema(
          testName,
          imodel,
          `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <ECEntityClass typeName="Derived">
              <BaseClass>bis:PhysicalElement</BaseClass>
              <ECProperty propertyName="DerivedOnlyProperty" typeName="string" />
            </ECEntityClass>
          `,
        );
        const { id: modelId } = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
        const { id: categoryId } = insertSpatialCategory({ txn, codeValue: "category" });
        const base = insertPhysicalElement({ txn, modelId, categoryId, codeValue: "BaseLabel" });
        const derived = insertPhysicalElement({
          txn,
          classFullName: schema.items.Derived.fullName,
          modelId,
          categoryId,
          ["DerivedOnlyProperty"]: "DerivedLabel",
        });
        return { base, derived };
      });
      const ruleset: Ruleset = {
        id: "derived-class-property-test",
        rules: [
          {
            ruleType: "InstanceLabelOverride",
            class: parseFullClassName(elements.derived.className),
            values: [{ specType: "Property", propertyName: "DerivedOnlyProperty" }],
          },
        ],
      };
      await new RulesetEmbedder({ imodel }).insertRuleset(ruleset);
      return elements;
    });
    const factory = createIModelInstanceLabelSelectClauseFactory({
      imodelAccess: createIModelAccess(imodelConnection),
    });
    const selectClause = await factory.createSelectClause({ classAlias: "x", className: "BisCore.PhysicalElement" });
    const labels = new Map<string, ReturnType<typeof parseInstanceLabel>>();
    for await (const row of imodelConnection.createQueryReader(
      `SELECT x.ECInstanceId, ${selectClause} FROM [BisCore].[PhysicalElement] AS x`,
    )) {
      labels.set(row[0], parseInstanceLabel(row[1]));
    }
    expect(labels).toEqual(
      new Map([
        [keys.base.id, "BaseLabel"],
        [keys.derived.id, "DerivedLabel"],
      ]),
    );
  });

  async function selectInstanceLabel({
    imodel,
    instanceKey,
  }: {
    imodel: IModelConnection;
    instanceKey: InstanceKey;
  }): Promise<ReturnType<typeof parseInstanceLabel>> {
    const factory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess: createIModelAccess(imodel) });
    const selectClause = await factory.createSelectClause({ classAlias: "x", className: instanceKey.className });
    for await (const row of imodel.createQueryReader(
      `SELECT ${selectClause} FROM [Generic].[PhysicalObject] AS x WHERE x.ECInstanceId = ${instanceKey.id}`,
    )) {
      return parseInstanceLabel(row[0]);
    }
    throw new Error("Instance not found");
  }
});
