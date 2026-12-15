/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useMemo } from "react";
import { getPinId } from "./PropertyList";
import { usePersistedState } from "./UsePropertiesData";

import type { PropertyCategoryModel, PropertyRowModel } from "./PropertiesViewModel";

/** Properties the user pinned, identified by field IDs, so a pinned property stays pinned for every instance having it. */
export interface PinnedProperties {
  ids: ReadonlySet<string>;
  toggle: (pinId: string) => void;
}

export function usePinnedProperties(): PinnedProperties {
  const [stored, setStored] = usePersistedState<string[]>("pinned", []);
  const ids = useMemo(() => new Set(stored), [stored]);
  const toggle = useCallback(
    (pinId: string) => {
      const isPinned = ids.has(pinId);
      setStored(isPinned ? stored.filter((id) => id !== pinId) : [...stored, pinId]);
    },
    [ids, stored, setStored],
  );
  return useMemo(() => ({ ids, toggle }), [ids, toggle]);
}

/**
 * Finds rows of pinned properties, in pinning order. Returns copies of the rows with prefixed IDs, so that they can
 * be shown next to the original rows.
 */
export function findPinnedRows(categories: PropertyCategoryModel[], pinnedIds: ReadonlySet<string>) {
  const found = new Map<string, PropertyRowModel>();
  const visitRows = (rows: PropertyRowModel[]) =>
    rows.forEach((row) => {
      const pinId = getPinId(row);
      if (pinnedIds.has(pinId) && !found.has(pinId)) {
        found.set(pinId, copyRow(row, "pinned:"));
      }
      if (row.children) {
        visitRows(row.children);
      }
    });
  const visitCategories = (list: PropertyCategoryModel[]) =>
    list.forEach((category) => {
      visitRows(category.rows);
      visitCategories(category.childCategories);
    });
  visitCategories(categories);
  return [...pinnedIds].flatMap((id) => {
    const row = found.get(id);
    return row ? [row] : [];
  });
}

function copyRow(row: PropertyRowModel, idPrefix: string): PropertyRowModel {
  return {
    ...row,
    id: `${idPrefix}${row.id}`,
    pinId: getPinId(row),
    children: row.children?.map((child) => copyRow(child, idPrefix)),
  };
}
