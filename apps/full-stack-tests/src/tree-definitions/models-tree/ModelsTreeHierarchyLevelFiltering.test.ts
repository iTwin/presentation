/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  insertExternalSourceAspect,
  insertPhysicalElement,
  insertPhysicalModelWithPartition,
  insertPhysicalPartition,
  insertPhysicalSubModel,
  insertSpatialCategory,
  insertSubCategory,
  insertSubject,
} from "presentation-test-utilities";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ElementOwnsMultiAspects,
  ExternalSourceAspect,
  PhysicalModel,
  SpatialCategory,
  Subject,
  withEditTxn,
} from "@itwin/core-backend";
import { assert } from "@itwin/core-bentley";
import { DefaultContentDisplayTypes, KeySet, PropertyValueFormat } from "@itwin/presentation-common";
import { Presentation } from "@itwin/presentation-frontend";
import { normalizeFullClassName } from "@itwin/presentation-shared";
import { CLASS_NAMES, createModelsTree } from "@itwin/presentation-tree-definitions/internal";
import { initialize, terminate } from "../../IntegrationTests.js";
import { collect, createIModelAccess } from "../Common.js";
import { NodeValidators, validateHierarchyLevel } from "../HierarchyValidation.js";
import { buildIModel, importHiddenClassesSchemas } from "../IModelUtils.js";
import {
  createCategoryHierarchyNode,
  createElementHierarchyNode,
  createModelHierarchyNode,
  createModelsTreeProvider,
  createSubjectHierarchyNode,
} from "./Utils.js";

import type { GenericInstanceFilter, GenericInstanceFilterRule } from "@itwin/core-common";
import type { IModelConnection } from "@itwin/core-frontend";
import type { Descriptor, NestedContentField, PropertiesField } from "@itwin/presentation-common";
import type { DefineHierarchyLevelProps, HierarchyProvider } from "@itwin/presentation-hierarchies";

