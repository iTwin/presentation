/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  collect,
  insertDrawingCategory,
  insertDrawingGraphic,
  insertDrawingModelWithPartition,
  insertGroupInformationElement,
  insertGroupInformationModelWithPartition,
  insertPhysicalElement,
  insertPhysicalMaterial,
  insertPhysicalPartition,
  insertPhysicalSubModel,
  insertPhysicalType,
  insertRepositoryLink,
  insertSpatialCategory,
} from "presentation-test-utilities";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withEditTxn } from "@itwin/core-backend";
import { Code, IModel } from "@itwin/core-common";
import {
  createContentProvider,
  createIModelContentConfiguration,
  resolveContentSources,
} from "@itwin/presentation-content";
import { buildTestIModel } from "../IModelUtils.js";
import { initialize, terminate } from "../IntegrationTests.js";
import { importSchema } from "../SchemaUtils.js";
import { PropertyFieldValidator, validateVisibleFieldsAtPath } from "./DescriptorValidation.js";
import {
  buildDescriptor,
  createContentIModelAccess,
  getPropertyFieldsByName,
  getPropertyFieldsByPath,
} from "./Utils.js";

import type { ElementAspectProps, ExternalSourceProps } from "@itwin/core-common";
import type { NonEmptyRelationshipPath } from "@itwin/presentation-content";

/**
 * `BisCore.RepositoryLink`'s *visible* property-field surface.
 */
function repositoryLinkFieldValidators(props: {
  category: string[];
  modelHidden?: boolean;
  userLabel?: string;
  url?: string;
}) {
  const { category, modelHidden = false, userLabel = "User Label", url = "URL" } = props;
  return [
    ...(modelHidden
      ? []
      : [
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "Model",
            label: "Model",
            category,
          }),
        ]),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "CodeValue",
      label: "Code",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "UserLabel",
      label: userLabel,
      category,
    }),
    PropertyFieldValidator.create({ propertyClassName: "BisCore.UrlLink", propertyName: "Url", label: url, category }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.UrlLink",
      propertyName: "Description",
      label: "Description",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.RepositoryLink",
      propertyName: "Format",
      label: "Format",
      category,
    }),
  ];
}

/**
 * Some relationship roles (the model-source and secondary-source contributions) don't surface
 * `BisCore.RepositoryLink`'s full visible field set (see `repositoryLinkFieldValidators`) — only
 * `UserLabel` and `Url`, relabeled "Name"/"Path".
 */
function repositoryLinkNameAndPathValidators({ category }: { category: string[] }) {
  return [
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "UserLabel",
      label: "Name",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.UrlLink",
      propertyName: "Url",
      label: "Path",
      category,
    }),
  ];
}

/**
 * `Generic.PhysicalType`'s *visible* property-field surface, categorized under "Physical Type".
 */
function physicalTypeFieldValidators() {
  const category = ["Physical Type"];
  return [
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "Model",
      label: "Model",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "CodeValue",
      label: "Code",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.Element",
      propertyName: "UserLabel",
      label: "User Label",
      category,
    }),
    PropertyFieldValidator.create({
      propertyClassName: "BisCore.PhysicalType",
      propertyName: "PhysicalMaterial",
      label: "Physical Material",
      category,
    }),
  ];
}

