/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createDefaultValueFormatter, formatConcatenatedValue } from "@itwin/presentation-shared";
import {
  getInheritedPropertiesMetadata,
  getPropertyKey,
  withInheritedKindOfQuantity,
} from "../../InheritedProperties.js";
import {
  createCanonicalEnumeration,
  createCanonicalRelationshipPath,
  getRelationshipConstraints,
  isPointValue,
  roundFloatingPointNoise,
} from "../../NormalizationCommon.js";
import { stableStringify } from "../../Persistence.js";
import { createRelationshipNamesResolver } from "./DeclaredRelationships.js";

import type { SchemaContext } from "@itwin/ecschema-metadata";
import type { CategoryDefinition, ReadonlyContentDescriptor, ReadonlyPropertyField } from "@itwin/presentation-content";
import type { EC, ECSchemaProvider, ECSqlQueryExecutor, NavigationValue } from "@itwin/presentation-shared";
import type { InheritedPropertiesMetadata } from "../../InheritedProperties.js";
import type {
  CanonicalCapture,
  CanonicalDescriptor,
  CanonicalField,
  CanonicalFieldType,
  CanonicalItem,
  CanonicalItemValue,
  CanonicalRelationshipStep,
  CanonicalValue,
  RelationshipConstraints,
} from "../../NormalizationCommon.js";
import type { CapturedNewItem, CapturedNewValue, NewCapture } from "./Adapter.js";

const valueFormatter = createDefaultValueFormatter();

type NewFieldType = ReadonlyContentDescriptor["fields"][string]["type"];

interface NewFieldMapping {
  canonicalKey: CanonicalField["key"];
  sourceFields: ReadonlyPropertyField[];
}

/**
 * Returns labels of the category a reference points to and its ancestors. Legacy content descriptors keep categories
 * of the content target's own properties at the top level too, so neither the target's category nor the top level
 * adds a label.
 */
function getCategoryPath(
  reference: CategoryDefinition["parent"],
  categories: Readonly<Record<string, Readonly<CategoryDefinition>>>,
): string[] {
  if (reference?.type !== "category") {
    return [];
  }
  const category = categories[reference.id];
  return [...getCategoryPath(category.parent, categories), category.label];
}

/** Normalized relationship names per `pathFromTarget` step, keyed by field id. */
type NormalizedRelationshipNames = Record<string, EC.FullClassNameDotNotation[]>;

interface NormalizationContext {
  relationshipNames: NormalizedRelationshipNames;
  constraints: RelationshipConstraints;
  inheritedProperties: InheritedPropertiesMetadata;
}

/** Only direct fields qualify: related fields are always anchored to a class category. */
function needsInheritedCategory(field: ReadonlyPropertyField) {
  return field.category.type === "target" && field.pathFromTarget.length === 0;
}

function createCanonicalPath(
  id: string,
  field: ReadonlyPropertyField,
  { relationshipNames, constraints }: NormalizationContext,
): CanonicalRelationshipStep[] {
  if (field.pathFromTarget.length === 0) {
    return [];
  }
  const names = relationshipNames[id];
  return createCanonicalRelationshipPath({
    steps: field.pathFromTarget.map((step, index, steps) => ({
      relationshipName: names[index],
      relationshipReverse: step.relationshipReverse ?? false,
      ...(index === steps.length - 1 ? { targetClassName: step.targetClassName } : undefined),
    })),
    constraints,
  });
}

/**
 * `isStructMember` reduces primitives to the shape legacy reports for struct members, which lack the EC
 * property context to recover enumeration and extended type metadata: legacy substitutes the type name
 * with the `"enum"` sentinel or the extended type name instead.
 */
function createCanonicalType(type: NewFieldType, isStructMember = false): CanonicalFieldType {
  switch (type.kind) {
    case "primitive":
      if (isStructMember) {
        return { kind: "primitive", name: type.enumeration !== undefined ? "enum" : (type.extendedType ?? type.type) };
      }
      return {
        kind: "primitive",
        name: type.type,
        ...(type.extendedType !== undefined ? { extendedType: type.extendedType } : undefined),
        ...(type.kindOfQuantity !== undefined ? { kindOfQuantity: type.kindOfQuantity } : undefined),
        ...(type.enumeration !== undefined
          ? { enumeration: createCanonicalEnumeration(type.enumeration.isStrict, type.enumeration.enumerators) }
          : undefined),
      };
    case "navigation":
      return { kind: "navigation" };
    case "array":
      return { kind: "array", member: createCanonicalType(type.elementType, isStructMember) };
    case "struct":
      return {
        kind: "struct",
        members: type.members
          .map((member) => ({ name: member.name, type: createCanonicalType(member.type, true) }))
          .sort((lhs, rhs) => lhs.name.localeCompare(rhs.name)),
      };
  }
}

