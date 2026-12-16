/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useMemo, useState } from "react";
import Badge from "@mui/material/Badge";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import ListItemButton from "@mui/material/ListItemButton";
import TextField from "@mui/material/TextField";
import ToggleButton from "@mui/material/ToggleButton";
import Typography from "@mui/material/Typography";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgCategory } from "@stratakit/icons/category";
import { svgCheckmark } from "@stratakit/icons/checkmark";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronUp } from "@stratakit/icons/chevron-up";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgLink } from "@stratakit/icons/link";
import { svgMoreHorizontal } from "@stratakit/icons/more-horizontal";
import { svgRowsCollapseAll } from "@stratakit/icons/rows-collapse-all";
import { svgRowsExpandAll } from "@stratakit/icons/rows-expand-all";
import { svgSearch } from "@stratakit/icons/search";
import { svgVisibilityHide } from "@stratakit/icons/visibility-hide";
import { svgVisibilityShow } from "@stratakit/icons/visibility-show";
import { Icon } from "@stratakit/mui";
import { DropdownMenu, unstable_Popover as Popover, Tree } from "@stratakit/structures";

import type * as React from "react";
import type { ElementRecord, IModelInfo } from "../model/types";

export interface ReturnContext {
  readonly label: string;
  readonly onReturn: () => void;
}

export type ActiveScope =
  | { readonly kind: "imodel"; readonly imodelId: string }
  | { readonly kind: "element"; readonly imodelId: string; readonly elementId: string };

export interface IModelSelectionGroup {
  readonly iModel: IModelInfo;
  readonly elements: readonly ElementRecord[];
  readonly totalCount: number;
  readonly isLoading: boolean;
  readonly isOverLimit: boolean;
  readonly error?: { readonly message: string; readonly detail: string };
}

interface ClassGroup {
  readonly className: string;
  readonly elements: readonly ElementRecord[];
}

function groupElementsByClass(elements: readonly ElementRecord[]): ClassGroup[] {
  const byClass = new Map<string, ElementRecord[]>();
  for (const el of elements) {
    const bucket = byClass.get(el.className);
    if (bucket) {
      bucket.push(el);
    } else {
      byClass.set(el.className, [el]);
    }
  }
  return [...byClass.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([className, list]) => ({ className, elements: list }));
}

/**
 * Canonical StrataKit role Badge used identically in the header provenance strip
 * and inside the elements selector sticky iModel headers (Strata UX Rules 2–4).
 */
function IModelRoleBadge({ isLinked }: { readonly isLinked: boolean }) {
  return (
    <Badge
      variant="inline"
      size="small"
      color={isLinked ? "info" : "secondary"}
      type={isLinked ? "muted" : "outlined"}
      badgeContent={
        <span className="pi10-role-badge-inner">
          {isLinked ? <Icon href={svgLink} /> : null}
          <span>{isLinked ? "Linked" : "Primary"}</span>
        </span>
      }
    />
  );
}

/**
 * Non-interactive iModel provenance strip positioned beside the elements selector:
 * icon + truncated iModel name + short canonical StrataKit role Badge.
 */
function ActiveIModelProvenance({ iModel }: { readonly iModel: IModelInfo }) {
  const isLinked = iModel.role === "linked";
  const tooltip = `${isLinked ? "Linked" : "Primary"} iModel: ${iModel.name}`;
  return (
    <div className="pi10-imodel-provenance" title={tooltip}>
      <span className="pi10-imodel-provenance-icon">
        <Icon href={svgIModel} />
      </span>
      <Typography
        variant="body-sm"
        color="textSecondary"
        className="pi2-truncate pi10-imodel-provenance-name"
        render={<span />}
      >
        {iModel.name}
      </Typography>
      <IModelRoleBadge isLinked={isLinked} />
    </div>
  );
}

interface InspectorHeaderV10Props {
  /** Currently displayed elements (always from a single iModel). */
  readonly elements: readonly ElementRecord[];
  /** Active iModel whose properties are shown. */
  readonly activeIModel: IModelInfo;
  /** All selected iModels and their level-0 elements for the switcher dropdown. */
  readonly imodelGroups: readonly IModelSelectionGroup[];
  readonly activeScope: ActiveScope;
  /** True when user drilled into a referenced element outside the viewport selection. */
  readonly isDrilledOutsideSelection: boolean;
  readonly returnContext?: ReturnContext;
  readonly searchQuery: string;
  readonly onSearchChange: (query: string) => void;
  readonly hideEmpty: boolean;
  readonly onToggleHideEmpty: () => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly onSelectIModelAll: (imodelId: string) => void;
  readonly onSelectElementFromDropdown: (imodelId: string, elementId: string) => void;
  readonly hideSearchRow?: boolean;
}