describe("Content", () => {
  describe("BisCore content configuration", () => {
    beforeAll(async () => {
      await initialize();
    });

    afterAll(async () => {
      await terminate();
    });

    it("loads direct element links as an array alongside owned aspects and the model-source link", async () => {
      const { imodelConnection, elementKey, unlinkedKey, uniqueAspectClassName, multiAspectClassName } =
        await buildTestIModel("OwnedAspectsAndLinks", async (imodel, testName) => {
          const schema = await importSchema(
            testName,
            imodel,
            `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <ECEntityClass typeName="MyUniqueAspect">
              <BaseClass>bis:ElementUniqueAspect</BaseClass>
              <ECProperty propertyName="DesignedBy" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="MyMultiAspect">
              <BaseClass>bis:ElementMultiAspect</BaseClass>
              <ECProperty propertyName="Note" typeName="string" />
            </ECEntityClass>
          `,
          );

          return withEditTxn(imodel, (txn) => {
            const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
            const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
            const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
            const createdElementKey = insertPhysicalElement({
              txn,
              userLabel: "Element",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
            });
            const createdUnlinkedKey = insertPhysicalElement({ txn, modelId: modelKey.id, categoryId: categoryKey.id });

            txn.insertAspect({
              classFullName: schema.items.MyUniqueAspect.fullName,
              element: { id: createdElementKey.id },
              designedBy: "Jane Doe",
            } as ElementAspectProps);
            txn.insertAspect({
              classFullName: schema.items.MyMultiAspect.fullName,
              element: { id: createdElementKey.id },
              note: "First note",
            } as ElementAspectProps);

            for (const { url, label } of [
              { url: "https://example.com/element-link", label: "Element Link" },
              { url: "https://example.com/spec", label: "Specification" },
              { url: undefined, label: "Link without a URL" },
            ]) {
              const linkKey = insertRepositoryLink({ txn, repositoryUrl: url, repositoryLabel: label });
              txn.insertRelationship({
                classFullName: "BisCore.ElementHasLinks",
                sourceId: createdElementKey.id,
                targetId: linkKey.id,
              });
            }

            // Model-source repository link: the model's modeled element (the partition) has a link.
            const modelSourceLinkKey = insertRepositoryLink({
              txn,
              repositoryUrl: "https://example.com/repo",
              repositoryLabel: "Repository",
            });
            txn.insertRelationship({
              classFullName: "BisCore.ElementHasLinks",
              sourceId: partitionKey.id,
              targetId: modelSourceLinkKey.id,
            });

            return {
              elementKey: createdElementKey,
              unlinkedKey: createdUnlinkedKey,
              uniqueAspectClassName: schema.items.MyUniqueAspect.fullName,
              multiAspectClassName: schema.items.MyMultiAspect.fullName,
            };
          });
        });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const defaultDescriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: elementKey.className }],
        config: await createIModelContentConfiguration({ imodelAccess }),
      });

      const linkPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: "BisCore.RepositoryLink",
          relationshipName: "BisCore.ElementHasLinks",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor: defaultDescriptor,
        path: linkPath,
        expect: repositoryLinkFieldValidators({ category: ["Repository Link"] }),
      });
      expect(defaultDescriptor.fields["biscore-links_v1:links"]).toBeUndefined();

      const config = await createIModelContentConfiguration({ imodelAccess, compactRelatedElements: true });
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: elementKey.className }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();

      const uniqueAspectPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: uniqueAspectClassName,
          relationshipName: "BisCore.ElementOwnsUniqueAspect",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: uniqueAspectPath,
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: uniqueAspectClassName,
            propertyName: "DesignedBy",
            label: "DesignedBy",
            category: ["MyUniqueAspect"],
          }),
        ],
      });

      const multiAspectPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: multiAspectClassName,
          relationshipName: "BisCore.ElementOwnsMultiAspects",
          instanceFilter: { expression: "this.ECClassId IS NOT (BisCore.ExternalSourceAspect)" },
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: multiAspectPath,
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: multiAspectClassName,
            propertyName: "Note",
            label: "Note",
            category: ["MyMultiAspect"],
          }),
        ],
      });

      validateVisibleFieldsAtPath({ descriptor, path: linkPath, expect: [] });
      const linksField = descriptor.fields["biscore-links_v1:links"];
      expect(linksField).toMatchObject({ label: "Links", type: { kind: "array" } });
      const items = await collect(provider.getItems());
      expect(items.find((item) => item.primaryKey.id === elementKey.id)?.getValue(linksField)).toEqual([
        { label: "Element Link", url: "https://example.com/element-link" },
        { label: "Specification", url: "https://example.com/spec" },
      ]);
      expect(items.find((item) => item.primaryKey.id === unlinkedKey.id)?.getValue(linksField)).toEqual([]);

      const modelSourcePath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: "BisCore.PhysicalModel",
          relationshipName: "BisCore.ModelContainsElements",
          relationshipReverse: true,
        },
        {
          sourceClassName: "BisCore.PhysicalModel",
          targetClassName: "BisCore.PhysicalPartition",
          relationshipName: "BisCore.ModelModelsElement",
        },
        {
          sourceClassName: "BisCore.PhysicalPartition",
          targetClassName: "BisCore.RepositoryLink",
          relationshipName: "BisCore.ElementHasLinks",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: modelSourcePath,
        expect: repositoryLinkNameAndPathValidators({ category: ["Source Information", "Model Source"] }),
      });
    });

    it.each([true, false])("adds group fields with group link present: %s", async (hasLink) => {
      const { imodelConnection, elementClassName } = await buildTestIModel(async (imodel) => {
        return withEditTxn(imodel, (txn) => {
          const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
          const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
          const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
          const elementKey = insertPhysicalElement({
            txn,
            userLabel: "Grouped Element",
            modelId: modelKey.id,
            categoryId: categoryKey.id,
          });

          const groupModelKey = insertGroupInformationModelWithPartition({ txn, codeValue: "Groups" });
          const groupKey = insertGroupInformationElement({ txn, modelId: groupModelKey.id, userLabel: "Group" });
          txn.insertRelationship({
            classFullName: "BisCore.ElementGroupsMembers",
            sourceId: groupKey.id,
            targetId: elementKey.id,
          });

          if (hasLink) {
            const groupLinkKey = insertRepositoryLink({
              txn,
              repositoryUrl: "https://example.com/group-link",
              repositoryLabel: "Group Link",
            });
            txn.insertRelationship({
              classFullName: "BisCore.ElementHasLinks",
              sourceId: groupKey.id,
              targetId: groupLinkKey.id,
            });
          }

          return { elementClassName: elementKey.className };
        });
      });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const config = await createIModelContentConfiguration({ imodelAccess });
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: elementClassName }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();

      const groupLinkPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: "Generic.Group",
          relationshipName: "BisCore.ElementGroupsMembers",
          relationshipReverse: true,
        },
        {
          sourceClassName: "Generic.Group",
          targetClassName: "BisCore.RepositoryLink",
          relationshipName: "BisCore.ElementHasLinks",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: [groupLinkPath[0]],
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "CodeValue",
            label: "Code",
            category: ["Group"],
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "Model",
            label: "Model",
            category: ["Group"],
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "UserLabel",
            label: "User Label",
            category: ["Group"],
          }),
        ],
      });
      validateVisibleFieldsAtPath({
        descriptor,
        path: groupLinkPath,
        expect: hasLink ? repositoryLinkFieldValidators({ category: ["Group", "Repository Link"] }) : [],
      });

      const [item] = await collect(provider.getItems());
      const groupPath: NonEmptyRelationshipPath = [groupLinkPath[0]];
      const groupLabelField = getPropertyFieldsByPath(descriptor, groupPath).find(
        (field) => field.propertyName === "UserLabel",
      )!;
      const groups = item.getRelatedInstances({ pathFromTarget: groupPath });
      expect(groups).toHaveLength(1);
      expect(groups[0].getValue(groupLabelField)).toBe("Group");
    });

    it("adds external-source identifier, document-link, and secondary-source fields under Source Information", async () => {
      const { imodelConnection, elementClassName } = await buildTestIModel(async (imodel) => {
        return withEditTxn(imodel, (txn) => {
          const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
          const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
          const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
          const elementKey = insertPhysicalElement({
            txn,
            userLabel: "Sourced Element",
            modelId: modelKey.id,
            categoryId: categoryKey.id,
          });

          // The aspect's direct source is a group of two external sources — this exercises both the
          // document-link (of the direct source) and secondary-sources (of every source in the group)
          // contributions in a single scenario.
          const groupRepositoryLink = insertRepositoryLink({
            txn,
            repositoryUrl: "https://example.com/group",
            repositoryLabel: "Group Source",
          });
          const groupSourceId = txn.insertElement({
            classFullName: "BisCore.ExternalSourceGroup",
            model: IModel.dictionaryId,
            code: Code.createEmpty(),
            repository: { id: groupRepositoryLink.id },
          } as ExternalSourceProps);

          const source1RepositoryLink = insertRepositoryLink({
            txn,
            repositoryUrl: "https://example.com/source1",
            repositoryLabel: "Source One",
          });
          const source1Id = txn.insertElement({
            classFullName: "BisCore.ExternalSource",
            model: IModel.dictionaryId,
            code: Code.createEmpty(),
            repository: { id: source1RepositoryLink.id },
          } as ExternalSourceProps);

          const source2RepositoryLink = insertRepositoryLink({
            txn,
            repositoryUrl: "https://example.com/source2",
            repositoryLabel: "Source Two",
          });
          const source2Id = txn.insertElement({
            classFullName: "BisCore.ExternalSource",
            model: IModel.dictionaryId,
            code: Code.createEmpty(),
            repository: { id: source2RepositoryLink.id },
          } as ExternalSourceProps);

          txn.insertRelationship({
            classFullName: "BisCore.ExternalSourceGroupGroupsSources",
            sourceId: groupSourceId,
            targetId: source1Id,
          });
          txn.insertRelationship({
            classFullName: "BisCore.ExternalSourceGroupGroupsSources",
            sourceId: groupSourceId,
            targetId: source2Id,
          });

          txn.insertAspect({
            classFullName: "BisCore.ExternalSourceAspect",
            kind: "ExternalSource",
            element: { id: elementKey.id },
            source: { id: groupSourceId },
            scope: { id: elementKey.id },
            identifier: "main-identifier",
          } as ElementAspectProps);

          return { elementClassName: elementKey.className };
        });
      });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: elementClassName }],
        config: await createIModelContentConfiguration({ imodelAccess }),
      });

      const externalSourceAspectPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: "BisCore.ExternalSourceAspect",
          relationshipName: "BisCore.ElementOwnsMultiAspects",
          instanceFilter: { expression: "this.Kind <> 'Relationship'" },
        },
      ];

      validateVisibleFieldsAtPath({
        descriptor,
        path: externalSourceAspectPath,
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.ExternalSourceAspect",
            propertyName: "Identifier",
            label: "Source Element ID",
            category: ["Source Information"],
          }),
        ],
      });

      const documentLinkPath: NonEmptyRelationshipPath = [
        ...externalSourceAspectPath,
        {
          sourceClassName: "BisCore.ExternalSourceAspect",
          targetClassName: "BisCore.ExternalSourceGroup",
          relationshipName: "BisCore.ElementIsFromSource",
        },
        {
          sourceClassName: "BisCore.ExternalSourceGroup",
          targetClassName: "BisCore.RepositoryLink",
          relationshipName: "BisCore.ExternalSourceIsInRepository",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: documentLinkPath,
        expect: repositoryLinkFieldValidators({
          category: ["Source Information", "Document Link"],
          modelHidden: true,
          userLabel: "Name",
          url: "Path",
        }),
      });

      const secondarySourcesPath: NonEmptyRelationshipPath = [
        ...externalSourceAspectPath,
        {
          sourceClassName: "BisCore.ExternalSourceAspect",
          targetClassName: "BisCore.ExternalSourceGroup",
          relationshipName: "BisCore.ElementIsFromSource",
        },
        {
          sourceClassName: "BisCore.ExternalSourceGroup",
          targetClassName: "BisCore.ExternalSource",
          relationshipName: "BisCore.ExternalSourceGroupGroupsSources",
        },
        {
          sourceClassName: "BisCore.ExternalSource",
          targetClassName: "BisCore.RepositoryLink",
          relationshipName: "BisCore.ExternalSourceIsInRepository",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: secondarySourcesPath,
        expect: repositoryLinkNameAndPathValidators({ category: ["Source Information", "Secondary Sources"] }),
      });
    });

    it("filters by type label when related columns exceed the join budget", async () => {
      const { imodelConnection, matching, different, untyped, nullLabel } = await buildTestIModel(
        "TypeFilterWithManyAspects",
        async (imodel, testName) => {
          const schema = await importSchema(
            testName,
            imodel,
            `
              <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
              <ECEntityClass typeName="MyElement"><BaseClass>bis:PhysicalElement</BaseClass></ECEntityClass>
              ${Array.from(
                { length: 70 },
                (_, index) => `
                <ECEntityClass typeName="Aspect${index}">
                  <BaseClass>bis:ElementUniqueAspect</BaseClass>
                  <ECProperty propertyName="Value" typeName="int" />
                </ECEntityClass>
              `,
              ).join("")}
            `,
          );
          return withEditTxn(imodel, (txn) => {
            const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
            const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
            const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
            const matchingType = insertPhysicalType({ txn, userLabel: "Matching" });
            const differentType = insertPhysicalType({ txn, userLabel: "Different" });
            const nullLabelType = insertPhysicalType({ txn });
            const elementProps = {
              txn,
              modelId: modelKey.id,
              categoryId: categoryKey.id,
              classFullName: schema.items.MyElement.fullName,
            };
            const matchingElement = insertPhysicalElement({
              ...elementProps,
              userLabel: "First",
              typeDefinitionId: matchingType.id,
            });
            const differentElement = insertPhysicalElement({ ...elementProps, typeDefinitionId: differentType.id });
            const untypedElement = insertPhysicalElement(elementProps);
            const nullLabelElement = insertPhysicalElement({ ...elementProps, typeDefinitionId: nullLabelType.id });
            for (let index = 0; index < 70; ++index) {
              for (const id of [matchingElement.id, matchingType.id]) {
                txn.insertAspect({
                  classFullName: schema.items[`Aspect${index}`].fullName,
                  element: { id },
                  value: index,
                } as ElementAspectProps);
              }
            }
            return {
              matching: matchingElement,
              different: differentElement,
              untyped: untypedElement,
              nullLabel: nullLabelElement,
            };
          });
        },
      );

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const config = await createIModelContentConfiguration({ imodelAccess });
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: matching.className }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const labelFields = getPropertyFieldsByName(await provider.getContentDescriptor(), "UserLabel");
      const typeLabelFields = labelFields.filter(
        (candidate) => candidate.related?.pathFromTarget[0].relationshipName === "BisCore.PhysicalElementIsOfType",
      );
      expect(typeLabelFields).toHaveLength(1);
      const [typeLabelField] = typeLabelFields;

      const directField = labelFields.find((candidate) => !candidate.related);
      expect(directField).toBeDefined();
      if (!directField) {
        throw new Error("Missing element label field");
      }

      const scenarios: Array<{
        filters: NonNullable<Parameters<typeof provider.getSize>[0]>["filters"];
        ids: string[];
      }> = [
        { filters: [{ field: typeLabelField, operator: "is-equal", value: "Matching" }], ids: [matching.id] },
        { filters: [{ field: typeLabelField, operator: "is-not-equal", value: "Matching" }], ids: [different.id] },
        { filters: [{ field: typeLabelField, operator: "is-null" }], ids: [untyped.id, nullLabel.id] },
        { filters: [{ field: typeLabelField, operator: "is-not-null" }], ids: [matching.id, different.id] },
        { filters: [{ field: typeLabelField, operator: "is-equal", value: "Missing" }], ids: [] },
        {
          filters: [
            { field: typeLabelField, operator: "is-equal", value: "Matching" },
            { field: directField, operator: "is-equal", value: "First" },
          ],
          ids: [matching.id],
        },
      ];
      for (const { filters, ids } of scenarios) {
        expect(await provider.getSize({ filters })).toBe(ids.length);
        expect((await collect(provider.getInstanceKeys({ filters }))).map((key) => key.id)).toEqual(ids);
        expect((await collect(provider.getItems({ filters }))).map((item) => item.primaryKey.id)).toEqual(ids);
      }

      const sortedItems = await collect(
        provider.getItems({
          filters: [{ field: typeLabelField, operator: "is-equal" as const, value: "Matching" }],
          sorting: [{ field: typeLabelField, direction: "asc" }],
        }),
      );
      expect(sortedItems.map((item) => item.primaryKey.id)).toEqual([matching.id]);
    });

    it("adds 3d type-definition fields, keeps the schema-provided PhysicalMaterial label, and hides internal DefinitionElement/TypeDefinitionElement properties", async () => {
      const { imodelConnection, elementClassName } = await buildTestIModel(async (imodel) => {
        return withEditTxn(imodel, (txn) => {
          const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
          const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
          const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
          const materialKey = insertPhysicalMaterial({ txn, userLabel: "Material" });
          const typeKey = insertPhysicalType<{ physicalMaterial: { id: string } }>({
            txn,
            userLabel: "Type",
            physicalMaterial: { id: materialKey.id },
          });
          const elementKey = insertPhysicalElement({
            txn,
            userLabel: "Typed Element",
            modelId: modelKey.id,
            categoryId: categoryKey.id,
            typeDefinitionId: typeKey.id,
          });

          return { elementClassName: elementKey.className };
        });
      });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: elementClassName }],
        config: await createIModelContentConfiguration({ imodelAccess }),
      });

      const typeDefinitionPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.PhysicalElement",
          targetClassName: "Generic.PhysicalType",
          relationshipName: "BisCore.PhysicalElementIsOfType",
        },
      ];
      validateVisibleFieldsAtPath({ descriptor, path: typeDefinitionPath, expect: physicalTypeFieldValidators() });
    });

    it("creates one type-definition field for targets narrower and broader than the declared class", async () => {
      const { imodelConnection, elementKey } = await buildTestIModel(async (imodel) => {
        return withEditTxn(imodel, (txn) => {
          const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
          const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
          const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
          const typeKey = insertPhysicalType({ txn, userLabel: "Type" });
          // Two typed elements, so that each target reaches a type definition.
          const [firstElementKey] = ["First", "Second"].map((userLabel) =>
            insertPhysicalElement({
              txn,
              userLabel,
              modelId: modelKey.id,
              categoryId: categoryKey.id,
              typeDefinitionId: typeKey.id,
            }),
          );
          return { elementKey: firstElementKey };
        });
      });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const config = await createIModelContentConfiguration({ imodelAccess });
      // The type definition is declared from `GeometricElement3d`: the first target is its subclass, the
      // second one its base.
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [
          { primaryClass: elementKey.className, instanceIds: [elementKey.id] },
          { primaryClass: "BisCore.Element", instanceFilter: { expression: `this.ECInstanceId <> ${elementKey.id}` } },
        ],
        config,
      });
      const descriptor = await createContentProvider({ imodelAccess, sources, config }).getContentDescriptor();

      const userLabelFields = getPropertyFieldsByName(descriptor, "UserLabel").filter(
        (field) => field.related?.pathFromTarget[0].relationshipName === "BisCore.PhysicalElementIsOfType",
      );
      expect(userLabelFields).toHaveLength(1);
      expect(userLabelFields[0].related?.pathFromTarget[0].sourceClassName).toBe("BisCore.PhysicalElement");
      // Both targets reach the type definition and share the field.
      expect(
        sources.map((source) =>
          source.resolvedDeclarations
            .flatMap((group) => group.paths)
            .some(({ path }) => path[0].relationshipName === "BisCore.PhysicalElementIsOfType"),
        ),
      ).toEqual([true, true]);
    });

    it("adds owned aspect fields on nested content", async () => {
      const { imodelConnection, elementClassName, uniqueAspectClassName } = await buildTestIModel(
        "NestedOwnedAspects",
        async (imodel, testName) => {
          const schema = await importSchema(
            testName,
            imodel,
            `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <ECEntityClass typeName="MyUniqueAspect">
              <BaseClass>bis:ElementUniqueAspect</BaseClass>
              <ECProperty propertyName="DesignedBy" typeName="string" />
            </ECEntityClass>
          `,
          );

          return withEditTxn(imodel, (txn) => {
            const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
            const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
            const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
            const typeKey = insertPhysicalType({ txn, userLabel: "Type" });
            const elementKey = insertPhysicalElement({
              txn,
              userLabel: "Typed Element",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
              typeDefinitionId: typeKey.id,
            });

            // The aspect is owned by the element's *type definition*, which only enters content as a
            // related instance of the content target.
            txn.insertAspect({
              classFullName: schema.items.MyUniqueAspect.fullName,
              element: { id: typeKey.id },
              designedBy: "Jane Doe",
            } as ElementAspectProps);

            return {
              elementClassName: elementKey.className,
              uniqueAspectClassName: schema.items.MyUniqueAspect.fullName,
            };
          });
        },
      );

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: elementClassName }],
        config: await createIModelContentConfiguration({ imodelAccess }),
      });

      const nestedAspectPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.PhysicalElement",
          targetClassName: "Generic.PhysicalType",
          relationshipName: "BisCore.PhysicalElementIsOfType",
        },
        {
          sourceClassName: "Generic.PhysicalType",
          targetClassName: uniqueAspectClassName,
          relationshipName: "BisCore.ElementOwnsUniqueAspect",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: nestedAspectPath,
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: uniqueAspectClassName,
            propertyName: "DesignedBy",
            label: "DesignedBy",
            category: ["Physical Type", "MyUniqueAspect"],
          }),
        ],
      });
    });

    it("attaches owned aspect property categories to the owning context and keeps the class fallback otherwise", async () => {
      const { imodelConnection, elementClassName, uniqueAspectClassName, multiAspectClassName } = await buildTestIModel(
        "OwnedAspectCategories",
        async (imodel, testName) => {
          const schema = await importSchema(
            testName,
            imodel,
            `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <PropertyCategory typeName="PointControl" displayLabel="Point Control Category" priority="10" />
            <ECEntityClass typeName="MyUniqueAspect" displayLabel="Unique Aspect Class">
              <BaseClass>bis:ElementUniqueAspect</BaseClass>
              <ECProperty propertyName="Categorized" typeName="string" category="PointControl" />
              <ECProperty propertyName="Uncategorized" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="MyMultiAspect" displayLabel="Multi Aspect Class">
              <BaseClass>bis:ElementMultiAspect</BaseClass>
              <ECProperty propertyName="Categorized" typeName="string" category="PointControl" />
              <ECProperty propertyName="Uncategorized" typeName="string" />
            </ECEntityClass>
          `,
          );

          return withEditTxn(imodel, (txn) => {
            const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
            const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
            const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
            const typeKey = insertPhysicalType({ txn, userLabel: "Type" });
            const elementKey = insertPhysicalElement({
              txn,
              userLabel: "Typed Element",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
              typeDefinitionId: typeKey.id,
            });
            for (const owner of [elementKey, typeKey]) {
              txn.insertAspect({
                classFullName: schema.items.MyUniqueAspect.fullName,
                element: { id: owner.id },
                categorized: `unique ${owner.className}`,
                uncategorized: "unique uncategorized",
              } as ElementAspectProps);
            }
            txn.insertAspect({
              classFullName: schema.items.MyMultiAspect.fullName,
              element: { id: elementKey.id },
              categorized: "multi",
              uncategorized: "multi uncategorized",
            } as ElementAspectProps);

            return {
              elementClassName: elementKey.className,
              uniqueAspectClassName: schema.items.MyUniqueAspect.fullName,
              multiAspectClassName: schema.items.MyMultiAspect.fullName,
            };
          });
        },
      );

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const config = await createIModelContentConfiguration({ imodelAccess });
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: elementClassName }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();

      const aspectValidators = (propertyClassName: string, categorizedCategory: string[], fallback: string[]) => [
        PropertyFieldValidator.create({
          propertyClassName,
          propertyName: "Categorized",
          label: "Categorized",
          category: categorizedCategory,
        }),
        PropertyFieldValidator.create({
          propertyClassName,
          propertyName: "Uncategorized",
          label: "Uncategorized",
          category: fallback,
        }),
      ];
      const uniquePath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: uniqueAspectClassName,
          relationshipName: "BisCore.ElementOwnsUniqueAspect",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: uniquePath,
        expect: aspectValidators(uniqueAspectClassName, ["Point Control Category"], ["Unique Aspect Class"]),
      });
      const multiPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: multiAspectClassName,
          relationshipName: "BisCore.ElementOwnsMultiAspects",
          instanceFilter: { expression: "this.ECClassId IS NOT (BisCore.ExternalSourceAspect)" },
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: multiPath,
        expect: aspectValidators(multiAspectClassName, ["Point Control Category"], ["Multi Aspect Class"]),
      });
      // On the element's type definition (reached recursively), the owning context is its class category.
      const nestedPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.PhysicalElement",
          targetClassName: "Generic.PhysicalType",
          relationshipName: "BisCore.PhysicalElementIsOfType",
        },
        {
          sourceClassName: "Generic.PhysicalType",
          targetClassName: uniqueAspectClassName,
          relationshipName: "BisCore.ElementOwnsUniqueAspect",
        },
      ];
      validateVisibleFieldsAtPath({
        descriptor,
        path: nestedPath,
        expect: aspectValidators(
          uniqueAspectClassName,
          ["Physical Type", "Point Control Category"],
          ["Physical Type", "Unique Aspect Class"],
        ),
      });

      // Placement doesn't change which values are loaded.
      const [item] = await collect(provider.getItems());
      const valueAt = (path: NonEmptyRelationshipPath, propertyName: string) =>
        item.getValue(getPropertyFieldsByPath(descriptor, path).find((f) => f.propertyName === propertyName)!);
      expect(valueAt(uniquePath, "Categorized")).toBe(`unique ${elementClassName}`);
      expect(valueAt(uniquePath, "Uncategorized")).toBe("unique uncategorized");
      expect(valueAt(nestedPath, "Categorized")).toBe("unique Generic.PhysicalType");
      expect(valueAt(nestedPath, "Uncategorized")).toBe("unique uncategorized");
    });

    it("adds 2d type-definition and DrawingGraphicRepresentsElement fields for a DrawingGraphic target", async () => {
      const { imodelConnection, drawingGraphicClassName } = await buildTestIModel(async (imodel) => {
        return withEditTxn(imodel, (txn) => {
          const spatialCategoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
          const drawingCategoryKey = insertDrawingCategory({ txn, codeValue: "Drawing Category" });
          const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
          const physicalModelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
          const representedElementKey = insertPhysicalElement({
            txn,
            userLabel: "Represented Element",
            modelId: physicalModelKey.id,
            categoryId: spatialCategoryKey.id,
          });

          const typeKey = insertPhysicalType({ txn, userLabel: "Drawing Type" });
          const drawingModelKey = insertDrawingModelWithPartition({ txn, codeValue: "Drawing" });
          const drawingGraphicKey = insertDrawingGraphic<{ typeDefinition: { id: string; relClassName: string } }>({
            txn,
            userLabel: "Drawing Graphic",
            modelId: drawingModelKey.id,
            categoryId: drawingCategoryKey.id,
            typeDefinition: { id: typeKey.id, relClassName: "BisCore.GeometricElement2dHasTypeDefinition" },
          });
          txn.insertRelationship({
            classFullName: "BisCore.DrawingGraphicRepresentsElement",
            sourceId: drawingGraphicKey.id,
            targetId: representedElementKey.id,
          });

          return { drawingGraphicClassName: drawingGraphicKey.className };
        });
      });

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: drawingGraphicClassName }],
        config: await createIModelContentConfiguration({ imodelAccess }),
      });

      const typeDefinitionPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.GeometricElement2d",
          targetClassName: "Generic.PhysicalType",
          relationshipName: "BisCore.GeometricElement2dHasTypeDefinition",
        },
      ];
      validateVisibleFieldsAtPath({ descriptor, path: typeDefinitionPath, expect: physicalTypeFieldValidators() });

      const representedElementPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.DrawingGraphic",
          targetClassName: "Generic.PhysicalObject",
          relationshipName: "BisCore.DrawingGraphicRepresentsElement",
        },
      ];
      const category = ["Physical Object"];
      validateVisibleFieldsAtPath({
        descriptor,
        path: representedElementPath,
        expect: [
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "Model",
            label: "Model",
            category,
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "CodeValue",
            label: "Code",
            category,
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.Element",
            propertyName: "UserLabel",
            label: "User Label",
            category,
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.GeometricElement3d",
            propertyName: "Category",
            label: "Category",
            category,
          }),
          PropertyFieldValidator.create({
            propertyClassName: "BisCore.PhysicalElement",
            propertyName: "PhysicalMaterial",
            label: "Physical Material",
            category,
          }),
        ],
      });
    });

    it("adds represented-element fields and values when the target is a broader 3d geometric class", async () => {
      const { imodelConnection, graphicKey, representedKey, siblingKey } = await buildTestIModel(
        "BroadRepresentedElement",
        async (imodel, testName) => {
          const schema = await importSchema(
            testName,
            imodel,
            `
            <ECSchemaReference name="BisCore" version="01.00.16" alias="bis" />
            <ECEntityClass typeName="MyGraphic">
              <BaseClass>bis:GraphicalElement3d</BaseClass>
            </ECEntityClass>
          `,
          );
          return withEditTxn(imodel, (txn) => {
            const categoryKey = insertSpatialCategory({ txn, codeValue: "Category" });
            const partitionKey = insertPhysicalPartition({ txn, codeValue: "Model", parentId: IModel.rootSubjectId });
            const modelKey = insertPhysicalSubModel({ txn, modeledElementId: partitionKey.id });
            const representedElementKey = insertPhysicalElement({
              txn,
              userLabel: "Represented",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
            });
            // A 3d geometric element that is not graphical, so the declaration must not apply to it.
            const nonGraphicalKey = insertPhysicalElement({
              txn,
              userLabel: "Sibling",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
            });
            const graphicalKey = insertPhysicalElement({
              txn,
              classFullName: schema.items.MyGraphic.fullName,
              userLabel: "Graphic",
              modelId: modelKey.id,
              categoryId: categoryKey.id,
            });
            txn.insertRelationship({
              classFullName: "BisCore.GraphicalElement3dRepresentsElement",
              sourceId: graphicalKey.id,
              targetId: representedElementKey.id,
            });
            return { graphicKey: graphicalKey, representedKey: representedElementKey, siblingKey: nonGraphicalKey };
          });
        },
      );

      const imodelAccess = createContentIModelAccess(imodelConnection);
      const config = await createIModelContentConfiguration({ imodelAccess });
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "BisCore.GeometricElement3d" }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });
      const descriptor = await provider.getContentDescriptor();

      // A request for every 3d element reaches the declaration that only applies to graphical elements,
      // and the resolved path starts at the class it applies to.
      const representedElementPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: "BisCore.GraphicalElement3d",
          targetClassName: representedKey.className,
          relationshipName: "BisCore.GraphicalElement3dRepresentsElement",
        },
      ];
      const userLabelField = getPropertyFieldsByPath(descriptor, representedElementPath).find(
        (field) => field.propertyName === "UserLabel",
      )!;
      expect(userLabelField.primaryClassNames).toEqual([graphicKey.className]);

      const items = await collect(provider.getItems());
      expect(items.map((item) => item.primaryKey.id).sort()).toEqual(
        [graphicKey.id, representedKey.id, siblingKey.id].sort(),
      );
      for (const item of items) {
        const related = item.getRelatedInstances({ pathFromTarget: representedElementPath });
        expect(related.map((instance) => instance.getValue(userLabelField))).toEqual(
          item.primaryKey.id === graphicKey.id ? ["Represented"] : [],
        );
      }
    });
  });
});
