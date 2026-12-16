/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { IModelApp } from "@itwin/core-frontend";
import { transformContent } from "@itwin/presentation-content";
import { createDefaultValueFormatter, formatConcatenatedValue, parseFullClassName } from "@itwin/presentation-shared";

import type { IModelConnection } from "@itwin/core-frontend";
import type {
  CategoryDefinition,
  ContentItem,
  Field,
  PropertyGridEntry,
  ReadonlyContentDescriptor,
} from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type { DeepReadonly, NavigationValue, PrimitiveValue, Value, ValueDescriptor } from "@itwin/presentation-shared";
import type {
  ElementRecord,
  ElementSummary,
  IModelInfo,
  PropertyCategory,
  PropertyItem,
  PropertyValue,
  StructField,
} from "./model/types";

const TARGET_CATEGORY = { id: "/default-category/", title: "Miscellaneous" };
const navigationLabelFormatter = createDefaultValueFormatter();
const labelCollator = new Intl.Collator(undefined, { sensitivity: "base" });

function makeScopedElementId(imodelKey: string, instanceId: string): string {
  return `${imodelKey}::${instanceId}`;
}

export function createV2IModelInfo(imodel: IModelConnection, key: string, isPrimary: boolean): IModelInfo {
  return {
    id: key,
    name: imodel.name || key,
    discipline: isPrimary ? "Primary" : "Linked",
    role: isPrimary ? "primary" : "linked",
  };
}

export interface NavigationTargetInfo {
  readonly imodelKey: string;
  readonly className: string;
  readonly instanceId: string;
}

/**
 * Adapts `@itwin/presentation-content` output for one iModel into v2 `ElementRecord[]`.
 */
export async function adaptContentToV2Elements(props: {
  content: Content;
  imodelInfo: IModelInfo;
  ancestorsByInstanceId?: Map<string, ElementSummary[]>;
  collectedRefTargets?: Map<string, NavigationTargetInfo>;
}): Promise<ElementRecord[]> {
  const { content, imodelInfo, ancestorsByInstanceId, collectedRefTargets } = props;
  const { descriptor, items } = content;
  return Promise.all(
    items.map(async (item) =>
      adaptSingleContentItem({
        descriptor,
        item,
        imodelInfo,
        ancestors: ancestorsByInstanceId?.get(item.primaryKey.id) ?? [],
        collectedRefTargets,
      }),
    ),
  );
}

async function adaptSingleContentItem(props: {
  descriptor: ReadonlyContentDescriptor;
  item: ContentItem;
  imodelInfo: IModelInfo;
  ancestors: ElementSummary[];
  collectedRefTargets?: Map<string, NavigationTargetInfo>;
}): Promise<ElementRecord> {
  const { descriptor, item, imodelInfo, ancestors, collectedRefTargets } = props;
  const { entries } = transformContent({ descriptor, items: [item], config: { type: "propertyGrid" } });
  const tree = createCategoryTree(descriptor.categories);

  for (const entry of entries) {
    const category = tree.get(getEntryCategory(entry));
    const converted = await adaptEntry(entry, descriptor.categories, imodelInfo.id, collectedRefTargets);
    category.properties.push(...converted);
  }

  const shortClass = parseFullClassName(item.primaryKey.className).className;
  const label = extractElementLabel(item, shortClass);
  const id = makeScopedElementId(imodelInfo.id, item.primaryKey.id);
  collectedRefTargets?.set(id, {
    imodelKey: imodelInfo.id,
    className: item.primaryKey.className,
    instanceId: item.primaryKey.id,
  });

  return { id, label, className: shortClass, iModel: imodelInfo, ancestors, categories: sortCategories(tree.roots) };
}

function extractElementLabel(item: ContentItem, fallbackClass: string): string {
  let userLabel: string | undefined;
  let codeValue: string | undefined;
  for (const field of Object.values(item.descriptor.fields)) {
    if (field.kind !== "property") {
      continue;
    }
    const val = item.getValue(field);
    if (typeof val !== "string" || !val.trim()) {
      continue;
    }
    if (field.label === "User Label" && !userLabel) {
      userLabel = val.trim();
    } else if (field.label === "Code" && !codeValue) {
      codeValue = val.trim();
    }
  }
  return userLabel ?? codeValue ?? fallbackClass;
}

function getEntryCategory(entry: PropertyGridEntry): DeepReadonly<Field["category"]> {
  return entry.kind === "field" ? entry.field.category : entry.fields[0].category;
}