export function InspectorHeaderV10({
  elements,
  activeIModel,
  imodelGroups,
  activeScope,
  isDrilledOutsideSelection,
  returnContext,
  searchQuery,
  onSearchChange,
  hideEmpty,
  onToggleHideEmpty,
  onExpandAll,
  onCollapseAll,
  onSelectIModelAll,
  onSelectElementFromDropdown,
  hideSearchRow = false,
}: InspectorHeaderV10Props) {
  const [selectionListOpen, setSelectionListOpen] = useState(false);
  const [expandedClassGroups, setExpandedClassGroups] = useState<Record<string, boolean>>({});

  const setClassGroupExpanded = useCallback((groupKey: string, expanded: boolean) => {
    setExpandedClassGroups((prev) => ({ ...prev, [groupKey]: expanded }));
  }, []);

  const isSingle = elements.length === 1;
  const singleElement = isSingle ? elements[0] : undefined;

  const totalSelectedAcrossIModels = useMemo(
    () => imodelGroups.reduce((sum, g) => sum + g.totalCount, 0),
    [imodelGroups],
  );
  const showElementsDropdown = totalSelectedAcrossIModels > 1 || imodelGroups.length > 1;

  // Class summary for the currently displayed single-iModel selection
  const uniqueClasses = new Set(elements.map((el) => el.className));
  const classSummary = singleElement
    ? singleElement.className
    : uniqueClasses.size === 1
      ? (elements[0]?.className ?? "Element")
      : `${uniqueClasses.size} classes`;

  const groupedWithClasses = useMemo(
    () => imodelGroups.map((group) => ({ ...group, classGroups: groupElementsByClass(group.elements) })),
    [imodelGroups],
  );

  const dropdownTitle = singleElement
    ? singleElement.label
    : elements.length > 0
      ? `${elements.length} elements`
      : `${imodelGroups.find((g) => g.iModel.id === activeIModel.id)?.totalCount ?? 0} elements`;

  const activeIModelRoleLabel = activeIModel.role === "linked" ? "Linked" : "Primary";
  const selectorAriaLabel = `${dropdownTitle}, ${activeIModel.name} (${activeIModelRoleLabel} iModel) — change selection`;

  return (
    <header className="pi2-header pi10-header">
      {/* Compact return micro-row when drilled into a single element or referenced target */}
      {returnContext ? (
        <div className="pi2-nav-micro-row pi10-nav-micro-row">
          <Button
            variant="text"
            color="primary"
            size="small"
            className="pi10-nav-btn"
            startIcon={<Icon href={svgArrowLeft} />}
            onClick={returnContext.onReturn}
          >
            <span className="pi2-truncate">{returnContext.label}</span>
          </Button>
        </div>
      ) : null}

      {/* Primary Identity Row: StrataKit Elements Selector + Active iModel Provenance + Overflow Options */}
      <div className="pi10-title-row">
        <div className="pi10-title-main">
          {showElementsDropdown ? (
            <>
              <Typography variant="subtitle-sm" render={<h2 />} className="pi2-sr-only">
                {dropdownTitle} — {activeIModel.name} ({activeIModelRoleLabel})
              </Typography>
              <Popover
                open={selectionListOpen}
                setOpen={setSelectionListOpen}
                placement="bottom-start"
                content={
                  <div className="pi10-popover-panel" aria-label="Selected iModels and elements">
                    {groupedWithClasses.map((group) => {
                      const isWholeIModelActive =
                        !isDrilledOutsideSelection &&
                        activeScope.kind === "imodel" &&
                        activeScope.imodelId === group.iModel.id;
                      const isLinked = group.iModel.role === "linked";
                      const roleLabel = isLinked ? "Linked" : "Primary";

                      return (
                        <section
                          key={group.iModel.id}
                          className="pi10-popover-imodel-section"
                          aria-label={`${group.iModel.name} (${roleLabel} iModel)`}
                        >
                          {/* Sticky clickable iModel header: clicking selects all elements in this iModel */}
                          <div className="pi10-popover-imodel-header">
                            <ListItemButton
                              selected={isWholeIModelActive}
                              aria-current={isWholeIModelActive ? "true" : undefined}
                              aria-label={`Select all ${group.totalCount} ${group.totalCount === 1 ? "element" : "elements"} in ${group.iModel.name} (${roleLabel} iModel)`}
                              className="pi10-popover-imodel-btn"
                              title={`Select all ${group.totalCount} ${group.totalCount === 1 ? "element" : "elements"} in ${group.iModel.name} (${roleLabel} iModel)`}
                              onClick={() => {
                                setSelectionListOpen(false);
                                onSelectIModelAll(group.iModel.id);
                              }}
                            >
                              <span className="pi10-popover-imodel-name">
                                <span className="pi10-imodel-provenance-icon">
                                  <Icon href={svgIModel} />
                                </span>
                                <Typography variant="subtitle-sm" className="pi2-truncate" render={<span />}>
                                  {group.iModel.name}
                                </Typography>
                              </span>
                              <span className="pi10-popover-imodel-meta" aria-hidden="true">
                                <IModelRoleBadge isLinked={isLinked} />
                                <Badge
                                  variant="inline"
                                  size="small"
                                  color="secondary"
                                  type="outlined"
                                  badgeContent={group.totalCount}
                                />
                                {isWholeIModelActive ? <Icon href={svgCheckmark} /> : null}
                              </span>
                            </ListItemButton>
                          </div>

                          <div className="pi10-popover-imodel-body">
                            {group.isOverLimit ? (
                              <Typography variant="caption-md" color="textSecondary" className="pi10-popover-status">
                                {group.totalCount} elements selected (over limit)
                              </Typography>
                            ) : group.isLoading && group.elements.length === 0 ? (
                              <Typography variant="caption-md" color="textSecondary" className="pi10-popover-status">
                                Loading {group.totalCount} {group.totalCount === 1 ? "element" : "elements"}…
                              </Typography>
                            ) : (
                              <Tree.Root
                                className="pi10-tree"
                                aria-label={`Elements in ${group.iModel.name} grouped by class`}
                              >
                                {group.classGroups.flatMap((clsGroup, clsIdx) => {
                                  const classKey = `${group.iModel.id}:${clsGroup.className}`;
                                  const isExpanded = Boolean(expandedClassGroups[classKey]);
                                  const nodes: React.ReactElement[] = [
                                    <Tree.Item
                                      key={classKey}
                                      className="pi10-tree-item"
                                      aria-level={1}
                                      aria-posinset={clsIdx + 1}
                                      aria-setsize={group.classGroups.length}
                                      icon={svgCategory}
                                      expanded={isExpanded}
                                      onExpandedChange={(next) => setClassGroupExpanded(classKey, next)}
                                      label={
                                        <span
                                          className="pi10-tree-class-label"
                                          title={`${clsGroup.className} (${clsGroup.elements.length})`}
                                        >
                                          <Typography variant="body-sm" className="pi2-truncate" render={<span />}>
                                            {clsGroup.className}
                                          </Typography>
                                          <Badge
                                            variant="inline"
                                            size="small"
                                            color="secondary"
                                            type="outlined"
                                            badgeContent={clsGroup.elements.length}
                                          />
                                        </span>
                                      }
                                    />,
                                  ];

                                  if (isExpanded) {
                                    clsGroup.elements.forEach((el, elIdx) => {
                                      const isElementActive =
                                        !isDrilledOutsideSelection &&
                                        ((activeScope.kind === "element" && activeScope.elementId === el.id) ||
                                          (activeScope.kind === "imodel" &&
                                            activeScope.imodelId === group.iModel.id &&
                                            group.elements.length === 1));

                                      nodes.push(
                                        <Tree.Item
                                          key={el.id}
                                          className="pi10-tree-item"
                                          aria-level={2}
                                          aria-posinset={elIdx + 1}
                                          aria-setsize={clsGroup.elements.length}
                                          selected={isElementActive}
                                          onSelectedChange={() => {
                                            setSelectionListOpen(false);
                                            if (group.elements.length === 1) {
                                              onSelectIModelAll(group.iModel.id);
                                            } else {
                                              onSelectElementFromDropdown(group.iModel.id, el.id);
                                            }
                                          }}
                                          label={
                                            <span
                                              className="pi10-tree-element-label"
                                              title={`${el.label} (${el.className})`}
                                            >
                                              <Typography variant="body-sm" className="pi2-truncate" render={<span />}>
                                                {el.label}
                                              </Typography>
                                            </span>
                                          }
                                        />,
                                      );
                                    });
                                  }

                                  return nodes;
                                })}
                              </Tree.Root>
                            )}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                }
              >
                <Button
                  variant="outlined"
                  size="small"
                  className="pi10-selector-btn"
                  endIcon={<Icon href={selectionListOpen ? svgChevronUp : svgChevronDown} />}
                  aria-expanded={selectionListOpen}
                  aria-haspopup="dialog"
                  aria-label={selectorAriaLabel}
                  title={selectorAriaLabel}
                >
                  <Typography variant="subtitle-sm" className="pi2-truncate" render={<span />}>
                    {dropdownTitle}
                  </Typography>
                </Button>
              </Popover>
            </>
          ) : (
            <Typography
              variant="subtitle-sm"
              render={<h2 />}
              className="pi2-truncate pi10-static-title"
              title={dropdownTitle}
            >
              {dropdownTitle}
            </Typography>
          )}

          {/* Active iModel Provenance directly next to the elements selector */}
          <ActiveIModelProvenance iModel={activeIModel} />
        </div>

        <DropdownMenu.Provider placement="bottom-end">
          <DropdownMenu.Button
            render={
              <IconButton size="small" variant="icon" label="Property options">
                <Icon href={svgMoreHorizontal} />
              </IconButton>
            }
          />
          <DropdownMenu.Content>
            <DropdownMenu.Item
              label={hideEmpty ? "Show empty properties" : "Hide empty properties"}
              icon={hideEmpty ? svgVisibilityShow : svgVisibilityHide}
              onClick={onToggleHideEmpty}
            />
            <DropdownMenu.Item label="Expand all categories" icon={svgRowsExpandAll} onClick={onExpandAll} />
            <DropdownMenu.Item label="Collapse all categories" icon={svgRowsCollapseAll} onClick={onCollapseAll} />
          </DropdownMenu.Content>
        </DropdownMenu.Provider>
      </div>

      {/* Quiet Metadata Line */}
      <div className="pi2-meta-row pi10-meta-row">
        <Typography variant="caption-md" color="textSecondary" className="pi2-truncate" render={<span />}>
          {classSummary}
        </Typography>
        {imodelGroups.length > 1 ? (
          <>
            <span className="pi2-meta-sep" aria-hidden="true">
              ·
            </span>
            <Typography
              variant="caption-md"
              color="textSecondary"
              className="pi2-truncate pi2-value-tabular"
              render={<span />}
            >
              {imodelGroups.length} iModels selected ({totalSelectedAcrossIModels} total)
            </Typography>
          </>
        ) : null}
      </div>

      {/* Compact Single-Row Search + StrataKit ToggleButton for Hide Empty */}
      {!hideSearchRow ? (
        <div className="pi2-search-row pi10-search-row">
          <TextField
            size="small"
            className="pi2-search-field"
            placeholder="Search properties…"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && searchQuery) {
                event.stopPropagation();
                onSearchChange("");
              }
            }}
            slotProps={{
              htmlInput: { "aria-label": "Search properties" },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Icon href={svgSearch} />
                  </InputAdornment>
                ),
                endAdornment: searchQuery ? (
                  <InputAdornment position="end">
                    <IconButton size="small" variant="icon" label="Clear search" onClick={() => onSearchChange("")}>
                      <Icon href={svgDismiss} />
                    </IconButton>
                  </InputAdornment>
                ) : undefined,
              },
            }}
          />
          <ToggleButton
            size="small"
            value="hide-empty"
            selected={hideEmpty}
            onChange={onToggleHideEmpty}
            label="Hide empty properties"
          >
            <Icon href={hideEmpty ? svgVisibilityHide : svgVisibilityShow} />
          </ToggleButton>
        </div>
      ) : null}
    </header>
  );
}
