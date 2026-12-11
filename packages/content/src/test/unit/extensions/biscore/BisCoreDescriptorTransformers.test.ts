/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import {
  hideTypeDefinitionElementInternalPropertiesTransformer,
  renamePhysicalTypePhysicalMaterialTransformer,
  showExternalSourceAspectPropsTransformer,
  showTypeDefinitionNavigationPropertiesTransformer,
} from "../../../../content/extensions/biscore/BisCoreDescriptorTransformers.js";
import { createTransformableDescriptor } from "../../../../content/extensions/DescriptorTransformer.js";
import { PropertyField } from "../../../../content/model/Field.js";
import { toSortedUniqueClassNames } from "../../../../content/model/Utils.js";

import type { EC, ECSchemaProvider } from "@itwin/presentation-shared";
import type { ContentDescriptor } from "../../../../content/model/ContentDescriptor.js";
import type { Field, RelatedPropertyFieldAttributes } from "../../../../content/model/Field.js";

function propertyField(props: {
  propertyClassName: EC.FullClassNameDotNotation;
  propertyName: string;
  valueClassNames?: EC.FullClassNameDotNotation[];
  pathFromTarget?: RelatedPropertyFieldAttributes["pathFromTarget"];
  label?: string;
}): PropertyField {
  const id = PropertyField.computeId({
    propertyClassName: props.propertyClassName,
    propertyName: props.propertyName,
    pathFromTarget: props.pathFromTarget,
  });
  const valueClassNames = toSortedUniqueClassNames(props.valueClassNames ?? [props.propertyClassName]);
  return {
    category: { type: "target" },
    kind: "property",
    id,
    label: props.label ?? "Label",
    type: { kind: "primitive", type: "String" },
    propertyClassName: props.propertyClassName,
    propertyName: props.propertyName,
    ...(props.pathFromTarget
      ? { related: { pathFromTarget: props.pathFromTarget, pathCardinality: "one", propertyClassKind: "target" } }
      : {}),
    valueClassNames,
    primaryClassNames: props.pathFromTarget ? [props.pathFromTarget[0].sourceClassName] : valueClassNames,
  };
}

function createDescriptor(fields: Field[]): ContentDescriptor {
  return { sources: [], categories: {}, fields: Object.fromEntries(fields.map((field) => [field.id, field])) };
}

function createImodelAccess(bisCoreVersion?: EC.SchemaVersion): ECSchemaProvider {
  return {
    getSchema: async (name: string) => {
      if (name !== "BisCore" || !bisCoreVersion) {
        return undefined;
      }
      return {
        name,
        version: bisCoreVersion,
        isHidden: false,
        getClass: () => undefined,
        getEnumeration: () => undefined,
        getKindOfQuantity: () => undefined,
        getPropertyCategory: () => undefined,
      };
    },
    classDerivesFrom: async (derived, base) => derived === base,
    getHiddenClassesTree: async () => [],
  };
}

describe("showTypeDefinitionNavigationPropertiesTransformer", () => {
  it("unhides only the BisCore type-definition properties and leaves external fields alone", async () => {
    const fields: Field[] = [
      propertyField({ propertyClassName: "BisCore.GeometricElement2d", propertyName: "TypeDefinition" }),
      propertyField({ propertyClassName: "BisCore.GeometricElement3d", propertyName: "TypeDefinition" }),
      propertyField({ propertyClassName: "Test.Element", propertyName: "TypeDefinition" }),
      propertyField({ propertyClassName: "BisCore.GeometricElement3d", propertyName: "Category" }),
      {
        kind: "external",
        id: "biscore-links_v1:links",
        label: "Links",
        providerId: "biscore-links_v1",
        category: { type: "target" },
        type: { kind: "array", elementType: { kind: "primitive", type: "String" } },
      },
    ];
    fields.forEach((field) => (field.hidden = true));
    const descriptor = createDescriptor(fields);
    await showTypeDefinitionNavigationPropertiesTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess(),
    });
    expect(fields.map((field) => descriptor.fields[field.id].hidden)).toEqual([false, false, true, true, true]);
  });
});

