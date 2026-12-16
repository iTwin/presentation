/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import type { PropertyCategoryModel } from "./PropertiesViewModel";

/**
 * Removes levels that cost a click without telling anything, so there are fewer headers to read and expand:
 * - a group with a single property is that property, labeled with both labels, e.g. "temperature › Delta celsius",
 *   among properties of the group it's in,
 * - a group that has nothing but one group in it is a single group, e.g. "Source Information › Model Source".
 *
 * Element trees and groups whose headers aren't shown (`keepRoot`) keep their structure, but groups in them don't. A
 * root group with a single property stays a group, as there's no group to put the property in.
 */
export function compactGroups(
  categories: PropertyCategoryModel[],
  keepRoot: (category: PropertyCategoryModel) => boolean = () => false,
): PropertyCategoryModel[] {
  const compact = (category: PropertyCategoryModel, isRoot: boolean): PropertyCategoryModel => {
    const childCategories = category.childCategories.map((child) => compact(child, false));
    const singleProperties = childCategories.filter(isSinglePropertyGroup);
    const rows = [
      ...category.rows,
      ...singleProperties.map((child) => ({ ...child.rows[0], label: joinLabels(child.label, child.rows[0].label) })),
    ];
    const groups = childCategories.filter((child) => !isSinglePropertyGroup(child));
    const keep = (isRoot && keepRoot(category)) || isBand(category);
    if (keep || rows.length > 0 || groups.length !== 1) {
      return { ...category, rows, childCategories: groups };
    }
    const [only] = groups;
    return { ...only, label: joinLabels(category.label, only.label) };
  };
  return categories.map((category) => compact(category, true));
}

function isSinglePropertyGroup(category: PropertyCategoryModel) {
  return !isBand(category) && category.rows.length === 1 && category.childCategories.length === 0;
}

/** Categories of elements and of classes of elements, rather than groups of properties. */
function isBand(category: PropertyCategoryModel) {
  return !!category.elementKey || !!category.classGroup || !!category.imodelGroup;
}

/** Joins labels of nested levels, unless they're the same, e.g. "Status" with a "Status" member. */
export function joinLabels(outer: string, inner: string) {
  return outer.trim().toLocaleLowerCase() === inner.trim().toLocaleLowerCase() ? outer : `${outer} › ${inner}`;
}
