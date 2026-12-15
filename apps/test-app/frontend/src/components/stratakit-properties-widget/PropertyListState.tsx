/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useDeferredValue, useRef, useState } from "react";
import { IconButton, InputAdornment, TextField } from "@mui/material";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { Icon } from "@stratakit/mui";
import { translate } from "./Translate";

import type { PropertyCategoryModel, PropertyRowModel } from "./PropertiesViewModel";
import type { ExpansionState } from "./PropertyList";

/** A search field for filtering properties, with a clear button. Escape clears the filter. */
export function FilterField(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const { value, onChange, autoFocus } = props;
  const placeholder = props.placeholder ?? translate("filter-placeholder");
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <TextField
      type="search"
      size="small"
      className="StrataKitPropertiesWidget-filter"
      placeholder={placeholder}
      value={value}
      autoFocus={autoFocus}
      inputRef={inputRef}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && value) {
          e.stopPropagation();
          onChange("");
        }
      }}
      slotProps={{
        htmlInput: { "aria-label": placeholder },
        input: {
          endAdornment: value ? (
            <InputAdornment position="end">
              <IconButton
                size="small"
                label={translate("clear-filter")}
                onClick={() => {
                  onChange("");
                  inputRef.current?.focus();
                }}
              >
                <Icon href={svgDismiss} />
              </IconButton>
            </InputAdornment>
          ) : undefined,
        },
      }}
    />
  );
}

/**
 * State of a filterable property list: the filter, and expansion state of categories and rows. Expanding and
 * collapsing while filtering doesn't affect the expansion state without a filter.
 */
export function usePropertyListState() {
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [expansion, setExpansion] = useState<ExpansionState>({});
  const [filterExpansion, setFilterExpansion] = useState<{ filter: string; expansion: ExpansionState }>({
    filter: "",
    expansion: {},
  });
  const isFiltering = deferredFilter.length > 0;
  const activeExpansion = isFiltering
    ? filterExpansion.filter === deferredFilter
      ? filterExpansion.expansion
      : {}
    : expansion;

  const updateExpansion = useCallback(
    (update: (prev: ExpansionState) => ExpansionState) => {
      if (isFiltering) {
        setFilterExpansion((prev) => ({
          filter: deferredFilter,
          expansion: update(prev.filter === deferredFilter ? prev.expansion : {}),
        }));
      } else {
        setExpansion(update);
      }
    },
    [isFiltering, deferredFilter],
  );

  return {
    filter,
    deferredFilter,
    changeFilter: setFilter,
    expansion: activeExpansion,
    onExpansionChange: useCallback(
      (id: string, expanded: boolean) => updateExpansion((prev) => ({ ...prev, [id]: expanded })),
      [updateExpansion],
    ),
    setAllExpanded: (categories: PropertyCategoryModel[], expanded: boolean) => {
      updateExpansion(() => createExpansionState(categories, expanded));
    },
  };
}

function createExpansionState(categories: PropertyCategoryModel[], expanded: boolean): ExpansionState {
  const state: ExpansionState = {};
  const visitRows = (rows: PropertyRowModel[]) =>
    rows.forEach((row) => {
      if (row.children) {
        state[row.id] = expanded;
        visitRows(row.children);
      }
    });
  const visitCategories = (list: PropertyCategoryModel[]) =>
    list.forEach((category) => {
      state[category.id] = expanded;
      visitRows(category.rows);
      visitCategories(category.childCategories);
    });
  visitCategories(categories);
  return state;
}