async function adaptEntry(
  entry: PropertyGridEntry,
  categories: ReadonlyContentDescriptor["categories"],
  imodelKey: string,
  collectedRefTargets?: Map<string, NavigationTargetInfo>,
): Promise<PropertyItem[]> {
  if (entry.kind === "field") {
    const rawValue = entry.values.find((v) => v !== undefined);
    const value = await adaptValue(entry.field.type, rawValue, entry.field.label, imodelKey, collectedRefTargets);
    return [{ id: entry.field.id, label: entry.field.label, value }];
  }

  const { fields } = entry;
  const instances = entry.values.find((arr) => arr.length > 0) ?? [];
  const categoryRef = fields[0].category;
  const categoryDef = categoryRef.type === "category" ? categories[categoryRef.id] : undefined;

  if (!categoryDef || categoryDef.parent) {
    return Promise.all(
      fields.map(async (field): Promise<PropertyItem> => {
        if (instances.length === 0) {
          return { id: field.id, label: field.label, value: { kind: "empty" } };
        }
        if (instances.length === 1) {
          const val = await adaptValue(
            field.type,
            instances[0].getValue(field),
            field.label,
            imodelKey,
            collectedRefTargets,
          );
          return { id: field.id, label: field.label, value: val };
        }
        const items = await Promise.all(
          instances.map(async (inst) =>
            adaptValue(field.type, inst.getValue(field), field.label, imodelKey, collectedRefTargets),
          ),
        );
        return { id: field.id, label: field.label, value: { kind: "array", items } };
      }),
    );
  }

  if (instances.length === 0) {
    return [{ id: `related(${fields[0].id})`, label: categoryDef.label, value: { kind: "empty" } }];
  }

  const structItems = await Promise.all(
    instances.map(async (inst): Promise<PropertyValue> => {
      const structFields = await Promise.all(
        fields.map(async (field): Promise<StructField> => ({
          id: field.id,
          label: field.label,
          value: await adaptValue(field.type, inst.getValue(field), field.label, imodelKey, collectedRefTargets),
        })),
      );
      return { kind: "struct", summary: summarizeStruct(structFields), fields: structFields };
    }),
  );

  return [
    {
      id: `related(${fields[0].id})`,
      label: categoryDef.label,
      value: structItems.length === 1 ? structItems[0] : { kind: "array", items: structItems },
    },
  ];
}

async function adaptValue(
  type: DeepReadonly<ValueDescriptor>,
  rawValue: DeepReadonly<Value>,
  fieldLabel: string,
  imodelKey: string,
  collectedRefTargets?: Map<string, NavigationTargetInfo>,
): Promise<PropertyValue> {
  if (rawValue === undefined) {
    return { kind: "empty" };
  }

  switch (type.kind) {
    case "struct": {
      const obj = rawValue as DeepReadonly<Record<string, Value>>;
      const fields = await Promise.all(
        type.members.map(async (member): Promise<StructField> => ({
          id: member.name,
          label: member.label,
          value: await adaptValue(member.type, obj[member.name], member.label, imodelKey, collectedRefTargets),
        })),
      );
      return { kind: "struct", summary: summarizeStruct(fields), fields };
    }
    case "array": {
      const elements = rawValue as Array<DeepReadonly<Value>>;
      if (elements.length === 0) {
        return { kind: "empty" };
      }
      const items = await Promise.all(
        elements.map(async (el, idx) => adaptValue(type.elementType, el, `[${idx}]`, imodelKey, collectedRefTargets)),
      );
      return { kind: "array", items };
    }
    case "navigation": {
      const nav = rawValue as NavigationValue;
      const formatted = await formatConcatenatedValue({ value: nav.label, valueFormatter: navigationLabelFormatter });
      const targetId = makeScopedElementId(imodelKey, nav.key.id);
      collectedRefTargets?.set(targetId, { imodelKey, className: nav.key.className, instanceId: nav.key.id });
      return {
        kind: "elementRef",
        targetId,
        label: formatted || nav.key.id,
        refKind: inferRefKind(nav.key.className, fieldLabel),
      };
    }
    case "primitive": {
      const prim = rawValue as PrimitiveValue;
      if (type.enumeration) {
        const match = type.enumeration.enumerators.find((e) => e.value === prim);
        return { kind: "enum", label: match ? match.label : primitiveToString(prim) };
      }
      switch (type.type) {
        case "Boolean":
          return { kind: "boolean", value: Boolean(prim) };
        case "DateTime": {
          const iso = prim instanceof Date ? prim.toISOString() : primitiveToString(prim);
          const parsed = new Date(iso);
          return { kind: "date", iso, formatted: Number.isNaN(parsed.getTime()) ? iso : parsed.toLocaleDateString() };
        }
        case "Double": {
          const num = Number(prim);
          if (type.kindOfQuantity) {
            return formatQuantity(num, type.kindOfQuantity);
          }
          return {
            kind: "number",
            value: num,
            formatted: Number.isInteger(num) ? String(num) : Number(num.toFixed(4)).toString(),
          };
        }
        case "Integer":
        case "Long": {
          const num = Number(prim);
          return { kind: "number", value: num, formatted: String(num) };
        }
        case "Point2d":
        case "Point3d":
          return { kind: "text", value: formatPoint(prim), mono: true };
        case "Id":
        case "String": {
          const str = primitiveToString(prim);
          if (!str.length) {
            return { kind: "empty" };
          }
          if (/^(https?|pw):\/\//i.test(str.trim())) {
            return { kind: "url", href: str.trim(), label: str.trim() };
          }
          return {
            kind: "text",
            value: str,
            multiline: str.includes("\n") || str.length > 72,
            mono: type.type === "Id",
          };
        }
      }
    }
  }
}

