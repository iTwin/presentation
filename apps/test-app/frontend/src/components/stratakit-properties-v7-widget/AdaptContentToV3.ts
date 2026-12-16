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
  AncestorRef,
  CategoryIconKey,
  ElementRecord,
  IModelSource,
  PropertyCategory,
  PropertyItem,
  PropertyValue,
  StructField,
} from "./model/types";

export interface NavigationTargetInfo {
  readonly imodelKey: string;
  readonly className: string;
  readonly instanceId: string;
}

function makeScopedElementId(imodelKey: string, instanceId: string): string {
  return `${imodelKey}::${instanceId}`;
}

const TARGET_CATEGORY = { id: "/default-category/", title: "General" };
const navigationLabelFormatter = createDefaultValueFormatter();
const labelCollator = new Intl.Collator(undefined, { sensitivity: "base" });

export function createV3IModelSource(imodel: IModelConnection, key: string, isPrimary: boolean): IModelSource {
  const rawName = imodel.name || key;
  const cleaned = rawName.replace(/\.bim$/i, "").replace(/^[SML]\s*-\s*Bentley\s*-\s*/i, "");
  const shortName = cleaned.length > 22 ? `${cleaned.slice(0, 20)}…` : cleaned;
  return {
    id: key,
    name: rawName,
    shortName,
    role: isPrimary ? "primary" : "linked",
    discipline: isPrimary ? "Primary" : "Linked",
  };
}

/**
 * Adapts `@itwin/presentation-content` output for one iModel into v3 `ElementRecord[]`.
 */
export async function adaptContentToV3Elements(props: {
  content: Content;
  imodelSource: IModelSource;
  ancestorsByInstanceId?: Map<string, AncestorRef[]>;
  collectedRefTargets?: Map<string, NavigationTargetInfo>;
}): Promise<ElementRecord[]> {
  const { content, imodelSource, ancestorsByInstanceId, collectedRefTargets } = props;
  const { descriptor, items } = content;
  return Promise.all(
    items.map(async (item) =>
      adaptSingleContentItem({
        descriptor,
        item,
        imodelSource,
        ancestors: ancestorsByInstanceId?.get(item.primaryKey.id) ?? [],
        collectedRefTargets,
      }),
    ),
  );
}

async function adaptSingleContentItem(props: {
  descriptor: ReadonlyContentDescriptor;
  item: ContentItem;
  imodelSource: IModelSource;
  ancestors: AncestorRef[];
  collectedRefTargets?: Map<string, NavigationTargetInfo>;
}): Promise<ElementRecord> {
  const { descriptor, item, imodelSource, ancestors, collectedRefTargets } = props;
  const { entries } = transformContent({ descriptor, items: [item], config: { type: "propertyGrid" } });
  const tree = createCategoryTree(descriptor.categories);

  for (const entry of entries) {
    const category = tree.get(getEntryCategory(entry));
    const converted = await adaptEntry(entry, descriptor.categories, imodelSource.id, collectedRefTargets);
    category.properties.push(...converted);
  }

  const shortClass = parseFullClassName(item.primaryKey.className).className;
  const { label, code } = extractElementIdentity(item, shortClass);
  const id = makeScopedElementId(imodelSource.id, item.primaryKey.id);
  collectedRefTargets?.set(id, {
    imodelKey: imodelSource.id,
    className: item.primaryKey.className,
    instanceId: item.primaryKey.id,
  });

  return {
    id,
    label,
    className: shortClass,
    code,
    iModelId: imodelSource.id,
    ancestors,
    categories: flattenTargetRootCategories(tree.roots),
  };
}

