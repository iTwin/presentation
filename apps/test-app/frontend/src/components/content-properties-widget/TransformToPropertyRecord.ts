/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { PropertyRecord, PropertyValueFormat, StandardTypeNames } from "@itwin/appui-abstract";
import { transformContent } from "@itwin/presentation-content";
import { createDefaultValueFormatter, formatConcatenatedValue, parseFullClassName } from "@itwin/presentation-shared";
import { ELEMENT_LINK_RENDERER, matchPropertyLinks, TEXT_LINKS_RENDERER } from "./ElementLinkValueRenderer";

import type { PropertyDescription, PropertyValue } from "@itwin/appui-abstract";
import type { PropertyCategory, PropertyData } from "@itwin/components-react";
import type {
  CategoryDefinition,
  ContentItem,
  Field,
  PropertyGridEntry,
  ReadonlyContentDescriptor,
} from "@itwin/presentation-content";
import type { DeepReadonly, NavigationValue, PrimitiveValue, Value, ValueDescriptor } from "@itwin/presentation-shared";

/** The category of the content target's own properties. */
const TARGET_CATEGORY = { name: "/default-category/", label: "Selected Item(s)" };
const INITIAL_TARGET_CATEGORY = { name: "/default-category/", label: "Miscellaneous" };
/** The category of elements related to the content target, e.g. through references and links. */
export const RELATED_CATEGORY = { name: "/related-elements/", label: "Relationships" };
export const NAVIGATION_LINK_RENDERER = "content-properties-navigation";

const navigationLabelFormatter = createDefaultValueFormatter();

const labelCollator = new Intl.Collator(undefined, { sensitivity: "base" });

/** Maps content of the selected instances to `PropertyData` for the `PropertyGrid` component. */
export async function createPropertyData(
  content: { descriptor: ReadonlyContentDescriptor; items: ContentItem[] },
  imodelKey: string,
  options?: { initialView?: boolean },
): Promise<PropertyData> {
  const initialView = options?.initialView ?? false;
  const { categories } = content.descriptor;
  const { entries } = transformContent({ ...content, config: { type: "propertyGrid" } });
  const tree = createCategoryTree(categories, initialView ? INITIAL_TARGET_CATEGORY : TARGET_CATEGORY);
  const records: PropertyData["records"] = {};
  for (const entry of entries) {
    if (
      !initialView &&
      entry.kind === "field" &&
      isElementCollection(entry.field.type) &&
      entry.values.every((value) => value === undefined || (Array.isArray(value) && value.length === 0))
    ) {
      continue;
    }
    const category = tree.get(getCategory(entry));
    (records[category.name] ??= []).push(...(await createEntryRecords(entry, categories, imodelKey, initialView)));
  }
  for (const categoryRecords of Object.values(records)) {
    categoryRecords.sort((lhs, rhs) => labelCollator.compare(lhs.property.displayLabel, rhs.property.displayLabel));
  }
  const { items } = content;
  return {
    label: PropertyRecord.fromString(items.length === 1 ? items[0].primaryKey.className : `${items.length} instances`),
    categories: sortCategories(tree.roots),
    records,
  };
}

function sortCategories(categories: PropertyCategory[]): PropertyCategory[] {
  return categories
    .map((category) => ({ ...category, childCategories: sortCategories(category.childCategories ?? []) }))
    .sort((lhs, rhs) => labelCollator.compare(lhs.label, rhs.label));
}

function isElementLink(type: DeepReadonly<ValueDescriptor>): boolean {
  return type.kind === "struct" && type.className === "BisCore.UrlLink";
}

function isUriProperty(type: DeepReadonly<ValueDescriptor>): boolean {
  if (isElementLink(type)) {
    return true;
  }
  if (type.kind === "primitive" && type.type === "String" && type.extendedType) {
    const normalized = type.extendedType.toLowerCase();
    return normalized === "uri" || normalized === "url";
  }
  return false;
}

function isElementCollection(type: DeepReadonly<ValueDescriptor>): boolean {
  return type.kind === "array" && (isElementLink(type.elementType) || type.elementType.kind === "navigation");
}

interface RecordProps {
  name: string;
  label: string;
  type: DeepReadonly<ValueDescriptor>;
  value: DeepReadonly<Value>;
  isReadonly: boolean;
  imodelKey: string;
  initialView: boolean;
  /** Overrides `isReadonly` for members of struct values, by member name. */
  isMemberReadonly?: (memberName: string) => boolean;
  /** Overrides type name of the struct value, or of struct array items, by default taken from the struct class. */
  structTypeName?: string;
}

type CategoryDefinitions = ReadonlyContentDescriptor["categories"];

/** Entries take their category from their field. All fields of a related instances entry share the same category. */
function getCategory(entry: PropertyGridEntry): DeepReadonly<Field["category"]> {
  return entry.kind === "field" ? entry.field.category : entry.fields[0].category;
}

