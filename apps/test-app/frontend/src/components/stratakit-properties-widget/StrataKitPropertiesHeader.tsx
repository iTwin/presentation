/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useMemo, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { InstanceKey } from "@itwin/presentation-shared";
import {
  Badge,
  Divider,
  IconButton,
  ListItemButton,
  ListItemText,
  ListSubheader,
  Menu,
  MenuItem,
  Popover as MuiPopover,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgBISElementLarge } from "@stratakit/icons/bis-element";
import { svgCategory } from "@stratakit/icons/category";
import { svgCheckmark } from "@stratakit/icons/checkmark";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronUp } from "@stratakit/icons/chevron-up";
import { svgCursorClick } from "@stratakit/icons/cursor-click";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgLink } from "@stratakit/icons/link";
import { svgRowsCollapseAll } from "@stratakit/icons/rows-collapse-all";
import { svgRowsExpandAll } from "@stratakit/icons/rows-expand-all";
import { svgSettings } from "@stratakit/icons/settings";
import { Icon } from "@stratakit/mui";
import { unstable_Popover as StrataPopover, Tree } from "@stratakit/structures";
import { BisCoreInstanceIcon, InstanceTooltipContent } from "../content-properties-widget/BisCoreIcons";
import { getInstanceKeyString } from "./InstanceLabels";
import { translate } from "./Translate";

import type { ReactElement, ReactNode } from "react";
import type { BisCoreIcon } from "../content-properties-widget/BisCoreIcons";
import type { ElementsView } from "./ElementViews";
import type {
  ActiveScope,
  IModelElementOption,
  IModelSelectionGroup,
  SelectedIModelInfo,
} from "./MultiIModelSelection";

const MAX_BREAKDOWN_TOOLTIP_ITEMS = 8;

export type PropertiesTab = "properties" | "relationships";

export interface NavigationHistoryEntry {
  key: InstanceKey;
  label: string;
  classLabel?: string;
  icon?: BisCoreIcon;
  via?: string;
}

export interface RootSelectionSummary {
  label: string;
  classLabel?: string;
  icon?: BisCoreIcon;
  isMulti: boolean;
  count: number;
}

export interface StrataKitPropertiesHeaderProps {
  /** Displayed title for the currently inspected element or multi-selection. */
  title: string;
  /** Display class label for a single element or single-class selection. */
  classLabel?: string;
  /** BisCore icon for the displayed element or single-class selection. */
  activeIcon?: BisCoreIcon;
  /** True when currently displaying properties of multiple elements. */
  isMulti: boolean;
  /** Class breakdown sorted by count desc, then label asc; used for multi-selection metadata popover. */
  classBreakdown?: ReadonlyArray<{ label: string; count: number }>;
  /** Active iModel whose selection or navigated element is currently displayed. */
  activeIModel: SelectedIModelInfo;
  /** All selected iModels and their lazily-resolved level-0 elements for the V10 selector popover. */
  imodelGroups: readonly IModelSelectionGroup[];
  /** Current selection scope (whole iModel or a single element drilled into from multi-selection). */
  activeScope: ActiveScope;
  /** Stack of navigated elements on top of the active scope. */
  navigationStack: readonly NavigationHistoryEntry[];
  /** Summary of the active iModel's level-0 root selection. */
  rootSelection: RootSelectionSummary;
  /** Optional key of the single-element root selection for exact "Selected in app" matching. */
  rootKey?: InstanceKey;
  /** Key of the currently displayed single element, if inspecting a single element. */
  currentKey?: InstanceKey;
  /** Navigates one step back (pops `navigationStack`, or returns from single-element scope to whole iModel). */
  onGoBack: () => void;
  /** Jumps directly to a history point (`-1` returns to root whole-iModel selection, `0..n-1` to stack depth). */
  onJumpToHistory: (index: number) => void;
  /** Selects the currently displayed single element as the app's level-0 selection. */
  onSelectInApp?: () => void;
  /** Selects all level-0 elements of the specified iModel. */
  onSelectIModelAll: (imodelKey: string) => void;
  /** Drills into a specific level-0 element from the V10 elements selector dropdown. */
  onSelectElementFromDropdown: (imodelKey: string, key: InstanceKey) => void;
  /** Notifies the parent when the V10 elements selector popover opens or closes. */
  onSelectorOpenChange?: (open: boolean) => void;
  /** Whether the Relationships tab should be disabled (e.g. when multiple elements are selected). */
  relationshipsDisabled: boolean;
  activeTab: PropertiesTab;
  onTabChange: (tab: PropertiesTab) => void;
  /** ID prefix used to link tabs with their `tabpanel` via `id` and `aria-controls`. */
  tabIdPrefix: string;
  /** ID of the controlled tab panel element. */
  tabPanelId: string;
  relationshipsCount?: number;
  /** Whether Expand all / Collapse all buttons in the toolbar are enabled. */
  canExpandCollapse: boolean;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  isEditing: boolean;
  onEditingChange: (editing: boolean) => void;
  /** Active multi-selection display mode (`merged`, `class`, or `separate`). */
  elementsView: ElementsView;
  /** Available multi-selection display modes (empty when inspecting a single element). */
  elementsViews: readonly ElementsView[];
  onElementsViewChange: (view: ElementsView) => void;
  /** When true on multi-selection, shows only properties whose values differ. */
  onlyDifferences: boolean;
  onOnlyDifferencesChange: (onlyDifferences: boolean) => void;
  /** Number of differing properties in the current multi-selection (undefined for single element). */
  differingCount?: number;
  showEmptyValues: boolean;
  onShowEmptyValuesChange: (show: boolean) => void;
  sampleNestedValues: boolean;
  onSampleNestedValuesChange: (enabled: boolean) => void;
}