describe("Models tree", () => {
  beforeAll(async () => {
    await initialize();
  });

  afterAll(async () => {
    await terminate();
  });

  describe("Hierarchy level filtering", () => {
    it("filters root level", async () => {
      await using imodelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const childSubject = insertSubject({
            txn,
            codeValue: "child subject 1",
            description: "",
            parentId: rootSubject.id,
          });
          const category = insertSpatialCategory({ txn, codeValue: "category" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model 1`,
            partitionParentId: childSubject.id,
          });
          insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category.id });
          return { rootSubject, childSubject, model, category };
        }),
      );
      const { imodelConnection, ...keys } = imodelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode: undefined })),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.childSubject] })],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode: undefined,
        expected: { selectClasses: [{ selectClassInfo: { name: Subject.classFullName } }], fields: subjectFields },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode: undefined,
            instanceFilter: createInstanceFilter(CLASS_NAMES.Subject, {
              sourceAlias: "this",
              propertyName: "Description",
              propertyTypeName: "string",
              operator: "is-equal",
              value: { rawValue: "", displayValue: "" },
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.childSubject] })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode: undefined,
            instanceFilter: createInstanceFilter(CLASS_NAMES.Subject, {
              sourceAlias: "this",
              propertyName: "Description",
              propertyTypeName: "string",
              operator: "is-not-equal",
              value: { rawValue: "", displayValue: "" },
            }),
          }),
        ),
        expect: [],
      });
    });

    it("filters Subject children level", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category = insertSpatialCategory({ txn, codeValue: "category" });

          // set up child subject node
          const childSubject = insertSubject({ txn, codeValue: "child subject 1", parentId: rootSubject.id });
          insertPhysicalElement({
            txn,
            userLabel: `root element 1`,
            modelId: insertPhysicalModelWithPartition({ txn, codeValue: `model 1`, partitionParentId: childSubject.id })
              .id,
            categoryId: category.id,
          });

          // set up child model node
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model 2`,
            partitionParentId: rootSubject.id,
          });
          insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category.id });

          // set up child category node
          insertPhysicalElement({
            txn,
            userLabel: `element`,
            modelId: insertPhysicalSubModel({
              txn,
              modeledElementId: insertPhysicalPartition({
                txn,
                codeValue: `model 3`,
                parentId: rootSubject.id,
                jsonProperties: { PhysicalPartition: { Model: { Content: true } } },
              }).id,
            }).id,
            categoryId: category.id,
          });

          return { rootSubject, childSubject, model, category };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createSubjectHierarchyNode({ ids: keys.rootSubject.id });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [
          NodeValidators.createForInstanceNode({ instanceKeys: [keys.category] }),
          NodeValidators.createForInstanceNode({ instanceKeys: [keys.childSubject] }),
          NodeValidators.createForInstanceNode({ instanceKeys: [keys.model] }),
        ],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [
            { selectClassInfo: { name: PhysicalModel.classFullName } },
            { selectClassInfo: { name: SpatialCategory.classFullName } },
            { selectClassInfo: { name: Subject.classFullName } },
          ],
          fields: mergeFieldLists([physicalModelFields, spatialCategoryFields, subjectFields]),
        },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.childSubject.className, {
              sourceAlias: "",
              propertyName: "Description",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.childSubject] })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.category.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.category] })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.model.className, {
              sourceAlias: "",
              propertyName: "IsPlanProjection",
              propertyTypeName: "boolean",
              operator: "is-false",
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.model] })],
      });
    });

    it("excludes hierarchy-hidden models of hidden classes when filtering Subject children level", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) => {
        const hiddenModelClassNames = await importHiddenClassesSchemas({
          imodel,
          baseClass: "BisCore.PhysicalModel",
          schemaNamePrefix: "Model",
        });
        return withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const categories = Object.entries(hiddenModelClassNames).map(([variant, classFullName]) => {
            const partition = insertPhysicalPartition({
              txn,
              codeValue: `content model (${variant})`,
              parentId: rootSubject.id,
              jsonProperties: { PhysicalPartition: { Model: { Content: true } } },
            });
            const model = insertPhysicalSubModel({ txn, classFullName, modeledElementId: partition.id });
            const category = insertSpatialCategory({ txn, codeValue: `category (${variant})` });
            insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category.id });
            return category;
          });
          return { rootSubject, categories };
        });
      });
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode: createSubjectHierarchyNode({ ids: keys.rootSubject.id }),
            instanceFilter: createInstanceFilter(CLASS_NAMES.SpatialCategory, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [],
      });
    });

    it("filters Model children level", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category1 = insertSpatialCategory({ txn, codeValue: "category1" });
          const category2 = insertSpatialCategory({ txn, codeValue: "category2" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model`,
            partitionParentId: rootSubject.id,
          });
          insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category1.id });
          insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category2.id });
          return { rootSubject, model, category1, category2 };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createModelHierarchyNode({
        modelId: keys.model.id,
        hasChildren: true,
        className: keys.model.className,
        parentKeys: [keys.rootSubject],
      });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [
          NodeValidators.createForInstanceNode({ instanceKeys: [keys.category1] }),
          NodeValidators.createForInstanceNode({ instanceKeys: [keys.category2] }),
        ],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [{ selectClassInfo: { name: SpatialCategory.classFullName } }],
          fields: spatialCategoryFields,
        },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.category2.className, {
              sourceAlias: "",
              propertyName: "CodeValue",
              propertyTypeName: "string",
              operator: "is-equal",
              value: { rawValue: "category2", displayValue: "" },
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.category2] })],
      });
    });

    it("returns each category in the requested model once from both cold-cache query alternatives", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const model = insertPhysicalModelWithPartition({ txn, codeValue: "model" });
          const otherModel = insertPhysicalModelWithPartition({ txn, codeValue: "other model" });
          const category1 = insertSpatialCategory({ txn, codeValue: "category 1" });
          const category2 = insertSpatialCategory({ txn, codeValue: "category 2" });
          const otherCategory = insertSpatialCategory({ txn, codeValue: "other model category" });
          insertPhysicalElement({ txn, userLabel: "element 1", modelId: model.id, categoryId: category1.id });
          insertPhysicalElement({ txn, userLabel: "element 2", modelId: model.id, categoryId: category1.id });
          insertPhysicalElement({ txn, userLabel: "element 3", modelId: model.id, categoryId: category2.id });
          insertPhysicalElement({
            txn,
            userLabel: "other element",
            modelId: otherModel.id,
            categoryId: otherCategory.id,
          });
          return { model, expectedCategoryIds: [category1.id, category2.id].sort() };
        }),
      );
      const { imodelConnection, model: requestedModel, expectedCategoryIds } = buildIModelResult;
      const imodelAccess = createIModelAccess(imodelConnection);
      const { hierarchyDefinition } = createModelsTree({ imodelAccess });
      const definitions = await hierarchyDefinition.defineHierarchyLevel({
        parentNode: createModelHierarchyNode({ modelId: requestedModel.id, className: requestedModel.className }),
        createSelectClause: async () => "this.ECInstanceId AS categoryId",
        // No filter joins: an outer DISTINCT would mask duplicates from the element scan.
        createFilterClauses: async ({ contentClass }) => ({ from: contentClass.fullName, joins: "", where: "" }),
      });
      const categoryQuery = definitions
        .filter((definition) => "query" in definition)
        .find(({ fullClassName }) => fullClassName === CLASS_NAMES.SpatialCategory)?.query;
      assert(categoryQuery !== undefined && "race" in categoryQuery, "Expected cold-cache category query alternatives");
      expect(categoryQuery.race).toHaveLength(2);

      for (const [index, alternative] of categoryQuery.race.entries()) {
        const categoryIds: string[] = [];
        for await (const row of imodelAccess.createQueryReader(alternative, { rowFormat: "ECSqlPropertyNames" })) {
          categoryIds.push(row.categoryId);
        }
        expect(categoryIds.sort(), `Category query alternative ${index + 1}`).toEqual(expectedCategoryIds);
      }
    });

    describe.each(["cold", "warm"] as const)("filters Model children level (%s cache)", (cacheState) => {
      it("by related instances with to-many relationship", async () => {
        await using buildIModelResult = await buildIModel(async (imodel) =>
          withEditTxn(imodel, (txn) => {
            const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
            const category = insertSpatialCategory({ txn, codeValue: "category" });
            insertSubCategory({ txn, codeValue: "sub-category 1", parentCategoryId: category.id });
            insertSubCategory({ txn, codeValue: "sub-category 2", parentCategoryId: category.id });
            const model = insertPhysicalModelWithPartition({
              txn,
              codeValue: `model`,
              partitionParentId: rootSubject.id,
            });
            insertPhysicalElement({ txn, userLabel: `element`, modelId: model.id, categoryId: category.id });
            return { rootSubject, model, category };
          }),
        );
        const { imodelConnection, ...keys } = buildIModelResult;
        using provider = await createModelsTreeProvider({
          imodelConnection,
          cacheState,
          hierarchyConfig: { categories: { labelMerging: "disable" } },
        });
        const parentNode = createModelHierarchyNode({
          modelId: keys.model.id,
          hasChildren: true,
          className: keys.model.className,
          parentKeys: [keys.rootSubject],
        });

        validateHierarchyLevel({
          nodes: await collect(
            provider.getNodes({
              parentNode,
              instanceFilter: {
                propertyClassNames: [keys.category.className],
                relatedInstances: [
                  {
                    path: [
                      {
                        sourceClassName: CLASS_NAMES.SpatialCategory,
                        relationshipClassName: "BisCore.CategoryOwnsSubCategories",
                        targetClassName: "BisCore.SubCategory",
                        isForwardRelationship: true,
                      },
                    ],
                    alias: "sub-category",
                  },
                ],
                rules: {
                  sourceAlias: "sub-category",
                  propertyName: "CodeValue",
                  propertyTypeName: "string",
                  operator: "is-not-null",
                },
              },
            }),
          ),
          expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.category] })],
        });
      });
    });

    it("filters Category children level", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category = insertSpatialCategory({ txn, codeValue: "category" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model`,
            partitionParentId: rootSubject.id,
          });
          const element = insertPhysicalElement({
            txn,
            userLabel: `element`,
            modelId: model.id,
            categoryId: category.id,
          });
          return { rootSubject, model, category, element };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createCategoryHierarchyNode({
        modelId: keys.model.id,
        categoryId: keys.category.id,
        hasChildren: true,
        parentKeys: [keys.rootSubject, keys.model],
      });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [NodeValidators.createForClassGroupingNode({ className: keys.element.className })],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [{ selectClassInfo: { name: keys.element.className.replace(".", ":") } }],
          fields: physicalElementFields,
        },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.element.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-equal",
              value: { rawValue: "element", displayValue: "" },
            }),
          }),
        ),
        expect: [NodeValidators.createForClassGroupingNode({ className: keys.element.className })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.element.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [],
      });
    });

    it("filters Element children level with child elements", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category = insertSpatialCategory({ txn, codeValue: "category" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model`,
            partitionParentId: rootSubject.id,
          });
          const parentElement = insertPhysicalElement({
            txn,
            userLabel: `parent element`,
            modelId: model.id,
            categoryId: category.id,
          });
          const childElement = insertPhysicalElement({
            txn,
            userLabel: `child element`,
            modelId: model.id,
            categoryId: category.id,
            parentId: parentElement.id,
          });
          return { rootSubject, model, category, parentElement, childElement };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createElementHierarchyNode({
        modelId: keys.model.id,
        categoryId: keys.category.id,
        elementId: keys.parentElement.id,
        hasChildren: true,
        parentKeys: [keys.rootSubject, keys.model, keys.category],
      });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [NodeValidators.createForClassGroupingNode({ className: keys.childElement.className })],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [{ selectClassInfo: { name: keys.childElement.className.replace(".", ":") } }],
          fields: physicalElementFields,
        },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.childElement.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-equal",
              value: { rawValue: "child element", displayValue: "" },
            }),
          }),
        ),
        expect: [NodeValidators.createForClassGroupingNode({ className: keys.childElement.className })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.childElement.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [],
      });
    });

    it("filters Element children level with modeling elements", async () => {
      await using buildIModelResult = await buildIModel(async (imodel, testSchema) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category = insertSpatialCategory({ txn, codeValue: "category" });
          const modelingElementCategory = insertSpatialCategory({ txn, codeValue: "category2" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model`,
            partitionParentId: rootSubject.id,
          });
          const modeledElement = insertPhysicalElement({
            txn,
            classFullName: testSchema.items.SubModelablePhysicalObject.fullName,
            userLabel: `parent element`,
            modelId: model.id,
            categoryId: category.id,
          });
          const subModel = insertPhysicalSubModel({ txn, modeledElementId: modeledElement.id });
          const modelingElement = insertPhysicalElement({
            txn,
            userLabel: `modeling element`,
            modelId: subModel.id,
            categoryId: modelingElementCategory.id,
          });
          return { rootSubject, model, category, modelingElementCategory, modeledElement, modelingElement };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createElementHierarchyNode({
        modelId: keys.model.id,
        categoryId: keys.category.id,
        elementId: keys.modeledElement.id,
        hasChildren: true,
        parentKeys: [keys.rootSubject, keys.model, keys.category],
        className: keys.modeledElement.className,
      });

      // validate hierarchy level without filter
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.modelingElementCategory] })],
      });

      // validate descriptor, that is required for creating the filter
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [{ selectClassInfo: { name: SpatialCategory.classFullName } }],
          fields: spatialCategoryFields,
        },
      });

      // validate filtered hierarchy level
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.modelingElementCategory.className, {
              sourceAlias: "",
              propertyName: "CodeValue",
              propertyTypeName: "string",
              operator: "is-equal",
              value: { rawValue: "category2", displayValue: "" },
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.modelingElementCategory] })],
      });
      validateHierarchyLevel({
        nodes: await collect(
          provider.getNodes({
            parentNode,
            instanceFilter: createInstanceFilter(keys.modelingElementCategory.className, {
              sourceAlias: "",
              propertyName: "UserLabel",
              propertyTypeName: "string",
              operator: "is-null",
            }),
          }),
        ),
        expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.modelingElementCategory] })],
      });
    });

    it("creates descriptor with related properties", async () => {
      await using buildIModelResult = await buildIModel(async (imodel) =>
        withEditTxn(imodel, (txn) => {
          const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
          const category = insertSpatialCategory({ txn, codeValue: "category" });
          const model = insertPhysicalModelWithPartition({
            txn,
            codeValue: `model`,
            partitionParentId: rootSubject.id,
          });
          const element = insertPhysicalElement({
            txn,
            userLabel: `element`,
            modelId: model.id,
            categoryId: category.id,
          });
          const aspect = insertExternalSourceAspect({ txn, elementId: element.id, identifier: "test aspect" });
          return { rootSubject, model, category, element, aspect };
        }),
      );
      const { imodelConnection, ...keys } = buildIModelResult;
      using provider = await createModelsTreeProvider({ imodelConnection, cacheState: "cold" });
      const parentNode = createCategoryHierarchyNode({
        modelId: keys.model.id,
        hasChildren: true,
        parentKeys: [keys.rootSubject, keys.model],
        categoryId: keys.category.id,
      });
      validateHierarchyLevel({
        nodes: await collect(provider.getNodes({ parentNode })),
        expect: [NodeValidators.createForClassGroupingNode({ className: keys.element.className })],
      });
      await validateHierarchyLevelDescriptor({
        imodelConnection,
        provider,
        parentNode,
        expected: {
          selectClasses: [
            {
              selectClassInfo: { name: keys.element.className.replace(".", ":") },
              relatedPropertyPaths: [
                [{ relationshipInfo: { name: ElementOwnsMultiAspects.classFullName }, isForwardRelationship: true }],
              ],
            },
          ],
          fields: [
            ...physicalElementFields,
            {
              contentClassInfo: { name: ExternalSourceAspect.classFullName },
              pathToPrimaryClass: [
                {
                  sourceClassInfo: { name: ExternalSourceAspect.classFullName },
                  relationshipInfo: { name: ElementOwnsMultiAspects.classFullName },
                  isForwardRelationship: false,
                  targetClassInfo: { name: keys.element.className.replace(".", ":") },
                },
              ],
              nestedFields: [
                {
                  label: "Source Element ID",
                  type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" },
                },
              ],
            } as NestedContentField,
          ],
        },
      });
    });

    describe("Hierarchy configuration", () => {
      it("includes models without elements when `models.withoutElements` is set to 'include'", async () => {
        await using buildIModelResult = await buildIModel(async (imodel) =>
          withEditTxn(imodel, (txn) => {
            const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };

            // set up child model node
            const model = insertPhysicalModelWithPartition({
              txn,
              codeValue: `model 2`,
              partitionParentId: rootSubject.id,
            });

            return { rootSubject, model };
          }),
        );
        const { imodelConnection, ...keys } = buildIModelResult;
        using provider = await createModelsTreeProvider({
          cacheState: "cold",
          imodelConnection,
          hierarchyConfig: { models: { withoutElements: "include" } },
        });
        const parentNode = createSubjectHierarchyNode({ ids: keys.rootSubject.id });

        // validate hierarchy level without filter
        validateHierarchyLevel({
          nodes: await collect(provider.getNodes({ parentNode })),
          expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.model] })],
        });

        // validate descriptor, that is required for creating the filter
        await validateHierarchyLevelDescriptor({
          imodelConnection,
          provider,
          parentNode,
          expected: {
            selectClasses: [{ selectClassInfo: { name: PhysicalModel.classFullName } }],
            fields: physicalModelFields,
          },
        });

        // validate filtered hierarchy level
        validateHierarchyLevel({
          nodes: await collect(
            provider.getNodes({
              parentNode,
              instanceFilter: createInstanceFilter(keys.model.className, {
                sourceAlias: "",
                propertyName: "IsPrivate",
                propertyTypeName: "boolean",
                operator: "is-false",
              }),
            }),
          ),
          expect: [NodeValidators.createForInstanceNode({ instanceKeys: [keys.model] })],
        });
      });

      it("filters elements when `elements.baseClass` is provided", async () => {
        await using buildIModelResult = await buildIModel(async (imodel, testSchema) =>
          withEditTxn(imodel, (txn) => {
            const rootSubject = { className: normalizeFullClassName(Subject.classFullName), id: "0x1" };
            const category = insertSpatialCategory({ txn, codeValue: "category" });
            const model = insertPhysicalModelWithPartition({
              txn,
              codeValue: `model`,
              partitionParentId: rootSubject.id,
            });
            const element1 = insertPhysicalElement({
              txn,
              userLabel: `element`,
              classFullName: testSchema.items.SubModelablePhysicalObject.fullName,
              modelId: model.id,
              categoryId: category.id,
            });
            const element2 = insertPhysicalElement({
              txn,
              userLabel: `element`,
              modelId: model.id,
              categoryId: category.id,
            });
            return { rootSubject, model, category, element1, element2 };
          }),
        );
        const { imodelConnection, ...keys } = buildIModelResult;
        using provider = await createModelsTreeProvider({
          cacheState: "cold",
          imodelConnection,
          hierarchyConfig: { elements: { baseClass: keys.element1.className } },
        });
        const parentNode = createCategoryHierarchyNode({
          modelId: keys.model.id,
          categoryId: keys.category.id,
          hasChildren: true,
          parentKeys: [keys.rootSubject, keys.model],
        });

        // validate hierarchy level without filter
        validateHierarchyLevel({
          nodes: await collect(provider.getNodes({ parentNode })),
          expect: [NodeValidators.createForClassGroupingNode({ className: keys.element1.className })],
        });

        // validate descriptor, that is required for creating the filter
        await validateHierarchyLevelDescriptor({
          imodelConnection,
          provider,
          parentNode,
          expected: {
            selectClasses: [{ selectClassInfo: { name: keys.element1.className.replace(".", ":") } }],
            fields: physicalElementFields,
          },
        });

        // validate filtered hierarchy level
        validateHierarchyLevel({
          nodes: await collect(
            provider.getNodes({
              parentNode,
              instanceFilter: createInstanceFilter(keys.element1.className, {
                sourceAlias: "",
                propertyName: "UserLabel",
                propertyTypeName: "string",
                operator: "is-equal",
                value: { rawValue: "element", displayValue: "" },
              }),
            }),
          ),
          expect: [NodeValidators.createForClassGroupingNode({ className: keys.element1.className })],
        });
        validateHierarchyLevel({
          nodes: await collect(
            provider.getNodes({
              parentNode,
              instanceFilter: createInstanceFilter(keys.element1.className, {
                sourceAlias: "",
                propertyName: "UserLabel",
                propertyTypeName: "string",
                operator: "is-null",
              }),
            }),
          ),
          expect: [],
        });
      });
    });
  });
});