async function createEntryRecords(
  entry: PropertyGridEntry,
  categories: CategoryDefinitions,
  imodelKey: string,
  initialView: boolean,
): Promise<PropertyRecord[]> {
  return Promise.all(
    getEntryRecordProps(entry, categories, initialView).map(async (props) => {
      if (entry.varies) {
        const record = new PropertyRecord(
          { valueFormat: PropertyValueFormat.Primitive },
          createDescription({ ...props, initialView }),
        );
        record.isMerged = true;
        record.isReadonly = props.isReadonly;
        return record;
      }
      return createRecord({ ...props, imodelKey, initialView });
    }),
  );
}

function getEntryRecordProps(
  entry: PropertyGridEntry,
  categories: CategoryDefinitions,
  initialView: boolean,
): Omit<RecordProps, "imodelKey" | "initialView">[] {
  // Unless the entry varies, all items it applies to have equal values, and the rest have no values. So the first
  // available value represents all of them.
  if (entry.kind === "field") {
    const value = entry.values.find((itemValue) => itemValue !== undefined);
    return [
      {
        name: entry.field.id,
        label: entry.field.label,
        type: entry.field.type,
        value,
        isReadonly: !!entry.field.readOnly || (!initialView && isElementCollection(entry.field.type)),
      },
    ];
  }
  if (entry.kind === "deferred-related-instances") {
    return [];
  }
  const { fields } = entry;
  const {
    related: { pathFromTarget },
    category,
  } = fields[0];
  const instances = entry.values.find((itemInstances) => itemInstances.length > 0) ?? [];
  const categoryDefinition = category.type === "category" ? categories[category.id] : undefined;
  if (!categoryDefinition || categoryDefinition.parent) {
    return fields.map((field) => ({
      name: field.id,
      label: field.label,
      type: { kind: "array", elementType: field.type },
      value: instances.map((instance) => instance.getValue(field)),
      isReadonly: !!field.readOnly,
    }));
  }
  // The array and its structs are read-only, while struct members take read-only status from their fields.
  const readonlyFieldIds = new Set(fields.filter((field) => field.readOnly).map((field) => field.id));
  const targetClassName = pathFromTarget[pathFromTarget.length - 1].targetClassName;
  const label = categoryDefinition.label;
  return [
    {
      name: `related(${fields[0].id})`,
      label,
      // Like the legacy property grid, related instance structs are named by their label.
      structTypeName: label,
      type: {
        kind: "array",
        elementType: {
          kind: "struct",
          className: targetClassName,
          members: fields.map((field) => ({ name: field.id, label: field.label, type: field.type })),
        },
      },
      value: instances.map((instance) =>
        Object.fromEntries(fields.map((field) => [field.id, instance.getValue(field)])),
      ),
      isReadonly: true,
      isMemberReadonly: (memberName) => readonlyFieldIds.has(memberName),
    },
  ];
}

async function createRecord(props: RecordProps): Promise<PropertyRecord> {
  const description = createDescription(props);
  if (!props.initialView) {
    if (props.type.kind === "navigation") {
      description.renderer = { name: NAVIGATION_LINK_RENDERER };
    } else if (
      props.type.kind === "primitive" &&
      props.type.type === "String" &&
      !props.type.enumeration &&
      typeof props.value === "string" &&
      matchPropertyLinks(props.value).length > 0
    ) {
      description.renderer = { name: TEXT_LINKS_RENDERER };
    }
  }
  const record = new PropertyRecord(await createValue(props), description);
  if (!props.initialView) {
    Object.assign(record, { imodelKey: props.imodelKey });
    if (props.type.kind === "navigation") {
      record.extendedData = {
        ...record.extendedData,
        targetClassName: props.type.targetClassName,
        ...(props.type.required ? { required: true } : undefined),
      };
    } else if (isUriProperty(props.type)) {
      record.extendedData = { ...record.extendedData, isUri: true };
    }
  }
  record.isReadonly = props.isReadonly;
  return record;
}