interface ElementClassGroup {
  classLabel: string;
  elements: IModelElementOption[];
}

function groupElementsByClassLabel(elements: readonly IModelElementOption[]): ElementClassGroup[] {
  const byClass = new Map<string, IModelElementOption[]>();
  for (const el of elements) {
    const bucket = byClass.get(el.classLabel);
    if (bucket) {
      bucket.push(el);
    } else {
      byClass.set(el.classLabel, [el]);
    }
  }
  return [...byClass.entries()]
    .sort((lhs, rhs) => rhs[1].length - lhs[1].length || lhs[0].localeCompare(rhs[0]))
    .map(([classLabel, list]) => ({ classLabel, elements: list }));
}

function isSoleLevel0Selection(activeIModel: SelectedIModelInfo, key: InstanceKey | undefined): boolean {
  return (
    key !== undefined &&
    activeIModel.baseSelectedCount === 1 &&
    activeIModel.selectedKeys.length === 1 &&
    InstanceKey.equals(activeIModel.selectedKeys[0], key)
  );
}

/**
 * Canonical StrataKit role Badge used inside the V10 elements selector sticky iModel headers.
 */
function IModelRoleBadge({ isLinked }: { isLinked: boolean }) {
  return (
    <Badge
      variant="inline"
      size="small"
      color={isLinked ? "info" : "secondary"}
      type={isLinked ? "muted" : "outlined"}
      badgeContent={
        <span className="StrataKitPropertiesHeader-roleBadgeInner">
          {isLinked ? <Icon href={svgLink} /> : null}
          <span>{isLinked ? "Linked" : "Primary"}</span>
        </span>
      }
    />
  );
}

/**
 * Combined multi-iModel properties header pairing Experiment 3's V10 Elements Selector
 * with Experiment 1's Navigation History controls, BisCore icons, multi-selection class breakdown, and tabs.
 */
