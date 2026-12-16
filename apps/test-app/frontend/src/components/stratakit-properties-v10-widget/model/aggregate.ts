/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import type {
  DisplayCategory,
  DisplayPropertyRow,
  DisplayPropertyValue,
  ElementRecord,
  ElementSummary,
  PerElementPropertyValue,
  PropertyCategory,
  PropertyItem,
  PropertyValue,
} from "./types";

export function toElementSummary(record: ElementRecord): ElementSummary {
  return { id: record.id, label: record.label, className: record.className, iModel: record.iModel };
}

export function formatPropertyValueForCopy(value: PropertyValue): string {
  switch (value.kind) {
    case "empty":
      return "";
    case "text":
      return value.value;
    case "number":
      return value.formatted;
    case "quantity":
      return value.formatted;
    case "boolean":
      return value.value ? "Yes" : "No";
    case "date":
      return value.formatted;
    case "enum":
      return value.label;
    case "url":
      return value.href;
    case "elementRef":
      return value.label;
    case "struct":
      return value.fields
        .map((field) => `${field.label}: ${formatPropertyValueForCopy(field.value) || "—"}`)
        .join(", ");
    case "array":
      return value.items.map((item) => formatPropertyValueForCopy(item) || "—").join(", ");
    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

export function isValueEmpty(value: PropertyValue): boolean {
  switch (value.kind) {
    case "empty":
      return true;
    case "array":
      return value.items.length === 0;
    case "struct":
      return value.fields.every((field) => isValueEmpty(field.value));
    case "text":
      return value.value.trim().length === 0;
    case "number":
    case "quantity":
    case "boolean":
    case "date":
    case "enum":
    case "url":
    case "elementRef":
      return false;
    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

export function isDisplayValueEmpty(displayValue: DisplayPropertyValue): boolean {
  switch (displayValue.kind) {
    case "uniform":
      return isValueEmpty(displayValue.value);
    case "varying":
      return displayValue.entries.every((entry) => isValueEmpty(entry.value));
    default: {
      const _exhaustive: never = displayValue;
      return _exhaustive;
    }
  }
}

function serializeForEquality(value: PropertyValue): string {
  switch (value.kind) {
    case "empty":
      return "empty";
    case "text":
      return `text:${value.value}`;
    case "number":
      return `number:${value.value}:${value.formatted}`;
    case "quantity":
      return `quantity:${value.value}:${value.unit}:${value.formatted}`;
    case "boolean":
      return `boolean:${value.value}`;
    case "date":
      return `date:${value.iso}`;
    case "enum":
      return `enum:${value.label}:${value.code ?? ""}`;
    case "url":
      return `url:${value.href}:${value.label}`;
    case "elementRef":
      return `ref:${value.targetId}:${value.label}`;
    case "struct":
      return `struct:${value.fields.map((f) => `${f.id}=${serializeForEquality(f.value)}`).join("|")}`;
    case "array":
      return `array:[${value.items.map(serializeForEquality).join(",")}]`;
    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

function collectSearchText(value: PropertyValue): string {
  switch (value.kind) {
    case "empty":
      return "";
    case "text":
      return value.value;
    case "number":
      return `${value.formatted} ${value.value}`;
    case "quantity":
      return `${value.formatted} ${value.unit}`;
    case "boolean":
      return value.value ? "yes true" : "no false";
    case "date":
      return `${value.formatted} ${value.iso}`;
    case "enum":
      return value.code ? `${value.label} ${value.code}` : value.label;
    case "url":
      return `${value.label} ${value.href}`;
    case "elementRef":
      return value.label;
    case "struct":
      return `${value.summary} ${value.fields.map((f) => `${f.label} ${collectSearchText(f.value)}`).join(" ")}`;
    case "array":
      return value.items.map(collectSearchText).join(" ");
    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

interface MutableCategoryBucket {
  id: string;
  title: string;
  defaultOpen: boolean;
  propertyOrder: string[];
  properties: Map<string, { label: string; description?: string; byElement: Map<string, PropertyValue> }>;
  subcategoryOrder: string[];
  subcategories: Map<string, MutableCategoryBucket>;
}

function mergeCategoryIntoBucket(
  targetMap: Map<string, MutableCategoryBucket>,
  order: string[],
  category: PropertyCategory,
  elementId: string,
): void {
  let bucket = targetMap.get(category.id);
  if (!bucket) {
    bucket = {
      id: category.id,
      title: category.title,
      defaultOpen: category.defaultOpen ?? true,
      propertyOrder: [],
      properties: new Map(),
      subcategoryOrder: [],
      subcategories: new Map(),
    };
    targetMap.set(category.id, bucket);
    order.push(category.id);
  }

  for (const prop of category.properties) {
    mergePropertyIntoBucket(bucket, prop, elementId);
  }

  if (category.subcategories) {
    for (const sub of category.subcategories) {
      mergeCategoryIntoBucket(bucket.subcategories, bucket.subcategoryOrder, sub, elementId);
    }
  }
}

function mergePropertyIntoBucket(bucket: MutableCategoryBucket, prop: PropertyItem, elementId: string): void {
  let propEntry = bucket.properties.get(prop.id);
  if (!propEntry) {
    propEntry = { label: prop.label, description: prop.description, byElement: new Map() };
    bucket.properties.set(prop.id, propEntry);
    bucket.propertyOrder.push(prop.id);
  }
  propEntry.byElement.set(elementId, prop.value);
}

function finalizeBucket(bucket: MutableCategoryBucket, summaries: readonly ElementSummary[]): DisplayCategory {
  const rows: DisplayPropertyRow[] = bucket.propertyOrder.flatMap((propId) => {
    const entry = bucket.properties.get(propId);
    if (!entry) {
      return [];
    }

    const perElement: PerElementPropertyValue[] = summaries.map((element) => ({
      element,
      value: entry.byElement.get(element.id) ?? { kind: "empty" },
    }));

    const first = perElement.at(0);
    if (!first) {
      return [];
    }

    if (perElement.length === 1) {
      return [
        {
          id: propId,
          label: entry.label,
          description: entry.description,
          displayValue: { kind: "uniform", value: first.value },
        },
      ];
    }

    const firstKey = serializeForEquality(first.value);
    const allEqual = perElement.every((item) => serializeForEquality(item.value) === firstKey);

    return [
      {
        id: propId,
        label: entry.label,
        description: entry.description,
        displayValue: allEqual ? { kind: "uniform", value: first.value } : { kind: "varying", entries: perElement },
      },
    ];
  });

  const subcategories: DisplayCategory[] = bucket.subcategoryOrder.flatMap((subId) => {
    const sub = bucket.subcategories.get(subId);
    return sub ? [finalizeBucket(sub, summaries)] : [];
  });

  const totalPropertyCount = rows.length + subcategories.reduce((sum, sub) => sum + sub.totalPropertyCount, 0);

  return {
    id: bucket.id,
    title: bucket.title,
    defaultOpen: bucket.defaultOpen,
    rows,
    subcategories,
    totalPropertyCount,
  };
}

export function aggregateElements(records: readonly ElementRecord[]): readonly DisplayCategory[] {
  const summaries = records.map(toElementSummary);
  const rootMap = new Map<string, MutableCategoryBucket>();
  const rootOrder: string[] = [];

  for (const record of records) {
    for (const category of record.categories) {
      mergeCategoryIntoBucket(rootMap, rootOrder, category, record.id);
    }
  }

  return rootOrder.flatMap((id) => {
    const bucket = rootMap.get(id);
    return bucket ? [finalizeBucket(bucket, summaries)] : [];
  });
}

function rowMatchesQuery(row: DisplayPropertyRow, normalizedQuery: string): boolean {
  if (row.label.toLowerCase().includes(normalizedQuery)) {
    return true;
  }

  switch (row.displayValue.kind) {
    case "uniform":
      return collectSearchText(row.displayValue.value).toLowerCase().includes(normalizedQuery);
    case "varying":
      return row.displayValue.entries.some((entry) => {
        const text = `${entry.element.label} ${entry.element.iModel.name} ${collectSearchText(entry.value)}`;
        return text.toLowerCase().includes(normalizedQuery);
      });
    default: {
      const _exhaustive: never = row.displayValue;
      return _exhaustive;
    }
  }
}

export interface FilterResult {
  readonly categories: readonly DisplayCategory[];
  readonly visibleCount: number;
  readonly totalCount: number;
  readonly hiddenEmptyCount: number;
}

function filterCategoryTree(
  category: DisplayCategory,
  normalizedQuery: string,
  hideEmpty: boolean,
  ancestorMatchedQuery: boolean,
): DisplayCategory | null {
  const titleMatched = normalizedQuery.length > 0 && category.title.toLowerCase().includes(normalizedQuery);
  const categoryMatched = ancestorMatchedQuery || titleMatched;

  const filteredRows = category.rows.filter((row) => {
    if (hideEmpty && isDisplayValueEmpty(row.displayValue)) {
      return false;
    }
    if (normalizedQuery.length === 0 || categoryMatched) {
      return true;
    }
    return rowMatchesQuery(row, normalizedQuery);
  });

  const filteredSubcategories = category.subcategories.flatMap((sub) => {
    const result = filterCategoryTree(sub, normalizedQuery, hideEmpty, categoryMatched);
    return result ? [result] : [];
  });

  const totalPropertyCount =
    filteredRows.length + filteredSubcategories.reduce((sum, sub) => sum + sub.totalPropertyCount, 0);

  if (totalPropertyCount === 0) {
    return null;
  }

  return { ...category, rows: filteredRows, subcategories: filteredSubcategories, totalPropertyCount };
}

function countAllRows(categories: readonly DisplayCategory[]): { total: number; empty: number } {
  let total = 0;
  let empty = 0;
  for (const cat of categories) {
    for (const row of cat.rows) {
      total += 1;
      if (isDisplayValueEmpty(row.displayValue)) {
        empty += 1;
      }
    }
    const subCounts = countAllRows(cat.subcategories);
    total += subCounts.total;
    empty += subCounts.empty;
  }
  return { total, empty };
}

export function filterDisplayCategories(
  categories: readonly DisplayCategory[],
  options: { readonly query: string; readonly hideEmpty: boolean },
): FilterResult {
  const normalizedQuery = options.query.trim().toLowerCase();
  const baseCounts = countAllRows(categories);

  const filtered = categories.flatMap((cat) => {
    const result = filterCategoryTree(cat, normalizedQuery, options.hideEmpty, false);
    return result ? [result] : [];
  });

  const visibleCount = filtered.reduce((sum, cat) => sum + cat.totalPropertyCount, 0);

  return {
    categories: filtered,
    visibleCount,
    totalCount: baseCounts.total,
    hiddenEmptyCount: options.hideEmpty ? baseCounts.empty : 0,
  };
}

export function collectCategoryIds(categories: readonly DisplayCategory[]): string[] {
  const ids: string[] = [];
  for (const cat of categories) {
    ids.push(cat.id);
    ids.push(...collectCategoryIds(cat.subcategories));
  }
  return ids;
}

export function buildDefaultExpansionMap(categories: readonly DisplayCategory[]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  const walk = (items: readonly DisplayCategory[]) => {
    for (const cat of items) {
      map[cat.id] = cat.defaultOpen;
      walk(cat.subcategories);
    }
  };
  walk(categories);
  return map;
}

export function summarizeVaryingPreview(entries: readonly PerElementPropertyValue[]): {
  readonly distinctCount: number;
  readonly emptyCount: number;
  readonly shortPreview?: string;
} {
  const distinctKeys = new Set<string>();
  const distinctFormatted: string[] = [];
  let emptyCount = 0;

  for (const entry of entries) {
    if (isValueEmpty(entry.value)) {
      emptyCount += 1;
      continue;
    }
    const key = serializeForEquality(entry.value);
    if (!distinctKeys.has(key)) {
      distinctKeys.add(key);
      const formatted = formatPropertyValueForCopy(entry.value);
      if (formatted) {
        distinctFormatted.push(formatted);
      }
    }
  }

  const shortPreview =
    distinctFormatted.length > 0 && distinctFormatted.length <= 2 ? distinctFormatted.join(", ") : undefined;

  return {
    distinctCount: distinctKeys.size,
    emptyCount,
    shortPreview: shortPreview && shortPreview.length <= 28 ? shortPreview : undefined,
  };
}