async function createValue({
  type,
  value,
  isReadonly,
  isMemberReadonly,
  structTypeName,
  imodelKey,
  initialView,
}: RecordProps): Promise<PropertyValue> {
  // Like the legacy property grid, show missing struct and array values as empty primitive values, rather than structs
  // with empty members or empty arrays.
  if (value === undefined && (type.kind === "struct" || type.kind === "array")) {
    return { valueFormat: PropertyValueFormat.Primitive, value: undefined };
  }
  switch (type.kind) {
    case "struct": {
      const struct = value as DeepReadonly<Record<string, Value>>;
      if (!initialView && isElementLink(type)) {
        const { label, url } = struct;
        if (typeof label !== "string" || typeof url !== "string") {
          throw new Error("Expected an element link with a label and URL.");
        }
        return { valueFormat: PropertyValueFormat.Primitive, value: url, displayValue: label };
      }
      const members = await Promise.all(
        type.members.map(async (member) => {
          const record = await createRecord({
            ...member,
            value: struct[member.name],
            isReadonly: isMemberReadonly?.(member.name) ?? isReadonly,
            imodelKey,
            initialView,
          });
          return [member.name, record] as const;
        }),
      );
      return { valueFormat: PropertyValueFormat.Struct, members: Object.fromEntries(members) };
    }
    case "array": {
      const elements = value as Array<DeepReadonly<Value>>;
      const items = await Promise.all(
        elements.map(async (element, index) =>
          createRecord({
            name: `[${index}]`,
            label: `[${index}]`,
            type: type.elementType,
            value: element,
            isReadonly,
            isMemberReadonly,
            structTypeName,
            imodelKey,
            initialView,
          }),
        ),
      );
      return {
        valueFormat: PropertyValueFormat.Array,
        items,
        itemsTypeName: getTypeName(type.elementType, structTypeName),
      };
    }
    case "navigation": {
      const navigation = value as NavigationValue | undefined;
      return {
        valueFormat: PropertyValueFormat.Primitive,
        value: navigation?.key,
        displayValue: navigation
          ? await formatConcatenatedValue({ value: navigation.label, valueFormatter: navigationLabelFormatter })
          : "",
      };
    }
    case "primitive":
      return { valueFormat: PropertyValueFormat.Primitive, value: value as PrimitiveValue | undefined };
  }
}

function createDescription({
  name,
  label,
  type,
  structTypeName,
  initialView,
}: Omit<RecordProps, "value" | "imodelKey">): PropertyDescription {
  const typename = !initialView && isUriProperty(type) ? StandardTypeNames.String : getTypeName(type, structTypeName);
  const description: PropertyDescription = { name, displayLabel: label, typename };
  if (!initialView && isElementLink(type)) {
    description.renderer = { name: ELEMENT_LINK_RENDERER };
  }
  if (type.kind === "primitive") {
    description.kindOfQuantityName = type.kindOfQuantity;
    if (type.enumeration) {
      description.enum = {
        choices: type.enumeration.enumerators.map(({ label: enumeratorLabel, value }) => ({
          label: enumeratorLabel,
          value,
        })),
        isStrict: type.enumeration.isStrict,
      };
    }
  }
  return description;
}

/**
 * Names types the same way the legacy property grid does: primitives by their extended type name when set, structs by
 * their class name without the schema, and arrays by their element type name with a `[]` suffix.
 */
function getTypeName(type: DeepReadonly<ValueDescriptor>, structTypeName?: string): string {
  switch (type.kind) {
    case "struct":
      return structTypeName ?? parseFullClassName(type.className).className;
    case "array":
      return `${getTypeName(type.elementType, structTypeName)}[]`;
    case "navigation":
      return StandardTypeNames.Navigation;
    case "primitive":
      if (type.enumeration) {
        return StandardTypeNames.Enum;
      }
      if (type.extendedType) {
        return type.extendedType;
      }
      switch (type.type) {
        case "Boolean":
          return StandardTypeNames.Boolean;
        case "DateTime":
          return StandardTypeNames.DateTime;
        case "Double":
          return StandardTypeNames.Double;
        case "Integer":
          return StandardTypeNames.Int;
        case "Long":
          return "long";
        case "Point2d":
          return StandardTypeNames.Point2d;
        case "Point3d":
          return StandardTypeNames.Point3d;
        case "Id":
        case "String":
          return StandardTypeNames.String;
      }
  }
}

/**
 * Creates property categories on demand, so that only categories with records (and their ancestors) end up in the
 * tree. The content target's category and top-level categories are roots. References to unknown categories fall back
 * to the content target's category.
 */
function createCategoryTree(
  definitions: Partial<CategoryDefinitions>,
  targetCategory: { name: string; label: string },
) {
  const roots: PropertyCategory[] = [];
  const created = new Map<string, PropertyCategory>();
  function getOrCreate(props: {
    name: string;
    label: string;
    parent: DeepReadonly<CategoryDefinition["parent"]>;
  }): PropertyCategory {
    let category = created.get(props.name);
    if (!category) {
      category = { name: props.name, label: props.label, expand: true, childCategories: [] };
      created.set(props.name, category);
      (props.parent ? get(props.parent).childCategories! : roots).push(category);
    }
    return category;
  }
  function get(reference: DeepReadonly<Field["category"]>): PropertyCategory {
    const definition = reference.type === "category" ? definitions[reference.id] : undefined;
    return definition
      ? getOrCreate({ name: definition.id, label: definition.label, parent: definition.parent })
      : getOrCreate({ ...targetCategory, parent: undefined });
  }
  return { roots, get };
}