export function StrataKitPropertiesHeader(props: StrataKitPropertiesHeaderProps) {
  const {
    title,
    classLabel,
    activeIcon,
    isMulti,
    classBreakdown,
    activeIModel,
    imodelGroups,
    activeScope,
    navigationStack,
    rootSelection,
    rootKey,
    currentKey,
    onGoBack,
    onJumpToHistory,
    onSelectInApp,
    onSelectIModelAll,
    onSelectElementFromDropdown,
    onSelectorOpenChange,
    relationshipsDisabled,
    activeTab,
    onTabChange,
    tabIdPrefix,
    tabPanelId,
    relationshipsCount,
    canExpandCollapse,
    onExpandAll,
    onCollapseAll,
    isEditing,
    onEditingChange,
    elementsView,
    elementsViews,
    onElementsViewChange,
    onlyDifferences,
    onOnlyDifferencesChange,
    differingCount,
    showEmptyValues,
    onShowEmptyValuesChange,
    sampleNestedValues,
    onSampleNestedValuesChange,
  } = props;

  const [selectionListOpen, setSelectionListOpen] = useState(false);
  const [expandedClassGroups, setExpandedClassGroups] = useState<Record<string, boolean>>({});
  const [historyAnchor, setHistoryAnchor] = useState<HTMLElement>();
  const [breakdownAnchor, setBreakdownAnchor] = useState<HTMLElement>();

  const handleSetSelectionListOpen = useCallback(
    (nextOpen: boolean) => {
      setSelectionListOpen(nextOpen);
      onSelectorOpenChange?.(nextOpen);
    },
    [onSelectorOpenChange],
  );

  const setClassGroupExpanded = useCallback((groupKey: string, expanded: boolean) => {
    setExpandedClassGroups((prev) => ({ ...prev, [groupKey]: expanded }));
  }, []);

  const totalSelectedAcrossIModels = useMemo(
    () =>
      imodelGroups.length > 0
        ? imodelGroups.reduce((sum, group) => sum + group.totalCount, 0)
        : activeIModel.baseSelectedCount,
    [imodelGroups, activeIModel.baseSelectedCount],
  );

  const showElementsDropdown = totalSelectedAcrossIModels > 1 || imodelGroups.length > 1;
  const isNavigated = navigationStack.length > 0;

  const groupedWithClasses = useMemo(
    () => imodelGroups.map((group) => ({ ...group, classGroups: groupElementsByClassLabel(group.elements) })),
    [imodelGroups],
  );

  const displayedSingleKey =
    currentKey ?? (navigationStack.length > 0 ? navigationStack[navigationStack.length - 1].key : undefined);

  const isCurrentSelectedInApp = isSoleLevel0Selection(activeIModel, displayedSingleKey);
  const isDisplayedSelectedInApp = isCurrentSelectedInApp || (!isNavigated && activeScope.kind === "imodel");

  const isRootSelectedInApp = useMemo(() => {
    if (rootKey) {
      return isSoleLevel0Selection(activeIModel, rootKey);
    }
    if (rootSelection.isMulti) {
      return activeIModel.baseSelectedCount > 1 && activeIModel.baseSelectedCount === rootSelection.count;
    }
    return false;
  }, [activeIModel, rootKey, rootSelection]);

  const hasAppSelectionInHistory = useMemo(() => {
    if (isRootSelectedInApp) {
      return true;
    }
    for (let i = 0; i < navigationStack.length - 1; i++) {
      if (isSoleLevel0Selection(activeIModel, navigationStack[i].key)) {
        return true;
      }
    }
    return false;
  }, [isRootSelectedInApp, navigationStack, activeIModel]);

  const backLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.back", { defaultValue: "Back" });
  const historyLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.navigation-history", {
    defaultValue: "Navigation history",
  });
  const initialSelectionLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.initial-selection", {
    defaultValue: "Initial selection",
  });
  const selectedInAppLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.selected-in-app", {
    defaultValue: "Selected in app",
  });
  const selectInAppLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.select-in-app", {
    defaultValue: "Select in app",
  });

  const backTooltip = useMemo(() => {
    if (navigationStack.length > 1) {
      const prev = navigationStack[navigationStack.length - 2];
      const isPrevSelected = isSoleLevel0Selection(activeIModel, prev.key);
      return (
        <InstanceTooltipContent
          icon={
            prev.icon ? (
              <Icon className="StrataKitPropertiesHeader-historyItemIcon" href={prev.icon.regular} />
            ) : (
              <BisCoreInstanceIcon instanceKey={prev.key} />
            )
          }
          label={prev.label}
          classLabel={prev.classLabel}
          hint={isPrevSelected ? `${selectedInAppLabel} · ${backLabel}` : backLabel}
        />
      );
    }
    return (
      <InstanceTooltipContent
        icon={
          rootSelection.icon ? (
            <Icon className="StrataKitPropertiesHeader-historyItemIcon" href={rootSelection.icon.regular} />
          ) : undefined
        }
        label={rootSelection.label}
        classLabel={rootSelection.classLabel}
        hint={isRootSelectedInApp ? `${selectedInAppLabel} · ${backLabel}` : backLabel}
      />
    );
  }, [navigationStack, activeIModel, rootSelection, isRootSelectedInApp, selectedInAppLabel, backLabel]);

  const selectorAriaLabel = `Selected elements (${totalSelectedAcrossIModels}) — change selection`;
  const identityIconHref = activeIcon?.large ?? svgBISElementLarge;

  const breakdown = isMulti && classBreakdown && classBreakdown.length > 1 ? classBreakdown : undefined;
  const metadataClassText = isMulti
    ? breakdown
      ? IModelApp.localization.getLocalizedString("Sample:property-grid.selected-types-count", {
          count: breakdown.length,
          defaultValue: `${breakdown.length} types`,
        })
      : (classBreakdown?.[0]?.label ?? classLabel)
    : classLabel;

  const historyAccessibleLabel = hasAppSelectionInHistory ? `${historyLabel} (${selectedInAppLabel})` : historyLabel;

  return (
    <header className="StrataKitPropertiesHeader">
      <div className="StrataKitPropertiesHeader-identityRow">
        <div className="StrataKitPropertiesHeader-identityMain">
          <Icon
            key={identityIconHref}
            className="StrataKitPropertiesHeader-identityIcon"
            href={identityIconHref}
            size="large"
          />
          <div className="StrataKitPropertiesHeader-identityText">
            <Typography
              variant="subtitle-sm"
              render={<h2 />}
              className="StrataKitPropertiesHeader-truncate StrataKitPropertiesHeader-staticTitle"
              title={title}
            >
              {title || "\u00A0"}
            </Typography>
            <div className="StrataKitPropertiesHeader-metaRow">
              {metadataClassText ? (
                breakdown ? (
                  <>
                    <Tooltip
                      describeChild
                      title={
                        breakdownAnchor ? (
                          ""
                        ) : (
                          <SelectionClassBreakdown breakdown={breakdown} maxItems={MAX_BREAKDOWN_TOOLTIP_ITEMS} />
                        )
                      }
                      placement="bottom-start"
                    >
                      <button
                        type="button"
                        className="StrataKitPropertiesHeader-classTrigger"
                        aria-haspopup="dialog"
                        aria-expanded={Boolean(breakdownAnchor)}
                        onClick={(event) => setBreakdownAnchor(event.currentTarget)}
                      >
                        <Typography variant="caption-md" color="textSecondary" noWrap render={<span />}>
                          {metadataClassText}
                        </Typography>
                      </button>
                    </Tooltip>
                    <MuiPopover
                      open={Boolean(breakdownAnchor)}
                      anchorEl={breakdownAnchor}
                      onClose={() => setBreakdownAnchor(undefined)}
                      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
                    >
                      <div className="StrataKitPropertiesHeader-classBreakdownPopover">
                        <SelectionClassBreakdown breakdown={breakdown} />
                      </div>
                    </MuiPopover>
                  </>
                ) : (
                  <Typography
                    variant="caption-md"
                    color="textSecondary"
                    className="StrataKitPropertiesHeader-truncate"
                    title={metadataClassText}
                    render={<span />}
                  >
                    {metadataClassText}
                  </Typography>
                )
              ) : (
                <Typography variant="caption-md" color="textSecondary" aria-hidden="true" render={<span />}>
                  {"\u00A0"}
                </Typography>
              )}
            </div>
          </div>

          {showElementsDropdown ? (
            <StrataPopover
              open={selectionListOpen}
              setOpen={handleSetSelectionListOpen}
              placement="bottom-start"
              content={
                <div className="StrataKitPropertiesHeader-popoverPanel" aria-label="Selected iModels and elements">
                  {groupedWithClasses.map((group) => {
                    const isWholeIModelActive =
                      !isNavigated && activeScope.kind === "imodel" && activeScope.imodelKey === group.info.key;
                    const isLinked = !group.info.isPrimary;
                    const roleLabel = isLinked ? "Linked" : "Primary";
                    const count = group.totalCount;

                    return (
                      <section
                        key={group.info.key}
                        className="StrataKitPropertiesHeader-popoverSection"
                        aria-label={`${group.info.name} (${roleLabel} iModel)`}
                      >
                        <div className="StrataKitPropertiesHeader-popoverIModelHeader">
                          <ListItemButton
                            selected={isWholeIModelActive}
                            aria-current={isWholeIModelActive ? "true" : undefined}
                            className="StrataKitPropertiesHeader-popoverIModelBtn"
                            title={`${group.info.name} (${roleLabel} iModel) — select all ${count} ${count === 1 ? "element" : "elements"}`}
                            onClick={() => {
                              handleSetSelectionListOpen(false);
                              onSelectIModelAll(group.info.key);
                            }}
                          >
                            <span className="StrataKitPropertiesHeader-popoverIModelName">
                              <span className="StrataKitPropertiesHeader-provenanceIcon" aria-hidden="true">
                                <Icon href={svgIModel} />
                              </span>
                              <Typography
                                variant="subtitle-sm"
                                className="StrataKitPropertiesHeader-truncate"
                                render={<span />}
                              >
                                {group.info.name}
                              </Typography>
                            </span>
                            <span className="StrataKitPropertiesHeader-popoverIModelMeta">
                              <IModelRoleBadge isLinked={isLinked} />
                              <Badge
                                variant="inline"
                                size="small"
                                color="secondary"
                                type="outlined"
                                badgeContent={count}
                              />
                              {isWholeIModelActive ? <Icon href={svgCheckmark} aria-hidden="true" /> : null}
                            </span>
                          </ListItemButton>
                        </div>

                        <div className="StrataKitPropertiesHeader-popoverBody">
                          {group.isOverLimit ? (
                            <Typography
                              variant="caption-md"
                              color="textSecondary"
                              className="StrataKitPropertiesHeader-popoverStatus"
                            >
                              {count} elements selected (over limit)
                            </Typography>
                          ) : group.isLoading && group.elements.length === 0 ? (
                            <Typography
                              variant="caption-md"
                              color="textSecondary"
                              className="StrataKitPropertiesHeader-popoverStatus"
                            >
                              Loading {count} {count === 1 ? "element" : "elements"}…
                            </Typography>
                          ) : (
                            <Tree.Root
                              className="StrataKitPropertiesHeader-tree"
                              aria-label={`Elements in ${group.info.name} grouped by class`}
                            >
                              {group.classGroups.flatMap((clsGroup, clsIdx) => {
                                const classKey = `${group.info.key}:${clsGroup.classLabel}`;
                                const isExpanded = Boolean(expandedClassGroups[classKey]);
                                const nodes: ReactElement[] = [
                                  <Tree.Item
                                    key={classKey}
                                    className="StrataKitPropertiesHeader-treeItem"
                                    aria-level={1}
                                    aria-posinset={clsIdx + 1}
                                    aria-setsize={group.classGroups.length}
                                    icon={svgCategory}
                                    expanded={isExpanded}
                                    onExpandedChange={(next) => setClassGroupExpanded(classKey, next)}
                                    label={
                                      <span
                                        className="StrataKitPropertiesHeader-treeClassLabel"
                                        title={`${clsGroup.classLabel} (${clsGroup.elements.length})`}
                                      >
                                        <Typography
                                          variant="body-sm"
                                          className="StrataKitPropertiesHeader-truncate"
                                          render={<span />}
                                        >
                                          {clsGroup.classLabel}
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
                                      !isNavigated &&
                                      activeScope.kind === "element" &&
                                      activeScope.imodelKey === group.info.key &&
                                      InstanceKey.equals(activeScope.key, el.key);

                                    nodes.push(
                                      <Tree.Item
                                        key={`${group.info.key}:${getInstanceKeyString(el.key)}`}
                                        className="StrataKitPropertiesHeader-treeItem"
                                        aria-level={2}
                                        aria-posinset={elIdx + 1}
                                        aria-setsize={clsGroup.elements.length}
                                        selected={isElementActive}
                                        onSelectedChange={() => {
                                          handleSetSelectionListOpen(false);
                                          if (count === 1) {
                                            onSelectIModelAll(group.info.key);
                                          } else {
                                            onSelectElementFromDropdown(group.info.key, el.key);
                                          }
                                        }}
                                        label={
                                          <span
                                            className="StrataKitPropertiesHeader-treeElementLabel"
                                            title={`${el.label} (${el.classLabel})`}
                                          >
                                            <BisCoreInstanceIcon instanceKey={el.key} />
                                            <Typography
                                              variant="body-sm"
                                              className="StrataKitPropertiesHeader-truncate"
                                              render={<span />}
                                            >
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
              <IconButton
                className="StrataKitPropertiesHeader-selectorBtn"
                size="small"
                label={selectorAriaLabel}
                labelPlacement="bottom-start"
                aria-expanded={selectionListOpen}
                aria-haspopup="dialog"
              >
                <Icon href={selectionListOpen ? svgChevronUp : svgChevronDown} />
              </IconButton>
            </StrataPopover>
          ) : null}

          {isDisplayedSelectedInApp ? (
            <Badge
              className="StrataKitPropertiesHeader-selectedBadge"
              variant="inline"
              size="small"
              type="muted"
              color="info"
              badgeContent={selectedInAppLabel}
            />
          ) : null}
        </div>

        <SettingsMenu
          isEditing={isEditing}
          onEditingChange={onEditingChange}
          elementsView={elementsView}
          elementsViews={elementsViews}
          onElementsViewChange={onElementsViewChange}
          onlyDifferences={onlyDifferences}
          onOnlyDifferencesChange={onOnlyDifferencesChange}
          differingCount={differingCount}
          showEmptyValues={showEmptyValues}
          onShowEmptyValuesChange={onShowEmptyValuesChange}
          sampleNestedValues={sampleNestedValues}
          onSampleNestedValuesChange={onSampleNestedValuesChange}
        />
      </div>

      <div className="StrataKitPropertiesHeader-navRow">
        <div className="StrataKitPropertiesHeader-backGroup">
          {isNavigated ? (
            <Tooltip describeChild title={backTooltip} placement="bottom-start">
              <IconButton size="small" aria-label={backLabel} onClick={onGoBack}>
                <Icon href={svgArrowLeft} />
              </IconButton>
            </Tooltip>
          ) : (
            <IconButton size="small" label={backLabel} labelPlacement="bottom-start" disabled>
              <Icon href={svgArrowLeft} />
            </IconButton>
          )}
          <IconButton
            className="StrataKitPropertiesHeader-historyToggle"
            size="small"
            label={historyAccessibleLabel}
            labelPlacement="bottom-start"
            aria-haspopup="menu"
            aria-expanded={Boolean(historyAnchor)}
            disabled={!isNavigated}
            onClick={(event) => setHistoryAnchor(event.currentTarget)}
          >
            <Badge variant="dot" color="info" invisible={!isNavigated || !hasAppSelectionInHistory}>
              <Icon href={svgChevronDown} />
            </Badge>
          </IconButton>
          <Menu
            open={Boolean(historyAnchor) && isNavigated}
            anchorEl={historyAnchor}
            onClose={() => setHistoryAnchor(undefined)}
          >
            <HistoryPathItem
              label={rootSelection.label}
              classLabel={rootSelection.classLabel}
              icon={
                rootSelection.icon ? (
                  <Icon
                    key={rootSelection.icon.regular}
                    className="StrataKitPropertiesHeader-historyItemIcon"
                    href={rootSelection.icon.regular}
                  />
                ) : undefined
              }
              relationship={initialSelectionLabel}
              isPrimarySelection={isRootSelectedInApp}
              selectedTag={selectedInAppLabel}
              onClick={() => {
                setHistoryAnchor(undefined);
                onJumpToHistory(-1);
              }}
            />
            {navigationStack.map((entry, index) => {
              const isCurrent = index === navigationStack.length - 1;
              return (
                <HistoryPathItem
                  key={`${getInstanceKeyString(entry.key)}-${index}`}
                  label={entry.label}
                  classLabel={entry.classLabel}
                  icon={
                    entry.icon ? (
                      <Icon
                        key={entry.icon.regular}
                        className="StrataKitPropertiesHeader-historyItemIcon"
                        href={entry.icon.regular}
                      />
                    ) : (
                      <BisCoreInstanceIcon instanceKey={entry.key} />
                    )
                  }
                  relationship={entry.via}
                  isPrimarySelection={isSoleLevel0Selection(activeIModel, entry.key)}
                  isCurrent={isCurrent}
                  selectedTag={selectedInAppLabel}
                  onClick={() => {
                    setHistoryAnchor(undefined);
                    if (!isCurrent) {
                      onJumpToHistory(index);
                    }
                  }}
                />
              );
            })}
          </Menu>
        </div>

        <Divider orientation="vertical" flexItem render={<div />} role="presentation" />

        <div className="StrataKitPropertiesHeader-navAction">
          <IconButton
            size="small"
            label={isCurrentSelectedInApp ? selectedInAppLabel : selectInAppLabel}
            labelPlacement="bottom-start"
            disabled={!isNavigated || !displayedSingleKey || isCurrentSelectedInApp || !onSelectInApp}
            onClick={onSelectInApp}
          >
            <Icon href={svgCursorClick} />
          </IconButton>
        </div>

        <div className="StrataKitPropertiesHeader-expandGroup">
          <IconButton
            size="small"
            label={translate("expand-all")}
            labelPlacement="bottom-start"
            disabled={!canExpandCollapse}
            onClick={onExpandAll}
          >
            <Icon href={svgRowsExpandAll} />
          </IconButton>
          <IconButton
            size="small"
            label={translate("collapse-all")}
            labelPlacement="bottom-start"
            disabled={!canExpandCollapse}
            onClick={onCollapseAll}
          >
            <Icon href={svgRowsCollapseAll} />
          </IconButton>
        </div>
      </div>

      <Tabs
        className="StrataKitPropertiesHeader-tabs"
        aria-label="Property views"
        size="small"
        value={relationshipsDisabled ? "properties" : activeTab}
        onChange={(_, value: PropertiesTab) => onTabChange(value)}
      >
        <Tab id={`${tabIdPrefix}-properties`} aria-controls={tabPanelId} value="properties" label="Properties" />
        <Tab
          id={`${tabIdPrefix}-relationships`}
          aria-controls={tabPanelId}
          value="relationships"
          disabled={relationshipsDisabled}
          label={
            <span className="StrataKitPropertiesHeader-tabLabel">
              <span>Relationships</span>
              {!relationshipsDisabled && relationshipsCount !== undefined ? (
                <Badge variant="inline" size="small" color="secondary" type="muted" badgeContent={relationshipsCount} />
              ) : null}
            </span>
          }
        />
      </Tabs>
    </header>
  );
}

function HistoryPathItem(props: {
  label: string;
  classLabel?: string;
  icon?: ReactNode;
  relationship?: string;
  isPrimarySelection: boolean;
  isCurrent?: boolean;
  selectedTag: string;
  onClick: () => void;
}) {
  const { label, classLabel, icon, relationship, isPrimarySelection, isCurrent, selectedTag, onClick } = props;
  return (
    <MenuItem
      className="StrataKitPropertiesHeader-historyItem"
      selected={isCurrent}
      aria-current={isCurrent ? "page" : undefined}
      onClick={onClick}
    >
      {relationship && relationship !== label ? (
        <Typography variant="caption-md" color={isCurrent ? undefined : "textSecondary"}>
          {relationship}
        </Typography>
      ) : null}
      <Stack direction="row" className="StrataKitPropertiesHeader-historyItemContent">
        {icon}
        <Stack className="StrataKitPropertiesHeader-historyItemText">
          <div className="StrataKitPropertiesHeader-historyItemLabel">
            <Typography variant={isCurrent ? "subtitle-md" : "body-md"} render={<div />}>
              {label}
            </Typography>
            {isPrimarySelection ? (
              <Badge variant="inline" size="small" type="muted" color="info" badgeContent={selectedTag} />
            ) : null}
          </div>
          {classLabel ? (
            <Typography variant="caption-md" color={isCurrent ? undefined : "textSecondary"}>
              {classLabel}
            </Typography>
          ) : null}
        </Stack>
      </Stack>
    </MenuItem>
  );
}

function SelectionClassBreakdown(props: {
  breakdown: ReadonlyArray<{ label: string; count: number }>;
  maxItems?: number;
}) {
  const { breakdown, maxItems } = props;
  const visible = maxItems !== undefined ? breakdown.slice(0, maxItems) : breakdown;
  const remaining = breakdown.length - visible.length;
  return (
    <div className="StrataKitPropertiesHeader-classBreakdown">
      {visible.map(({ label, count }) => (
        <div key={label} className="StrataKitPropertiesHeader-classBreakdownRow">
          <Typography variant="caption-md" render={<span />}>
            {label}
          </Typography>
          <Typography variant="caption-md" color="textSecondary" render={<span />}>
            {count.toLocaleString()}
          </Typography>
        </div>
      ))}
      {remaining > 0 ? (
        <Typography variant="caption-md" color="textSecondary" render={<div />}>
          {`and ${remaining} more`}
        </Typography>
      ) : null}
    </div>
  );
}

function SettingsMenu(props: {
  isEditing: boolean;
  onEditingChange: (editing: boolean) => void;
  elementsView: ElementsView;
  elementsViews: readonly ElementsView[];
  onElementsViewChange: (view: ElementsView) => void;
  onlyDifferences: boolean;
  onOnlyDifferencesChange: (onlyDifferences: boolean) => void;
  differingCount?: number;
  showEmptyValues: boolean;
  onShowEmptyValuesChange: (show: boolean) => void;
  sampleNestedValues: boolean;
  onSampleNestedValuesChange: (enabled: boolean) => void;
}) {
  const {
    isEditing,
    onEditingChange,
    elementsView,
    elementsViews,
    onElementsViewChange,
    onlyDifferences,
    onOnlyDifferencesChange,
    differingCount,
    showEmptyValues,
    onShowEmptyValuesChange,
    sampleNestedValues,
    onSampleNestedValuesChange,
  } = props;
  const [anchor, setAnchor] = useState<HTMLElement>();
  const differencesDisabled = elementsViews.length === 0 || (differingCount === 0 && !onlyDifferences);
  const differencesChecked = !differencesDisabled && onlyDifferences;
  return (
    <>
      <IconButton
        size="small"
        label={translate("settings.label")}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <Icon href={svgSettings} />
      </IconButton>
      <Menu
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(undefined)}
        slotProps={{ list: { dense: true } }}
      >
        <MenuItem
          role="menuitemcheckbox"
          aria-checked={isEditing}
          selected={isEditing}
          onClick={() => onEditingChange(!isEditing)}
        >
          <ListItemText>{translate("edit-mode")}</ListItemText>
        </MenuItem>
        <MenuItem
          role="menuitemcheckbox"
          aria-checked={showEmptyValues}
          selected={showEmptyValues}
          onClick={() => onShowEmptyValuesChange(!showEmptyValues)}
        >
          <ListItemText>{translate("settings.show-empty-values")}</ListItemText>
        </MenuItem>
        <MenuItem
          role="menuitemcheckbox"
          aria-checked={differencesChecked}
          selected={differencesChecked}
          disabled={differencesDisabled}
          onClick={() => onOnlyDifferencesChange(!onlyDifferences)}
        >
          <ListItemText>
            {differingCount !== undefined ? (
              <span className="StrataKitPropertiesHeader-tabLabel">
                <span>{translate("only-differences")}</span>
                <Badge variant="inline" size="small" color="secondary" type="muted" badgeContent={differingCount} />
              </span>
            ) : (
              translate("only-differences")
            )}
          </ListItemText>
        </MenuItem>
        <MenuItem
          role="menuitemcheckbox"
          aria-checked={sampleNestedValues}
          selected={sampleNestedValues}
          title={translate("experiments.sample-values-description")}
          onClick={() => onSampleNestedValuesChange(!sampleNestedValues)}
        >
          <ListItemText>{translate("experiments.sample-values")}</ListItemText>
        </MenuItem>
        <Divider />
        <ListSubheader className="StrataKitPropertiesHeader-menuHeader">
          {translate("elements-view.label")}
        </ListSubheader>
        {(["merged", "class", "separate"] as const).map((candidate) => {
          const isAvailable = elementsViews.includes(candidate);
          const isSelected = isAvailable && elementsView === candidate;
          return (
            <MenuItem
              key={candidate}
              role="menuitemradio"
              aria-checked={isSelected}
              selected={isSelected}
              disabled={!isAvailable}
              onClick={() => onElementsViewChange(candidate)}
            >
              <ListItemText>{translate(`elements-view.${candidate}`)}</ListItemText>
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
}