function extractElementIdentity(item: ContentItem, fallbackClass: string): { label: string; code: string } {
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
  return { label: userLabel ?? codeValue ?? fallbackClass, code: codeValue ?? item.primaryKey.id };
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
    const value = await adaptValue(entry.field.type, rawValue, imodelKey, collectedRefTargets);
    return [{ key: entry.field.id, label: entry.field.label, value }];
  }

  const { fields } = entry;
  const instances = entry.values.find((arr) => arr.length > 0) ?? [];
  const categoryRef = fields[0].category;
  const categoryDef = categoryRef.type === "category" ? categories[categoryRef.id] : undefined;

  if (!categoryDef || categoryDef.parent) {
    return Promise.all(
      fields.map(async (field): Promise<PropertyItem> => {
        if (instances.length === 0) {
          return { key: field.id, label: field.label, value: { kind: "empty" } };
        }
        if (instances.length === 1) {
          const val = await adaptValue(field.type, instances[0].getValue(field), imodelKey, collectedRefTargets);
          return { key: field.id, label: field.label, value: val };
        }
        const items = await Promise.all(
          instances.map(async (inst) => adaptValue(field.type, inst.getValue(field), imodelKey, collectedRefTargets)),
        );
        return { key: field.id, label: field.label, value: { kind: "array", items } };
      }),
    );
  }

  if (instances.length === 0) {
    return [{ key: `related(${fields[0].id})`, label: categoryDef.label, value: { kind: "empty" } }];
  }

  const structItems = await Promise.all(
    instances.map(async (inst): Promise<PropertyValue> => {
      const structFields = await Promise.all(
        fields.map(async (field): Promise<StructField> => ({
          key: field.id,
          label: field.label,
          value: await adaptValue(field.type, inst.getValue(field), imodelKey, collectedRefTargets),
        })),
      );
      return { kind: "struct", fields: structFields };
    }),
  );

  return [
    {
      key: `related(${fields[0].id})`,
      label: categoryDef.label,
      value: structItems.length === 1 ? structItems[0] : { kind: "array", items: structItems },
    },
  ];
}

async function adaptValue(
  type: DeepReadonly<ValueDescriptor>,
  rawValue: DeepReadonly<Value>,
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
          key: member.name,
          label: member.label,
          value: await adaptValue(member.type, obj[member.name], imodelKey, collectedRefTargets),
        })),
      );
      return { kind: "struct", fields };
    }
    case "array": {
      const elements = rawValue as Array<DeepReadonly<Value>>;
      if (elements.length === 0) {
        return { kind: "empty" };
      }
      const items = await Promise.all(
        elements.map(async (el) => adaptValue(type.elementType, el, imodelKey, collectedRefTargets)),
      );
      return { kind: "array", items };
    }
    case "navigation": {
      const nav = rawValue as NavigationValue;
      const formatted = await formatConcatenatedValue({ value: nav.label, valueFormatter: navigationLabelFormatter });
      const targetElementId = makeScopedElementId(imodelKey, nav.key.id);
      collectedRefTargets?.set(targetElementId, { imodelKey, className: nav.key.className, instanceId: nav.key.id });
      return {
        kind: "navigation",
        targetElementId,
        targetLabel: formatted || nav.key.id,
        targetClass: parseFullClassName(nav.key.className).className,
        targetIModelId: imodelKey,
      };
    }
    case "primitive": {
      const prim = rawValue as PrimitiveValue;
      if (type.enumeration) {
        const match = type.enumeration.enumerators.find((e) => e.value === prim);
        return { kind: "string", value: match ? match.label : primitiveToString(prim) };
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
          return { kind: "number", value: Number.isInteger(num) ? num : Number(num.toFixed(4)) };
        }
        case "Integer":
        case "Long": {
          const num = Number(prim);
          return { kind: "number", value: num };
        }
        case "Point3d": {
          if (typeof prim === "object" && "x" in prim && "y" in prim && "z" in prim) {
            return { kind: "point3d", x: prim.x, y: prim.y, z: prim.z, unit: getLengthUnit() };
          }
          return { kind: "string", value: formatPoint(prim) };
        }
        case "Point2d":
          return { kind: "string", value: formatPoint(prim) };
        case "Id":
        case "String": {
          const str = primitiveToString(prim);
          if (!str.length) {
            return { kind: "empty" };
          }
          if (/^(https?|pw):\/\//i.test(str.trim())) {
            return { kind: "url", href: str.trim(), label: str.trim() };
          }
          return { kind: "string", value: str, multiline: str.includes("\n") || str.length > 72 };
        }
      }
    }
  }
}