function createCanonicalField(
  id: string,
  field: ReadonlyPropertyField,
  categories: ReadonlyContentDescriptor["categories"],
  context: NormalizationContext,
): CanonicalField {
  const inherited = context.inheritedProperties[getPropertyKey(field)];
  const inheritedCategoryLabel = needsInheritedCategory(field) ? inherited?.categoryLabel : undefined;
  const canonicalField = {
    category:
      inheritedCategoryLabel !== undefined ? [inheritedCategoryLabel] : getCategoryPath(field.category, categories),
    label: field.label,
    type: createCanonicalType(withInheritedKindOfQuantity(field.type, inherited?.kindOfQuantity)),
    propertyNames: [field.propertyName],
    propertyClassNames: [field.propertyClassName],
    kind: "property",
    path: createCanonicalPath(id, field, context),
    sourcePaths: [[field.id]],
  } satisfies Omit<CanonicalField, "key">;
  return {
    ...canonicalField,
    key: stableStringify({
      category: canonicalField.category,
      label: canonicalField.label,
      type: canonicalField.type,
      propertyNames: canonicalField.propertyNames,
      kind: canonicalField.kind,
      path: canonicalField.path,
    }),
  };
}

function createCanonicalDescriptor(
  descriptor: ReadonlyContentDescriptor,
  context: NormalizationContext,
): { descriptor: CanonicalDescriptor; fieldMappings: NewFieldMapping[] } {
  const fieldsByKey = new Map<string, CanonicalDescriptor["fields"][number]>();
  const sourceFieldsByKey = new Map<string, ReadonlyPropertyField[]>();
  const unsupportedFields: CanonicalDescriptor["unsupportedFields"] = [];
  for (const [id, field] of Object.entries(descriptor.fields)) {
    if (field.hidden) {
      continue;
    }
    if (field.kind !== "property") {
      unsupportedFields.push({ sourcePath: [id], reason: `Unsupported new field kind '${String(field.kind)}'.` });
      continue;
    }
    if (context.inheritedProperties[getPropertyKey(field)]?.hidden) {
      continue;
    }
    const normalized = createCanonicalField(id, field, descriptor.categories, context);
    const existing = fieldsByKey.get(normalized.key);
    if (existing) {
      existing.propertyClassNames = [
        ...new Set([...existing.propertyClassNames, ...normalized.propertyClassNames]),
      ].sort();
      existing.sourcePaths.push(...normalized.sourcePaths);
      sourceFieldsByKey.get(normalized.key)!.push(field);
    } else {
      fieldsByKey.set(normalized.key, normalized);
      sourceFieldsByKey.set(normalized.key, [field]);
    }
  }
  const fields = [...fieldsByKey.values()].sort((lhs, rhs) => lhs.key.localeCompare(rhs.key));
  return {
    descriptor: { fields, unsupportedFields },
    fieldMappings: fields.map((field) => ({
      canonicalKey: field.key,
      sourceFields: sourceFieldsByKey.get(field.key)!,
    })),
  };
}

function isNavigationValue(value: unknown): value is NavigationValue {
  return typeof value === "object" && value !== null && "key" in value && "label" in value;
}

