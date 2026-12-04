/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { ECClass } from "@itwin/ecschema-metadata";
import { getClass } from "@itwin/presentation-shared";

import type { SchemaContext } from "@itwin/ecschema-metadata";
import type { ReadonlyContentDescriptor, ReadonlyPropertyField } from "@itwin/presentation-content";
import type { EC, ECSchemaProvider } from "@itwin/presentation-shared";

type NewFieldType = ReadonlyContentDescriptor["fields"][string]["type"];

export interface InheritedPropertyMetadata {
  categoryLabel?: string;
  kindOfQuantity?: string;
  hidden: boolean;
}

/** Metadata resolved through the property's class hierarchy, keyed by `getPropertyKey`. */
export type InheritedPropertiesMetadata = Record<string, InheritedPropertyMetadata | undefined>;

export function getPropertyKey(field: ReadonlyPropertyField) {
  return `${field.propertyClassName}#${field.propertyName}`;
}

/** Matches native `ECProperty` semantics, where the nearest `HiddenProperty` attribute in the hierarchy wins. */
async function isPropertyHidden(schemaContext: SchemaContext, field: ReadonlyPropertyField): Promise<boolean> {
  const ecClass = await schemaContext.getSchemaItem(field.propertyClassName, ECClass);
  const property = await ecClass?.getProperty(field.propertyName);
  const attribute = (await property?.getCustomAttributes())?.get("CoreCustomAttributes.HiddenProperty");
  return attribute !== undefined && attribute.Show !== true;
}

/**
 * TODO: Workaround for https://github.com/iTwin/itwinjs-core/issues/9801: `SchemaView` doesn't inherit a property's
 * category, kind of quantity or hidden flag from its base properties, while native `ECProperty` does.
 * Remove once that is fixed.
 */
export async function getInheritedPropertiesMetadata(
  descriptors: ReadonlyContentDescriptor[],
  imodelAccess: ECSchemaProvider,
  schemaContext: SchemaContext,
): Promise<InheritedPropertiesMetadata> {
  const fields = new Map<string, ReadonlyPropertyField>();
  for (const descriptor of descriptors) {
    for (const field of Object.values(descriptor.fields)) {
      if (field.kind === "property" && !field.hidden) {
        fields.set(getPropertyKey(field), field);
      }
    }
  }
  // Sequential on purpose: concurrent `SchemaContext` misses each re-serialize the whole schema natively and exhaust the heap.
  const result: InheritedPropertiesMetadata = {};
  for (const [key, field] of fields) {
    const property = (await getClass(imodelAccess, field.propertyClassName)).getProperty(field.propertyName);
    if (!property) {
      continue;
    }
    const metadata: InheritedPropertyMetadata = { hidden: await isPropertyHidden(schemaContext, field) };
    let currentClass: EC.Class | undefined = property.class;
    while (currentClass) {
      const classProperty = currentClass.getProperty(field.propertyName);
      if (classProperty) {
        if (metadata.categoryLabel === undefined && classProperty.category) {
          metadata.categoryLabel = classProperty.category.label ?? classProperty.category.name;
        }
        metadata.kindOfQuantity ??= classProperty.kindOfQuantity?.fullName;
      }
      currentClass = currentClass.baseClass;
    }
    result[key] = metadata;
  }
  return result;
}

/**
 * Sets the inherited kind of quantity on a primitive type, or on the primitive item type of an array type, unless the
 * type has its own. Struct members keep their types, as their kinds of quantity come from their own properties.
 */
export function withInheritedKindOfQuantity(type: NewFieldType, kindOfQuantity: string | undefined): NewFieldType {
  if (kindOfQuantity === undefined) {
    return type;
  }
  switch (type.kind) {
    case "primitive":
      // Unlike legacy, descriptors only allow kinds of quantity on numeric types, e.g. not on points.
      return type.kindOfQuantity !== undefined ? type : ({ ...type, kindOfQuantity } as NewFieldType);
    case "array":
      return { ...type, elementType: withInheritedKindOfQuantity(type.elementType, kindOfQuantity) };
    default:
      return type;
  }
}
