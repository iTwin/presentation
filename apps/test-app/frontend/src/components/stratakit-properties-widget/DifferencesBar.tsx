/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { FormControlLabel, Switch, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { countProperties, countVaryingProperties, filterCategories } from "./PropertyList";
import { translate } from "./Translate";

import type { ElementsView } from "./ElementViews";
import type { PropertyCategoryModel } from "./PropertiesViewModel";

/**
 * For multiple instances: a switch to show only properties whose values differ, with how many do. That's a lighter
 * way to compare instances than a comparison table, as differing values expand into rows telling which instances
 * have which value. Optionally, it switches between ways of showing instances: merged, by class, or separately.
 */
export function DifferencesBar(props: {
  categories: PropertyCategoryModel[];
  hideEmptyValues: boolean;
  instanceLabels: Map<string, string>;
  checked: boolean;
  onChange: (checked: boolean) => void;
  view?: ElementsView;
  /** Ways of showing instances to choose from, e.g. without `"class"` when all instances are of the same class. */
  views?: ElementsView[];
  onViewChange?: (view: ElementsView) => void;
}) {
  const { hideEmptyValues, instanceLabels, checked, onChange, view, views, onViewChange } = props;
  const categories = filterCategories({ categories: props.categories, filter: "", hideEmptyValues, instanceLabels });
  const total = categories.reduce((count, category) => count + countProperties(category), 0);
  const differing = countVaryingProperties(categories);
  return (
    <div className="StrataKitPropertiesWidget-differences">
      {onViewChange && views ? (
        <ToggleButtonGroup
          size="small"
          exclusive
          value={view}
          onChange={(_, value: ElementsView | null) => value && onViewChange(value)}
          aria-label={translate("elements-view.label")}
        >
          {views.map((candidate) => (
            <ToggleButton key={candidate} value={candidate}>
              {translate(`elements-view.${candidate}`)}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      ) : null}
      {/* The count of differing properties is part of the switch, rather than a sentence of its own. */}
      <FormControlLabel
        className="StrataKitPropertiesWidget-differencesSwitch"
        disabled={differing === 0 && !checked}
        title={
          differing > 0
            ? translate("differing-count", { number: `${differing}`, total: `${total}` })
            : translate("no-differences")
        }
        control={<Switch checked={checked} onChange={(e) => onChange(e.target.checked)} />}
        label={
          <Typography variant="caption-md">
            {translate("only-differences")}
            <span className="StrataKitPropertyList-count">{differing}</span>
          </Typography>
        }
      />
    </div>
  );
}