async function toCanonicalValue(value: CapturedNewValue, type: NewFieldType): Promise<CanonicalValue> {
  if (value === undefined) {
    return undefined;
  }
  switch (type.kind) {
    case "primitive":
      switch (type.type) {
        case "Double":
          if (typeof value === "number") {
            return roundFloatingPointNoise(value);
          }
          break;
        case "Point2d":
        case "Point3d":
          if (typeof value === "object" && !Array.isArray(value) && isPointValue(value)) {
            return roundFloatingPointNoise(value);
          }
          break;
        case "DateTime":
          if (value instanceof Date) {
            return value.toISOString();
          }
          break;
        default:
          if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
            return value;
          }
      }
      throw new Error(`Expected a ${type.type} value.`);
    case "navigation":
      if (!isNavigationValue(value)) {
        throw new Error("Expected a navigation value.");
      }
      return { key: value.key, label: await formatConcatenatedValue({ value: value.label, valueFormatter }) };
    case "array":
      if (!Array.isArray(value)) {
        throw new Error("Expected an array value.");
      }
      return Promise.all(value.map(async (entry) => toCanonicalValue(entry, type.elementType)));
    case "struct":
      if (typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Expected a struct value.");
      }
      return Object.fromEntries(
        await Promise.all(
          Object.entries(value).flatMap(([name, member]) => {
            const memberType = type.members.find((candidate) => candidate.name === name)?.type;
            return memberType ? [toCanonicalValue(member, memberType).then((result) => [name, result] as const)] : [];
          }),
        ),
      );
  }
}

async function createCanonicalValue(item: CapturedNewItem, field: ReadonlyPropertyField): Promise<CanonicalItemValue> {
  if (field.pathFromTarget.length === 0) {
    return toCanonicalValue(item.values[field.id], field.type);
  }
  const relatedGroup = item.related.find(
    (group) => stableStringify(group.path) === stableStringify(field.pathFromTarget),
  );
  const relatedValues = await Promise.all(
    (relatedGroup?.entries ?? []).map(async (entry) => ({
      primaryKeys: [entry.key],
      value: await toCanonicalValue(entry.values[field.id], field.type),
    })),
  );
  return relatedValues.sort((lhs, rhs) =>
    stableStringify(lhs.primaryKeys).localeCompare(stableStringify(rhs.primaryKeys)),
  );
}

async function createCanonicalItem(item: CapturedNewItem, context: NormalizationContext): Promise<CanonicalItem> {
  const { descriptor, fieldMappings } = createCanonicalDescriptor(item.descriptor, context);
  return {
    descriptor,
    primaryKeys: [item.primaryKey],
    values: Object.fromEntries(
      await Promise.all(
        fieldMappings.map(async ({ canonicalKey, sourceFields }) => {
          const applicableFields = sourceFields.filter((field) =>
            field.primaryClassNames.includes(item.primaryKey.className),
          );
          if (applicableFields.length > 1) {
            throw new Error(
              `Expected at most one source field for canonical field '${canonicalKey}' and primary class '${item.primaryKey.className}', found ${applicableFields.length}.`,
            );
          }
          return [
            canonicalKey,
            applicableFields[0] ? await createCanonicalValue(item, applicableFields[0]) : undefined,
          ] as const;
        }),
      ),
    ),
  };
}

async function getRelationshipNames(
  descriptor: ReadonlyContentDescriptor,
  resolve: (field: ReadonlyPropertyField) => Promise<EC.FullClassNameDotNotation[]>,
): Promise<NormalizedRelationshipNames> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(descriptor.fields)
        .filter((entry): entry is [string, ReadonlyPropertyField] => {
          const field = entry[1];
          return !field.hidden && field.kind === "property" && field.pathFromTarget.length > 0;
        })
        .map(async ([id, field]) => [id, await resolve(field)] as const),
    ),
  );
}

export async function createCanonicalCapture(
  capture: NewCapture,
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor,
  schemaContext: SchemaContext,
): Promise<CanonicalCapture> {
  const resolve = await createRelationshipNamesResolver(imodelAccess);
  const descriptors = "descriptor" in capture ? [capture.descriptor] : capture.items.map((item) => item.descriptor);
  const relationshipNames = await Promise.all(
    descriptors.map(async (descriptor) => getRelationshipNames(descriptor, resolve)),
  );
  const constraints = await getRelationshipConstraints(
    imodelAccess,
    new Set(relationshipNames.flatMap((namesByField) => Object.values(namesByField).flat())),
  );
  const inheritedProperties = await getInheritedPropertiesMetadata(descriptors, imodelAccess, schemaContext);
  if ("descriptor" in capture) {
    const { descriptor } = createCanonicalDescriptor(capture.descriptor, {
      relationshipNames: relationshipNames[0],
      constraints,
      inheritedProperties,
    });
    return { descriptor };
  }
  return {
    items: await Promise.all(
      capture.items.map(async (item, index) =>
        createCanonicalItem(item, { relationshipNames: relationshipNames[index], constraints, inheritedProperties }),
      ),
    ),
  };
}
