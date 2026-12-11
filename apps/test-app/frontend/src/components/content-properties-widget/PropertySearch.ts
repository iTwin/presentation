/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { PropertyValueFormat } from "@itwin/appui-abstract";
import { FilteredType } from "@itwin/components-react";

import type { PropertyRecord } from "@itwin/appui-abstract";
import type { HighlightInfo, PropertyCategory, PropertyData } from "@itwin/components-react";

export interface FilteredPropertiesResult {
  data: PropertyData;
  matches: HighlightInfo[];
  filteredTypes: FilteredType[];
}

/**
 * Synchronously filters `PropertyData` by case-insensitive substring across category labels,
 * property labels, and property values (including raw primitive values and navigation labels),
 * returning matching categories (expanded) and ordered `HighlightInfo` entries for match navigation.
 */
export function filterPropertyData(data: PropertyData, searchText: string): FilteredPropertiesResult {
  const query = searchText.trim().toLowerCase();
  if (!query) {
    return { data, matches: [], filteredTypes: [] };
  }

  const matches: HighlightInfo[] = [];
  const filteredTypes = new Set<FilteredType>();
  const filteredRecords: PropertyData["records"] = {};

  const filterCategory = (category: PropertyCategory, ancestorMatched: boolean): PropertyCategory | undefined => {
    const categoryMatches = countOccurrences(category.label.toLowerCase(), query);
    if (categoryMatches > 0) {
      filteredTypes.add(FilteredType.Category);
      for (let i = 0; i < categoryMatches; ++i) {
        matches.push({ highlightedItemIdentifier: category.name, highlightIndex: i });
      }
    }
    const includeAll = ancestorMatched || categoryMatches > 0;
    const categoryRecords = data.records[category.name] ?? [];
    const keptRecords: PropertyRecord[] = [];
    for (const record of categoryRecords) {
      const recordMatchCount = countRecordMatches(record, query, filteredTypes);
      if (recordMatchCount > 0) {
        for (let i = 0; i < recordMatchCount; ++i) {
          matches.push({ highlightedItemIdentifier: record.property.name, highlightIndex: i });
        }
        keptRecords.push(record);
      } else if (includeAll) {
        keptRecords.push(record);
      }
    }

    const keptChildren: PropertyCategory[] = [];
    for (const child of category.childCategories ?? []) {
      const filteredChild = filterCategory(child, includeAll);
      if (filteredChild) {
        keptChildren.push(filteredChild);
      }
    }

    if (keptRecords.length === 0 && keptChildren.length === 0 && !includeAll) {
      return undefined;
    }
    filteredRecords[category.name] = keptRecords;
    return { ...category, expand: true, ...(category.childCategories ? { childCategories: keptChildren } : undefined) };
  };

  const filteredCategories: PropertyCategory[] = [];
  for (const category of data.categories) {
    const filtered = filterCategory(category, false);
    if (filtered) {
      filteredCategories.push(filtered);
    }
  }

  return {
    data: { ...data, categories: filteredCategories, records: filteredRecords, reusePropertyDataState: false },
    matches,
    filteredTypes: [...filteredTypes],
  };
}

function countRecordMatches(record: PropertyRecord, query: string, filteredTypes: Set<FilteredType>): number {
  let total = 0;
  const labelMatches = countOccurrences(record.property.displayLabel.toLowerCase(), query);
  if (labelMatches > 0) {
    filteredTypes.add(FilteredType.Label);
    total += labelMatches;
  }

  if (record.value.valueFormat === PropertyValueFormat.Primitive) {
    const valueText = getPrimitiveSearchText(record);
    if (valueText) {
      const valueMatches = countOccurrences(valueText.toLowerCase(), query);
      if (valueMatches > 0) {
        filteredTypes.add(FilteredType.Value);
        total += valueMatches;
      }
    }
  } else {
    for (const child of record.getChildrenRecords()) {
      total += countRecordMatches(child, query, filteredTypes);
    }
  }
  return total;
}

function getPrimitiveSearchText(record: PropertyRecord): string {
  if (record.value.valueFormat !== PropertyValueFormat.Primitive) {
    return "";
  }
  if (record.value.displayValue) {
    return record.value.displayValue;
  }
  const raw = record.value.value;
  if (raw === undefined) {
    return "";
  }
  if (typeof raw === "boolean") {
    return raw ? "True" : "False";
  }
  if (typeof raw === "string" || typeof raw === "number") {
    return String(raw);
  }
  return "";
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) {
    return 0;
  }
  let count = 0;
  let index = 0;
  while ((index = haystack.indexOf(needle, index)) !== -1) {
    count++;
    index += needle.length;
  }
  return count;
}
