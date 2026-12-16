/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import * as React from "react";
import Badge from "@mui/material/Badge";
import IconButton from "@mui/material/IconButton";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import NativeSelect from "@mui/material/NativeSelect";
import Typography from "@mui/material/Typography";
import { svgCheckmark } from "@stratakit/icons/checkmark";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronUp } from "@stratakit/icons/chevron-up";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgLink } from "@stratakit/icons/link";
import { Icon } from "@stratakit/mui";

export interface SwitcherIModelOption {
  readonly key: string;
  readonly name: string;
  readonly isPrimary: boolean;
  /** Total level-0 selected elements in this iModel. */
  readonly baseSelectedCount: number;
}

interface IModelContextSwitcherProps {
  readonly options: readonly SwitcherIModelOption[];
  readonly activeKey: string;
  readonly onSelectIModel: (key: string) => void;
}

const COMPACT_THRESHOLD = 5;

/**
 * Canonical StrataKit role Badge used consistently across Variant 15's switcher,
 * single-iModel header provenance, and elements popover (Strata UX Rules 2–4).
 */
export function IModelRoleBadge({ isLinked }: { readonly isLinked: boolean }): React.ReactElement {
  return (
    <Badge
      variant="inline"
      size="small"
      color={isLinked ? "info" : "secondary"}
      type={isLinked ? "muted" : "outlined"}
      badgeContent={
        <span className="pi7-role-badge-inner">
          {isLinked ? <Icon href={svgLink} /> : null}
          <span>{isLinked ? "Linked" : "Primary"}</span>
        </span>
      }
    />
  );
}

/**
 * Non-tabbed StrataKit iModel Context Switcher:
 * - 2–4 iModels: StrataKit-themed MUI List + ListItemButton vertical selector with
 *   1-click collapse to a single-row NativeSelect bar.
 * - 5+ iModels: compact NativeSelect dropdown so vertical property space stays generous.
 */
export function IModelContextSwitcher({
  options,
  activeKey,
  onSelectIModel,
}: IModelContextSwitcherProps): React.ReactElement | null {
  const [userCollapsed, setUserCollapsed] = React.useState(false);

  if (options.length <= 1) {
    return null;
  }

  const totalSelected = options.reduce((sum, opt) => sum + opt.baseSelectedCount, 0);
  const canExpand = options.length < COMPACT_THRESHOLD;
  const isCompact = !canExpand || userCollapsed;
  const activeOption = options.find((opt) => opt.key === activeKey) ?? options[0];

  if (isCompact) {
    return (
      <div className="pi7-switcher pi7-switcher--compact" role="region" aria-label="Selected iModels">
        <NativeSelect
          size="small"
          value={activeOption.key}
          onChange={(e) => onSelectIModel(e.target.value)}
          className="pi7-switcher-select"
          inputProps={{ "aria-label": `Active iModel (${options.length} iModels, ${totalSelected} selected)` }}
        >
          {options.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.isPrimary ? "Primary" : "Linked"} · {opt.name} ({opt.baseSelectedCount})
            </option>
          ))}
        </NativeSelect>
        <Badge
          variant="inline"
          size="small"
          color="secondary"
          type="outlined"
          badgeContent={
            <span title={`${options.length} iModels · ${totalSelected} elements selected`}>
              {options.length} iModels
            </span>
          }
        />
        {canExpand ? (
          <IconButton size="small" variant="icon" label="Expand iModel list" onClick={() => setUserCollapsed(false)}>
            <Icon href={svgChevronDown} />
          </IconButton>
        ) : null}
      </div>
    );
  }

  return (
    <div className="pi7-switcher" role="region" aria-label="Selected iModels">
      <div className="pi7-switcher-head">
        <Typography variant="caption-md" color="textSecondary" render={<span />}>
          {options.length} iModels · {totalSelected} selected
        </Typography>
        <IconButton size="small" variant="icon" label="Collapse iModel list" onClick={() => setUserCollapsed(true)}>
          <Icon href={svgChevronUp} />
        </IconButton>
      </div>

      <List dense disablePadding className="pi7-switcher-list" aria-label="Choose iModel to inspect">
        {options.map((opt) => {
          const isActive = opt.key === activeOption.key;
          const isLinked = !opt.isPrimary;
          const accessibleName = `${opt.name}, ${isLinked ? "Linked" : "Primary"} iModel, ${opt.baseSelectedCount} ${opt.baseSelectedCount === 1 ? "element" : "elements"} selected`;

          return (
            <ListItemButton
              key={opt.key}
              selected={isActive}
              aria-current={isActive ? "true" : undefined}
              aria-label={accessibleName}
              className="pi7-switcher-item"
              onClick={() => onSelectIModel(opt.key)}
              title={accessibleName}
            >
              <span className="pi7-switcher-item-main">
                <span className="pi7-switcher-icon" aria-hidden="true">
                  <Icon href={svgIModel} />
                </span>
                <Typography
                  variant={isActive ? "subtitle-sm" : "body-sm"}
                  className="pi7-switcher-name"
                  render={<span />}
                >
                  {opt.name}
                </Typography>
              </span>
              <span className="pi7-switcher-meta" aria-hidden="true">
                <IModelRoleBadge isLinked={isLinked} />
                <Badge
                  variant="inline"
                  size="small"
                  color="secondary"
                  type="outlined"
                  badgeContent={opt.baseSelectedCount}
                />
                {isActive ? <Icon href={svgCheckmark} /> : null}
              </span>
            </ListItemButton>
          );
        })}
      </List>
    </div>
  );
}