describe("hideTypeDefinitionElementInternalPropertiesTransformer", () => {
  it("hides IsPrivate at DefinitionElement and Recipe at TypeDefinitionElement before BisCore 1.0.15", async () => {
    const isPrivate = propertyField({
      propertyClassName: "BisCore.DefinitionElement",
      propertyName: "IsPrivate",
      valueClassNames: ["TestSchema.DerivedTypeDefinition"],
    });
    const recipe = propertyField({
      propertyClassName: "BisCore.TypeDefinitionElement",
      propertyName: "Recipe",
      valueClassNames: ["TestSchema.DerivedTypeDefinition"],
    });
    const descriptor = createDescriptor([isPrivate, recipe]);

    await hideTypeDefinitionElementInternalPropertiesTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 14 }),
    });

    expect(descriptor.fields[isPrivate.id].hidden).toBe(true);
    expect(descriptor.fields[recipe.id].hidden).toBe(true);
  });

  it("does not hide properties already marked hidden by BisCore 1.0.15", async () => {
    const isPrivate = propertyField({ propertyClassName: "BisCore.DefinitionElement", propertyName: "IsPrivate" });
    const recipe = propertyField({ propertyClassName: "BisCore.TypeDefinitionElement", propertyName: "Recipe" });
    const descriptor = createDescriptor([isPrivate, recipe]);

    await hideTypeDefinitionElementInternalPropertiesTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 15 }),
    });

    expect(descriptor.fields[isPrivate.id].hidden).toBeUndefined();
    expect(descriptor.fields[recipe.id].hidden).toBeUndefined();
  });

  it("does not hide fields with the same property names declared by other classes", async () => {
    const unrelatedIsPrivate = propertyField({ propertyClassName: "TestSchema.Other", propertyName: "IsPrivate" });
    const unrelatedRecipe = propertyField({ propertyClassName: "TestSchema.Other", propertyName: "Recipe" });
    const descriptor = createDescriptor([unrelatedIsPrivate, unrelatedRecipe]);

    await hideTypeDefinitionElementInternalPropertiesTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 14 }),
    });

    expect(descriptor.fields[unrelatedIsPrivate.id].hidden).toBeUndefined();
    expect(descriptor.fields[unrelatedRecipe.id].hidden).toBeUndefined();
  });

  it("hides Recipe reached through a related instance (non-empty pathFromTarget)", async () => {
    const relatedRecipe = propertyField({
      propertyClassName: "BisCore.TypeDefinitionElement",
      propertyName: "Recipe",
      pathFromTarget: [
        {
          sourceClassName: "BisCore.GeometricElement3d",
          targetClassName: "BisCore.TypeDefinitionElement",
          relationshipName: "BisCore.GeometricElement3dHasTypeDefinition",
        },
      ],
    });
    const descriptor = createDescriptor([relatedRecipe]);

    await hideTypeDefinitionElementInternalPropertiesTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 14 }),
    });

    expect(descriptor.fields[relatedRecipe.id].hidden).toBe(true);
  });
});