function createInstanceFilter(className: string, rule: GenericInstanceFilterRule): GenericInstanceFilter {
  return { propertyClassNames: [className], relatedInstances: [], rules: { operator: "and", rules: [rule] } };
}

type RecursivelyPartial<T> = {
  [P in keyof T]?: RecursivelyPartial<T[P]>;
};
async function validateHierarchyLevelDescriptor(props: {
  imodelConnection: IModelConnection;
  provider: HierarchyProvider;
  parentNode: DefineHierarchyLevelProps["parentNode"] | undefined;
  expected: RecursivelyPartial<Descriptor>;
}) {
  const { imodelConnection, provider, parentNode, expected } = props;
  const inputKeys = await collect(provider.getNodeInstanceKeys({ parentNode }));
  const result = await Presentation.presentation.getContentDescriptor({
    imodel: imodelConnection,
    rulesetOrId: {
      id: "test",
      rules: [{ ruleType: "Content", specifications: [{ specType: "SelectedNodeInstances" }] }],
    },
    displayType: DefaultContentDisplayTypes.PropertyPane,
    keys: new KeySet(inputKeys),
  });
  expect(result).toMatchObject(expected);
}

function mergeFieldLists<TField extends Pick<PropertiesField, "label">>(fieldLists: TField[][]): TField[] {
  const map = new Map<string, TField>();
  fieldLists.forEach((list) => list.forEach((field) => map.set(field.label, field)));
  return [...map.values()];
}

const subjectFields = [
  { label: "Model", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
  { label: "Code", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
  { label: "User Label", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
  { label: "Description", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
];

const physicalModelFields = [
  { label: "Modeled Element", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
  { label: "Is Plan Projection", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "boolean" } },
];

const spatialCategoryFields = [
  { label: "Model", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
  { label: "Code", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
  { label: "User Label", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
];

const physicalElementFields = [
  { label: "Model", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
  { label: "Code", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
  { label: "User Label", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "string" } },
  { label: "Category", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
  { label: "Physical Material", type: { valueFormat: PropertyValueFormat.Primitive, typeName: "navigation" } },
];
