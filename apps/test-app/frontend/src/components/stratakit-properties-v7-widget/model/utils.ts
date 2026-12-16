/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import type {
  ElementPropertyEntry,
  ElementRecord,
  IModelSource,
  MergedCategory,
  MergedProperty,
  PropertyCategory,
  PropertyValue,
} from "./types";

const UNKNOWN_IMODEL: IModelSource = { id: "unknown", name: "Unknown iModel", shortName: "Unknown", role: "primary" };

export function getIModel(iModels: Record<string, IModelSource>, iModelId: string): IModelSource {
  return iModels[iModelId] ?? { ...UNKNOWN_IMODEL, id: iModelId, name: iModelId };
}

export function isPropertyValueEmpty(value: PropertyValue): boolean {
  switch (value.kind) {
    case "empty":
      return true;
    case "string":
      return value.value.trim().length === 0;
    case "array":
      return value.items.length === 0;
    case "struct":
      return value.fields.length === 0 || value.fields.every((f) => isPropertyValueEmpty(f.value));
    default:
      return false;
  }
}

export function formatCoord(n: number): string {
  return Number.isInteger(n)
    ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

export function formatDateValue(iso: string, formatted?: string): string {
  if (formatted) {
    return formatted;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export function serializePropertyValue(value: PropertyValue): string {
  switch (value.kind) {
    case "empty":
      return "";
    case "string":
      return value.value;
    case "quantity":
      return value.formatted;
    case "number":
      return value.unit ? `${value.value.toLocaleString("en-US")} ${value.unit}` : value.value.toLocaleString("en-US");
    case "point3d": {
      const unitSuffix = value.unit ? ` ${value.unit}` : "";
      return `X: ${formatCoord(value.x)}, Y: ${formatCoord(value.y)}, Z: ${formatCoord(value.z)}${unitSuffix}`;
    }
    case "boolean":
      return value.value ? (value.trueLabel ?? "Yes") : (value.falseLabel ?? "No");
    case "date":
      return formatDateValue(value.iso, value.formatted);
    case "url":
      return value.href;
    case "navigation":
      return value.targetLabel;
    case "struct":
      return value.fields.map((f) => `${f.label}: ${serializePropertyValue(f.value) || "—"}`).join("; ");
    case "array":
      return value.items.map((item) => serializePropertyValue(item)).join(", ");
  }
}

export function arePropertyValuesEqual(a: PropertyValue, b: PropertyValue): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case "empty":
      return true;
    case "string":
      return b.kind === "string" && a.value === b.value;
    case "quantity":
      return b.kind === "quantity" && a.formatted === b.formatted && a.unit === b.unit;
    case "number":
      return b.kind === "number" && a.value === b.value && a.unit === b.unit;
    case "point3d":
      return b.kind === "point3d" && a.x === b.x && a.y === b.y && a.z === b.z && a.unit === b.unit;
    case "boolean":
      return b.kind === "boolean" && a.value === b.value;
    case "date":
      return b.kind === "date" && a.iso === b.iso;
    case "url":
      return b.kind === "url" && a.href === b.href;
    case "navigation":
      return b.kind === "navigation" && a.targetElementId === b.targetElementId && a.targetLabel === b.targetLabel;
    case "struct":
      return (
        b.kind === "struct" &&
        a.fields.length === b.fields.length &&
        a.fields.every(
          (field, idx) => field.key === b.fields[idx].key && arePropertyValuesEqual(field.value, b.fields[idx].value),
        )
      );
    case "array":
      return (
        b.kind === "array" &&
        a.items.length === b.items.length &&
        a.items.every((item, idx) => arePropertyValuesEqual(item, b.items[idx]))
      );
  }
}

interface CategoryAccumulator {
  id: string;
  label: string;
  icon?: PropertyCategory["icon"];
  propOrder: string[];
  props: Map<
    string,
    { key: string; label: string; description?: string; compact?: boolean; entries: ElementPropertyEntry[] }
  >;
  subOrder: string[];
  subs: Map<string, CategoryAccumulator>;
}

function createCategoryAccumulator(cat: PropertyCategory): CategoryAccumulator {
  return {
    id: cat.id,
    label: cat.label,
    icon: cat.icon,
    propOrder: [],
    props: new Map(),
    subOrder: [],
    subs: new Map(),
  };
}

function mergeCategoryInto(
  acc: CategoryAccumulator,
  cat: PropertyCategory,
  element: ElementRecord,
  iModel: IModelSource,
): void {
  if (!acc.icon && cat.icon) {
    acc.icon = cat.icon;
  }
  for (const prop of cat.properties) {
    let bucket = acc.props.get(prop.key);
    if (!bucket) {
      bucket = { key: prop.key, label: prop.label, description: prop.description, compact: prop.compact, entries: [] };
      acc.props.set(prop.key, bucket);
      acc.propOrder.push(prop.key);
    }
    bucket.entries.push({ element, iModel, value: prop.value });
  }
  for (const sub of cat.subcategories ?? []) {
    let subAcc = acc.subs.get(sub.id);
    if (!subAcc) {
      subAcc = createCategoryAccumulator(sub);
      acc.subs.set(sub.id, subAcc);
      acc.subOrder.push(sub.id);
    }
    mergeCategoryInto(subAcc, sub, element, iModel);
  }
}

function finalizeAccumulator(acc: CategoryAccumulator, totalElements: number): MergedCategory {
  const properties: MergedProperty[] = acc.propOrder.map((key) => {
    const bucket = acc.props.get(key)!;
    const { entries } = bucket;
    const firstVal = entries.at(0)?.value;
    const allEqual = firstVal !== undefined && entries.every((entry) => arePropertyValuesEqual(entry.value, firstVal));
    const allEmpty = entries.every((entry) => isPropertyValueEmpty(entry.value));
    const isUniform = entries.length === totalElements && allEqual;

    return {
      key: bucket.key,
      label: bucket.label,
      description: bucket.description,
      compact: bucket.compact,
      isUniform,
      presentCount: entries.length,
      totalElements,
      uniformValue: allEqual ? firstVal : undefined,
      entries,
      allEmpty,
    };
  });

  const subcategories = acc.subOrder.map((subId) => finalizeAccumulator(acc.subs.get(subId)!, totalElements));

  return { id: acc.id, label: acc.label, icon: acc.icon, properties, subcategories };
}

export function mergeElementCategories(
  elements: ElementRecord[],
  iModels: Record<string, IModelSource>,
): MergedCategory[] {
  const rootOrder: string[] = [];
  const roots = new Map<string, CategoryAccumulator>();

  for (const element of elements) {
    const iModel = getIModel(iModels, element.iModelId);
    for (const cat of element.categories) {
      let acc = roots.get(cat.id);
      if (!acc) {
        acc = createCategoryAccumulator(cat);
        roots.set(cat.id, acc);
        rootOrder.push(cat.id);
      }
      mergeCategoryInto(acc, cat, element, iModel);
    }
  }

  return rootOrder.map((id) => finalizeAccumulator(roots.get(id)!, elements.length));
}

function valueMatchesQuery(value: PropertyValue, needle: string): boolean {
  switch (value.kind) {
    case "empty":
      return false;
    case "string":
      return value.value.toLowerCase().includes(needle);
    case "quantity":
      return value.formatted.toLowerCase().includes(needle);
    case "number":
      return serializePropertyValue(value).toLowerCase().includes(needle);
    case "point3d":
      return serializePropertyValue(value).toLowerCase().includes(needle);
    case "boolean":
      return serializePropertyValue(value).toLowerCase().includes(needle);
    case "date":
      return (
        value.iso.toLowerCase().includes(needle) ||
        formatDateValue(value.iso, value.formatted).toLowerCase().includes(needle)
      );
    case "url":
      return value.href.toLowerCase().includes(needle) || (value.label?.toLowerCase().includes(needle) ?? false);
    case "navigation":
      return value.targetLabel.toLowerCase().includes(needle) || value.targetClass.toLowerCase().includes(needle);
    case "struct":
      return value.fields.some((f) => f.label.toLowerCase().includes(needle) || valueMatchesQuery(f.value, needle));
    case "array":
      return value.items.some((item) => valueMatchesQuery(item, needle));
  }
}

export function propertyMatchesQuery(prop: MergedProperty, needle: string): boolean {
  if (!needle) {
    return true;
  }
  if (prop.label.toLowerCase().includes(needle)) {
    return true;
  }
  return prop.entries.some(
    (entry) =>
      valueMatchesQuery(entry.value, needle) ||
      entry.element.label.toLowerCase().includes(needle) ||
      entry.iModel.name.toLowerCase().includes(needle),
  );
}

export function filterMergedCategories(
  categories: MergedCategory[],
  query: string,
  hideEmpty: boolean,
): MergedCategory[] {
  const needle = query.trim().toLowerCase();

  function filterNode(cat: MergedCategory, ancestorMatched: boolean): MergedCategory | null {
    const catNameMatched = needle.length > 0 && cat.label.toLowerCase().includes(needle);
    const effectiveMatch = ancestorMatched || catNameMatched;

    const properties = cat.properties.filter((prop) => {
      if (hideEmpty && prop.allEmpty) {
        return false;
      }
      if (!needle || effectiveMatch) {
        return true;
      }
      return propertyMatchesQuery(prop, needle);
    });

    const subcategories = cat.subcategories
      .map((sub) => filterNode(sub, effectiveMatch))
      .filter((sub): sub is MergedCategory => sub !== null);

    if (properties.length === 0 && subcategories.length === 0) {
      return null;
    }

    return { ...cat, properties, subcategories };
  }

  return categories.map((cat) => filterNode(cat, false)).filter((cat): cat is MergedCategory => cat !== null);
}

export function countCategoryProperties(cat: MergedCategory): number {
  return cat.properties.length + cat.subcategories.reduce((sum, sub) => sum + countCategoryProperties(sub), 0);
}

/**
 * Decides if a merged property can sit cleanly in a 2-column metric tile pair
 * without truncating or cramping the spec sheet.
 */
export function isCompactTileEligible(prop: MergedProperty): boolean {
  if (prop.totalElements > 1 && (!prop.isUniform || prop.presentCount !== prop.totalElements)) {
    return false;
  }
  const value = prop.uniformValue ?? prop.entries.at(0)?.value;
  if (!value) {
    return false;
  }
  if (prop.compact === false) {
    return false;
  }

  switch (value.kind) {
    case "quantity":
    case "number":
    case "boolean":
    case "date":
      return true;
    case "empty":
      return Boolean(prop.compact);
    case "string":
      return !value.multiline && value.value.length <= 26 && prop.label.length <= 24;
    default:
      return false;
  }
}

export function serializeMergedPropertyForCopy(prop: MergedProperty): string {
  if (prop.isUniform && prop.uniformValue) {
    return serializePropertyValue(prop.uniformValue);
  }
  if (prop.entries.length === 1) {
    return serializePropertyValue(prop.entries[0].value);
  }
  return prop.entries
    .map((entry) => {
      const val = serializePropertyValue(entry.value) || "Not set";
      return `${entry.element.label} (${entry.iModel.shortName ?? entry.iModel.name}): ${val}`;
    })
    .join("\n");
}