describe("renamePhysicalTypePhysicalMaterialTransformer", () => {
  it("renames PhysicalMaterial declared on PhysicalType from BisCore 1.0.11 through 1.0.14", async () => {
    const physicalMaterial = propertyField({
      propertyClassName: "BisCore.PhysicalType",
      propertyName: "PhysicalMaterial",
      valueClassNames: ["TestSchema.DerivedPhysicalType"],
      label: "PhysicalMaterial",
    });
    const descriptor = createDescriptor([physicalMaterial]);

    await renamePhysicalTypePhysicalMaterialTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 11 }),
    });

    expect(descriptor.fields[physicalMaterial.id].label).to.equal("Physical Material");
  });

  it("does not rename fields declared by other classes", async () => {
    const wrongClass = propertyField({
      propertyClassName: "TestSchema.Other",
      propertyName: "PhysicalMaterial",
      label: "PhysicalMaterial",
    });
    const descriptor = createDescriptor([wrongClass]);

    await renamePhysicalTypePhysicalMaterialTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 11 }),
    });

    expect(descriptor.fields[wrongClass.id].label).to.equal("PhysicalMaterial");
  });

  it("renames PhysicalMaterial reached through a related instance (non-empty pathFromTarget)", async () => {
    const related = propertyField({
      propertyClassName: "BisCore.PhysicalType",
      propertyName: "PhysicalMaterial",
      pathFromTarget: [
        {
          sourceClassName: "BisCore.GeometricElement3d",
          targetClassName: "BisCore.PhysicalType",
          relationshipName: "BisCore.GeometricElement3dHasTypeDefinition",
        },
      ],
      label: "PhysicalMaterial",
    });
    const descriptor = createDescriptor([related]);

    await renamePhysicalTypePhysicalMaterialTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 11 }),
    });

    expect(descriptor.fields[related.id].label).to.equal("Physical Material");
  });

  it("does not rename PhysicalMaterial before BisCore 1.0.11", async () => {
    const physicalMaterial = propertyField({
      propertyClassName: "BisCore.PhysicalType",
      propertyName: "PhysicalMaterial",
      label: "PhysicalMaterial",
    });
    const descriptor = createDescriptor([physicalMaterial]);

    await renamePhysicalTypePhysicalMaterialTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 10 }),
    });

    expect(descriptor.fields[physicalMaterial.id].label).to.equal("PhysicalMaterial");
  });

  it("does not rename PhysicalMaterial from BisCore 1.0.15, where the schema supplies its display label", async () => {
    const physicalMaterial = propertyField({
      propertyClassName: "BisCore.PhysicalType",
      propertyName: "PhysicalMaterial",
      label: "PhysicalMaterial",
    });
    const descriptor = createDescriptor([physicalMaterial]);

    await renamePhysicalTypePhysicalMaterialTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 15 }),
    });

    expect(descriptor.fields[physicalMaterial.id].label).to.equal("PhysicalMaterial");
  });
});

describe("showExternalSourceAspectPropsTransformer", () => {
  it("shows Identifier declared by ExternalSourceAspect", async () => {
    const identifier = propertyField({ propertyClassName: "BisCore.ExternalSourceAspect", propertyName: "Identifier" });
    identifier.hidden = true;
    const descriptor = createDescriptor([identifier]);

    await showExternalSourceAspectPropsTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 2 }),
    });

    expect(descriptor.fields[identifier.id].hidden).toBe(false);
  });

  it("shows Identifier reached through a related instance", async () => {
    const identifier = propertyField({
      propertyClassName: "BisCore.ExternalSourceAspect",
      propertyName: "Identifier",
      pathFromTarget: [
        {
          sourceClassName: "BisCore.Element",
          targetClassName: "BisCore.ExternalSourceAspect",
          relationshipName: "BisCore.ElementOwnsMultiAspects",
        },
      ],
    });
    identifier.hidden = true;
    const descriptor = createDescriptor([identifier]);

    await showExternalSourceAspectPropsTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess({ read: 1, write: 0, minor: 2 }),
    });

    expect(descriptor.fields[identifier.id].hidden).toBe(false);
  });

  it("leaves other fields hidden", async () => {
    const unrelatedIdentifier = propertyField({ propertyClassName: "TestSchema.Other", propertyName: "Identifier" });

    unrelatedIdentifier.hidden = true;
    const descriptor = createDescriptor([unrelatedIdentifier]);

    await showExternalSourceAspectPropsTransformer.transform({
      descriptor: createTransformableDescriptor(descriptor),
      imodelAccess: createImodelAccess(),
    });

    expect(descriptor.fields[unrelatedIdentifier.id].hidden).toBe(true);
  });
});