function getLengthUnit(): string {
  try {
    return IModelApp.quantityFormatter.activeUnitSystem === "metric" ? "m" : "ft";
  } catch {
    return "m";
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
    return { kind: "quantity", rawValue: num, unit, formatted: unit ? `${numStr} ${unit}` : numStr };
  } catch {
    return { kind: "number", value: num };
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

function inferCategoryIcon(label: string): CategoryIconKey | undefined {
  const lower = label.toLowerCase();
  if (/general|selected|identity|common|misc/.test(lower)) {
    return "general";
  }
  if (/geom|placement|extent|dimension|size|transform/.test(lower)) {
    return "geometry";
  }
  if (/physical|material|struct|thermal|acoustic|fire/.test(lower)) {
    return "physical";
  }
  if (/class|categor|type|ifc|uniclass|omniclass/.test(lower)) {
    return "classification";
  }
  if (/link|external|reference|federat/.test(lower)) {
    return "linked";
  }
  if (/spatial|location|coord|site|building|level|floor/.test(lower)) {
    return "spatial";
  }
  if (/system|mep|hvac|electr|plumb|pipe|duct|equip/.test(lower)) {
    return "systems";
  }
  if (/meta|document|bim|aspect|provenance|audit/.test(lower)) {
    return "metadata";
  }
  return undefined;
}

interface MutableCategory {
  id: string;
  label: string;
  icon?: CategoryIconKey;
  properties: PropertyItem[];
  subcategories: MutableCategory[];
}

function createCategoryTree(definitions: Partial<ReadonlyContentDescriptor["categories"]>) {
  const roots: MutableCategory[] = [];
  const created = new Map<string, MutableCategory>();

  function getOrCreate(props: {
    id: string;
    label: string;
    parent: DeepReadonly<CategoryDefinition["parent"]>;
  }): MutableCategory {
    let category = created.get(props.id);
    if (!category) {
      category = {
        id: props.id,
        label: props.label,
        icon: inferCategoryIcon(props.label),
        properties: [],
        subcategories: [],
      };
      created.set(props.id, category);
      (props.parent ? get(props.parent).subcategories : roots).push(category);
    }
    return category;
  }

  function get(reference: DeepReadonly<Field["category"]>): MutableCategory {
    const definition = reference.type === "category" ? definitions[reference.id] : undefined;
    return definition
      ? getOrCreate({ id: definition.id, label: definition.label, parent: definition.parent })
      : getOrCreate({ id: TARGET_CATEGORY.id, label: TARGET_CATEGORY.title, parent: undefined });
  }

  return { roots, get };
}

/**
 * `@itwin/presentation-content` nests all target-class schema categories under a single default target root category.
 * Promote that root's direct subcategories to top-level categories so v3's Category Index exposes real engineering
 * categories (`General`, `Door`, `Classification`, `Geometry`, etc.) instead of collapsing everything under one root.
 */
function flattenTargetRootCategories(roots: MutableCategory[]): PropertyCategory[] {
  const promoted: MutableCategory[] = [];
  let generalRoot: MutableCategory | undefined;

  for (const root of roots) {
    if (root.id === TARGET_CATEGORY.id) {
      if (root.properties.length > 0) {
        generalRoot = { ...root, subcategories: [] };
      }
      promoted.push(...root.subcategories);
    } else {
      promoted.push(root);
    }
  }

  const sortedRest = sortCategories(promoted);
  if (!generalRoot) {
    return sortedRest;
  }
  return [
    {
      id: generalRoot.id,
      label: generalRoot.label,
      icon: generalRoot.icon ?? "general",
      properties: [...generalRoot.properties].sort((a, b) => labelCollator.compare(a.label, b.label)),
    },
    ...sortedRest,
  ];
}

function sortCategories(categories: MutableCategory[]): PropertyCategory[] {
  return categories
    .map((category) => ({
      id: category.id,
      label: category.label,
      icon: category.icon,
      properties: [...category.properties].sort((a, b) => labelCollator.compare(a.label, b.label)),
      subcategories: category.subcategories.length ? sortCategories(category.subcategories) : undefined,
    }))
    .sort((a, b) => labelCollator.compare(a.label, b.label));
}