function formatQuantity(num: number, kindOfQuantity: string): PropertyValue {
  const numStr = Number.isInteger(num) ? String(num) : Number(num.toFixed(3)).toString();
  try {
    const isMetric = IModelApp.quantityFormatter.activeUnitSystem === "metric";
    let unit = "";
    if (/area/i.test(kindOfQuantity)) {
      unit = isMetric ? "m²" : "ft²";
    } else if (/volume/i.test(kindOfQuantity)) {
      unit = isMetric ? "m³" : "ft³";
    } else if (/angle|slope/i.test(kindOfQuantity)) {
      unit = "°";
    } else if (/mass|weight/i.test(kindOfQuantity)) {
      unit = isMetric ? "kg" : "lb";
    } else if (/length|distance|coord|elevation|height|width|thickness/i.test(kindOfQuantity)) {
      unit = isMetric ? "m" : "ft";
    } else {
      unit = kindOfQuantity.split(/[.:]/).pop() ?? "";
    }
    return { kind: "quantity", value: num, unit, formatted: unit ? `${numStr} ${unit}` : numStr };
  } catch {
    return { kind: "number", value: num, formatted: numStr };
  }
}

function summarizeStruct(fields: readonly StructField[]): string {
  const nonEmpty = fields.filter((f) => f.value.kind !== "empty");
  if (nonEmpty.length === 0) {
    return `${fields.length} fields (empty)`;
  }
  const preview = nonEmpty
    .slice(0, 2)
    .map((f) => `${f.label}: ${shortValueText(f.value)}`)
    .join(" · ");
  return nonEmpty.length > 2 ? `${preview} (+${nonEmpty.length - 2})` : preview;
}

function shortValueText(value: PropertyValue): string {
  switch (value.kind) {
    case "empty":
      return "—";
    case "text":
      return value.value;
    case "number":
    case "quantity":
    case "date":
      return value.formatted;
    case "boolean":
      return value.value ? "Yes" : "No";
    case "enum":
    case "url":
    case "elementRef":
      return value.label;
    case "struct":
      return value.summary;
    case "array":
      return `${value.items.length} items`;
  }
}

function primitiveToString(value: PrimitiveValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return formatPoint(value);
}

function formatPoint(value: PrimitiveValue): string {
  if (typeof value === "object" && "x" in value && "y" in value) {
    const coords = "z" in value ? [value.x, value.y, value.z] : [value.x, value.y];
    return `(${coords.map((n) => Number(n.toFixed(3))).join(", ")})`;
  }
  return JSON.stringify(value);
}

function inferRefKind(className: string, fieldLabel: string): "category" | "model" | "material" | "element" {
  const text = `${className} ${fieldLabel}`.toLowerCase();
  if (text.includes("category")) {
    return "category";
  }
  if (text.includes("model")) {
    return "model";
  }
  if (text.includes("material")) {
    return "material";
  }
  return "element";
}

interface MutableCategory {
  id: string;
  title: string;
  defaultOpen: boolean;
  properties: PropertyItem[];
  subcategories: MutableCategory[];
}

function createCategoryTree(definitions: Partial<ReadonlyContentDescriptor["categories"]>) {
  const roots: MutableCategory[] = [];
  const created = new Map<string, MutableCategory>();

  function getOrCreate(props: {
    id: string;
    title: string;
    parent: DeepReadonly<CategoryDefinition["parent"]>;
  }): MutableCategory {
    let category = created.get(props.id);
    if (!category) {
      category = { id: props.id, title: props.title, defaultOpen: true, properties: [], subcategories: [] };
      created.set(props.id, category);
      (props.parent ? get(props.parent).subcategories : roots).push(category);
    }
    return category;
  }

  function get(reference: DeepReadonly<Field["category"]>): MutableCategory {
    const definition = reference.type === "category" ? definitions[reference.id] : undefined;
    return definition
      ? getOrCreate({ id: definition.id, title: definition.label, parent: definition.parent })
      : getOrCreate({ ...TARGET_CATEGORY, parent: undefined });
  }

  return { roots, get };
}

function sortCategories(categories: MutableCategory[]): PropertyCategory[] {
  return categories
    .map((category) => ({
      id: category.id,
      title: category.title,
      defaultOpen: category.defaultOpen,
      properties: [...category.properties].sort((a, b) => labelCollator.compare(a.label, b.label)),
      subcategories: category.subcategories.length ? sortCategories(category.subcategories) : undefined,
    }))
    .sort((a, b) => labelCollator.compare(a.title, b.title));
}
