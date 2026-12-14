/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { IModelApp } from "@itwin/core-frontend";
import {
  createIModelInstanceLabelSelectClauseFactory,
  createDefaultValueFormatter,
  formatConcatenatedValue,
  getClass,
  normalizeFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import { Selectable, Selectables } from "@itwin/unified-selection";
import {
  Badge,
  Divider,
  IconButton,
  Menu,
  MenuItem,
  Popover,
  Stack,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgCursorClick } from "@stratakit/icons/cursor-click";
import { Icon } from "@stratakit/mui";
import { getBisCoreInstanceIcon, getInstanceClassLabel, InstanceTooltipContent } from "./BisCoreIcons";
import { WidgetSettingsButton } from "./WidgetSettings";

import type {
  ECSchemaProvider,
  ECSqlQueryExecutor,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";
import type { SelectionStorage } from "@itwin/unified-selection";
import type { BisCoreIcon } from "./BisCoreIcons";
import type { WidgetSettings } from "./WidgetSettings";

/** Selection change source used by `InstanceKeyValueRenderer` from `@itwin/presentation-components` when a navigation link is clicked. */
export const NAVIGATION_LINK_SOURCE = "InstanceKeyValueRenderer";
const WIDGET_SOURCE = "ContentPropertiesWidget";
export const NAVIGATION_SELECTION_LEVEL = 1;
export const PROPERTIES_TAB_ID = "content-properties-tab-properties";
export const RELATED_TAB_ID = "content-properties-tab-related";
export const TAB_PANEL_ID = "content-properties-tabpanel";

const labelFormatter = createDefaultValueFormatter();
const MAX_BREAKDOWN_TOOLTIP_ITEMS = 8;

type ImodelAccess = ECSqlQueryExecutor & ECSchemaProvider;

export interface InstanceInfo {
  key: InstanceKey;
  label: string;
  classLabel: string;
  icon: BisCoreIcon;
}

export interface SelectionClassSummary {
  subtitle: string;
  icon?: BisCoreIcon;
  /** Sorted by count descending, then label ascending; present when 2+ classes are selected. */
  breakdown?: ReadonlyArray<{ label: string; count: number }>;
}

/** A selection replaced by a navigation link click. */
interface HistoryEntry {
  selectables: Selectable[];
  count: number;
  info?: InstanceInfo;
  multiSummary?: SelectionClassSummary;
  /** Relationship role or fallback property label of the link followed to leave this selection. */
  via?: string;
}

const EMPTY_HISTORY: HistoryEntry[] = [];

export type PropertiesTab = "properties" | "related";

/**
 * Shows what the property grid displays: the selected instance and its class, and, after following navigation links,
 * how the user got there plus controls to go back.
 */
export function SelectionHeader(props: {
  imodelAccess: ImodelAccess & { imodelKey: string };
  selectionStorage: SelectionStorage;
  current: InstanceInfo | undefined;
  multiSummary?: SelectionClassSummary;
  isRefreshing: boolean;
  selectedInstancesCount: number;
  activeTab: PropertiesTab;
  onTabChange: (tab: PropertiesTab) => void;
  relatedCount?: number;
  settings: WidgetSettings;
  onSettingsChange: (settings: WidgetSettings) => void;
  mockEditsCount?: number;
  onResetMockEdits?: () => void;
  /** Returns the relationship role or fallback grid label for navigation to the given instance. */
  getNavigationPropertyLabel: (key: InstanceKey) => string | undefined;
}) {
  const history = useNavigationHistory(
    props.selectionStorage,
    props.imodelAccess.imodelKey,
    props.getNavigationPropertyLabel,
    props.current,
    props.multiSummary,
    props.selectedInstancesCount,
  );
  // The storage already points at the new selection while the grid still shows the previous one.
  const [entries, setEntries] = useState(history.entries);
  if (!props.isRefreshing && entries !== history.entries) {
    setEntries(history.entries);
  }
  const goTo = (index: number) => {
    if (!props.isRefreshing) {
      history.goTo(index);
    }
  };
  const current = props.current;
  const showSelection = props.selectedInstancesCount > 0;
  const imodelKey = props.imodelAccess.imodelKey;
  const isSelectedInApp = useSyncExternalStore(
    (notify) => props.selectionStorage.selectionChangeEvent.addListener(notify),
    () => !!current?.key && isSoleSelection(props.selectionStorage.getSelection({ imodelKey, level: 0 }), current.key),
  );
  const primarySelectionIndex = useSyncExternalStore(
    (notify) => props.selectionStorage.selectionChangeEvent.addListener(notify),
    () => {
      const primary = props.selectionStorage.getSelection({ imodelKey, level: 0 });
      return entries.findIndex((entry) => matchesSelection(primary, entry.selectables));
    },
  );

  const [breakdownAnchor, setBreakdownAnchor] = useState<HTMLElement>();
  const label = props.selectedInstancesCount > 1 ? getSelectedCountText(props.selectedInstancesCount) : current?.label;
  const subtitle = props.selectedInstancesCount > 1 ? props.multiSummary?.subtitle : current?.classLabel;
  const breakdown = props.selectedInstancesCount > 1 ? props.multiSummary?.breakdown : undefined;
  const activeIcon = props.selectedInstancesCount === 1 ? current?.icon : props.multiSummary?.icon;
  const selectInAppLabel = isSelectedInApp
    ? IModelApp.localization.getLocalizedString("Sample:property-grid.selected-in-app", {
        defaultValue: "Selected in app",
      })
    : IModelApp.localization.getLocalizedString("Sample:property-grid.select-in-app", {
        defaultValue: "Select in app",
      });

  return (
    <>
      {showSelection ? (
        <>
          <Stack direction="row" className="ContentPropertiesWidget-current">
            {activeIcon ? (
              <Icon
                key={activeIcon.large}
                className="ContentPropertiesWidget-current-icon"
                href={activeIcon.large}
                size="large"
              />
            ) : null}
            <Stack className="ContentPropertiesWidget-current-text">
              <div className="ContentPropertiesWidget-selected-label">
                <Typography variant="subtitle-md" render={<div />} noWrap title={label}>
                  {label}
                </Typography>
                {isSelectedInApp ? (
                  <Badge variant="inline" size="small" type="muted" color="info" badgeContent={selectInAppLabel} />
                ) : null}
              </div>
              {subtitle ? (
                breakdown ? (
                  <>
                    <Tooltip
                      describeChild
                      title={breakdownAnchor ? "" : <SelectionClassBreakdown breakdown={breakdown} />}
                      placement="bottom-start"
                    >
                      <button
                        type="button"
                        className="ContentPropertiesWidget-class-summary-trigger"
                        aria-haspopup="dialog"
                        aria-expanded={!!breakdownAnchor}
                        onClick={(event) => setBreakdownAnchor(event.currentTarget)}
                      >
                        <Typography variant="caption-md" color="textSecondary" noWrap render={<span />}>
                          {subtitle}
                        </Typography>
                      </button>
                    </Tooltip>
                    <Popover
                      open={!!breakdownAnchor && !!breakdown}
                      anchorEl={breakdownAnchor}
                      onClose={() => setBreakdownAnchor(undefined)}
                      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
                    >
                      <div className="ContentPropertiesWidget-class-breakdown-popover">
                        <SelectionClassBreakdown breakdown={breakdown} />
                      </div>
                    </Popover>
                  </>
                ) : (
                  <Typography variant="caption-md" color="textSecondary" noWrap title={subtitle}>
                    {subtitle}
                  </Typography>
                )
              ) : null}
            </Stack>
            <WidgetSettingsButton
              settings={props.settings}
              onChange={props.onSettingsChange}
              mockEditsCount={props.mockEditsCount}
              onResetMockEdits={props.onResetMockEdits}
            />
          </Stack>
          <Stack direction="row" className="ContentPropertiesWidget-toolbar">
            <HistoryControls
              entries={entries}
              active={{
                label: label ?? "",
                classLabel: subtitle,
                icon: activeIcon,
                isPrimarySelection: isSelectedInApp,
              }}
              primarySelectionIndex={primarySelectionIndex}
              disabled={props.isRefreshing}
              onSelect={goTo}
            />
            <Divider orientation="vertical" flexItem margin render={<div />} role="presentation" />
            <IconButton
              className="ContentPropertiesWidget-select-in-app"
              size="small"
              label={selectInAppLabel}
              labelPlacement="bottom-start"
              disabled={!current || isSelectedInApp || props.isRefreshing}
              onClick={() => {
                if (current) {
                  props.selectionStorage.replaceSelection({
                    imodelKey,
                    source: WIDGET_SOURCE,
                    level: 0,
                    selectables: [current.key],
                  });
                }
              }}
            >
              <Icon href={svgCursorClick} />
            </IconButton>
          </Stack>
          <Tabs
            className="ContentPropertiesWidget-view-tabs"
            aria-label="Property views"
            size="small"
            value={props.selectedInstancesCount === 1 ? props.activeTab : "properties"}
            onChange={(_, value: PropertiesTab) => props.onTabChange(value)}
          >
            <Tab id={PROPERTIES_TAB_ID} aria-controls={TAB_PANEL_ID} value="properties" label="Properties" />
            <Tab
              id={RELATED_TAB_ID}
              aria-controls={TAB_PANEL_ID}
              value="related"
              label={
                props.selectedInstancesCount === 1 && props.relatedCount !== undefined
                  ? `Relationships (${props.relatedCount})`
                  : "Relationships"
              }
              disabled={props.selectedInstancesCount !== 1}
            />
          </Tabs>
        </>
      ) : (
        <Stack direction="row" className="ContentPropertiesWidget-title">
          <WidgetSettingsButton
            settings={props.settings}
            onChange={props.onSettingsChange}
            mockEditsCount={props.mockEditsCount}
            onResetMockEdits={props.onResetMockEdits}
          />
        </Stack>
      )}
    </>
  );
}

/** Back button paired with a dropdown menu showing the full path from initial selection to active selection. */
function HistoryControls(props: {
  entries: HistoryEntry[];
  active: { label: string; classLabel?: string; icon?: BisCoreIcon; isPrimarySelection: boolean };
  primarySelectionIndex: number;
  disabled: boolean;
  onSelect: (index: number) => void;
}) {
  const { entries, active, primarySelectionIndex, disabled, onSelect } = props;
  const [anchor, setAnchor] = useState<HTMLElement>();
  const hasHistory = entries.length > 0;
  const lastEntry = entries.at(-1);
  const backLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.back", { defaultValue: "Back" });
  const historyLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.navigation-history", {
    defaultValue: "Navigation history",
  });
  const initialSelectionLabel = IModelApp.localization.getLocalizedString("Sample:property-grid.initial-selection", {
    defaultValue: "Initial selection",
  });
  const selectedHint = IModelApp.localization.getLocalizedString("Sample:property-grid.selected-in-app", {
    defaultValue: "Selected in app",
  });
  const historyAccessibleLabel = primarySelectionIndex >= 0 ? `${historyLabel} (${selectedHint})` : historyLabel;
  const lastLabel = lastEntry ? (lastEntry.info?.label ?? getSelectedCountText(lastEntry.count)) : undefined;
  const lastIcon = lastEntry?.info?.icon ?? lastEntry?.multiSummary?.icon;
  const lastClassLabel = lastEntry?.info?.classLabel ?? lastEntry?.multiSummary?.subtitle;
  const isLastPrimary = primarySelectionIndex === entries.length - 1;
  const backTooltip = lastEntry ? (
    <InstanceTooltipContent
      icon={lastIcon ? <Icon className="ContentPropertiesWidget-navigation-icon" href={lastIcon.regular} /> : undefined}
      label={lastLabel ?? ""}
      classLabel={lastClassLabel}
      hint={isLastPrimary ? `${selectedHint} · ${backLabel}` : backLabel}
    />
  ) : (
    backLabel
  );

  return (
    <div className="ContentPropertiesWidget-back-group">
      {hasHistory && !disabled ? (
        <Tooltip describeChild title={backTooltip} placement="bottom-start">
          <IconButton size="small" aria-label={backLabel} onClick={() => onSelect(entries.length - 1)}>
            <Icon href={svgArrowLeft} />
          </IconButton>
        </Tooltip>
      ) : (
        <IconButton size="small" label={backLabel} labelPlacement="bottom-start" disabled>
          <Icon href={svgArrowLeft} />
        </IconButton>
      )}
      <IconButton
        className="ContentPropertiesWidget-history-toggle"
        size="small"
        label={historyAccessibleLabel}
        labelPlacement="bottom-start"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        disabled={!hasHistory || disabled}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <Badge variant="dot" color="info" invisible={primarySelectionIndex < 0}>
          <Icon href={svgChevronDown} />
        </Badge>
      </IconButton>
      <Menu open={!!anchor && hasHistory} anchorEl={anchor} onClose={() => setAnchor(undefined)}>
        {entries.map((entry, index) => (
          <HistoryPathItem
            key={index}
            label={entry.info?.label ?? getSelectedCountText(entry.count)}
            classLabel={entry.info?.classLabel ?? entry.multiSummary?.subtitle}
            icon={(entry.info?.icon ?? entry.multiSummary?.icon)?.regular}
            relationship={index > 0 ? entries[index - 1].via : initialSelectionLabel}
            isPrimarySelection={primarySelectionIndex === index}
            onClick={() => {
              setAnchor(undefined);
              onSelect(index);
            }}
          />
        ))}
        <HistoryPathItem
          label={active.label}
          classLabel={active.classLabel}
          icon={active.icon?.regular}
          relationship={lastEntry?.via}
          isPrimarySelection={active.isPrimarySelection}
          isCurrent
          onClick={() => setAnchor(undefined)}
        />
      </Menu>
    </div>
  );
}

function HistoryPathItem(props: {
  label: string;
  classLabel?: string;
  icon?: string;
  relationship?: string;
  isPrimarySelection: boolean;
  isCurrent?: boolean;
  onClick: () => void;
}) {
  const { label, classLabel, icon, relationship, isPrimarySelection, isCurrent, onClick } = props;
  const selectedTag = isPrimarySelection
    ? IModelApp.localization.getLocalizedString("Sample:property-grid.selected-in-app", {
        defaultValue: "Selected in app",
      })
    : undefined;
  return (
    <MenuItem
      className="ContentPropertiesWidget-history-item"
      selected={isCurrent}
      aria-current={isCurrent ? "page" : undefined}
      onClick={onClick}
    >
      {relationship && relationship !== label ? (
        <Typography variant="caption-md" color={isCurrent ? undefined : "textSecondary"}>
          {relationship}
        </Typography>
      ) : null}
      <Stack direction="row" className="ContentPropertiesWidget-history-item-content">
        {icon ? <Icon key={icon} className="ContentPropertiesWidget-history-item-icon" href={icon} /> : null}
        <Stack className="ContentPropertiesWidget-history-item-text">
          <div className="ContentPropertiesWidget-selected-label">
            <Typography variant={isCurrent ? "subtitle-md" : "body-md"} render={<div />}>
              {label}
            </Typography>
            {selectedTag ? (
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

function matchesSelection(selection: Selectables, selectables: Selectable[]) {
  return (
    selectables.length > 0 &&
    Selectables.size(selection) === selectables.length &&
    selectables.every((selectable) => Selectables.has(selection, selectable))
  );
}

function getSingleInstanceKey(selectables: Selectable[] | undefined): InstanceKey | undefined {
  const only = selectables?.length === 1 ? selectables[0] : undefined;
  return only && Selectable.isInstanceKey(only)
    ? { className: only.className as InstanceKey["className"], id: only.id }
    : undefined;
}

function isSoleSelection(selection: Selectables, key: InstanceKey) {
  return Selectables.size(selection) === 1 && Selectables.has(selection, key);
}

function getSelectedCountText(count: number) {
  return IModelApp.localization.getLocalizedString("Sample:property-grid.selected-elements-count", { count });
}

/**
 * Records selections replaced by navigation link clicks so they can be restored. Revisiting an instance truncates
 * the path to that selection. Selecting the browsed instance in the app keeps the path; an external selection starts a new one.
 */
function useNavigationHistory(
  storage: SelectionStorage,
  imodelKey: string,
  getNavigationPropertyLabel: (key: InstanceKey) => string | undefined,
  currentInfo: InstanceInfo | undefined,
  currentMultiSummary: SelectionClassSummary | undefined,
  currentCount: number,
) {
  const [state, setState] = useState<{ imodelKey: string; entries: HistoryEntry[] }>({ imodelKey, entries: [] });
  // the listener is subscribed once per storage/iModel, so read the latest callback through a ref
  const getLabelRef = useRef(getNavigationPropertyLabel);
  const currentRef = useRef({ info: currentInfo, multiSummary: currentMultiSummary, count: currentCount });
  useEffect(() => {
    getLabelRef.current = getNavigationPropertyLabel;
    currentRef.current = { info: currentInfo, multiSummary: currentMultiSummary, count: currentCount };
  });
  const entries = state.imodelKey === imodelKey ? state.entries : EMPTY_HISTORY;

  useEffect(() => {
    let current = snapshot(storage, imodelKey, storage.getSelectionLevels({ imodelKey }).at(-1) ?? 0);
    return storage.selectionChangeEvent.addListener((args) => {
      if (args.imodelKey !== imodelKey || (args.level !== 0 && args.level !== NAVIGATION_SELECTION_LEVEL)) {
        return;
      }

      const previous = current;
      current = snapshot(storage, imodelKey, args.level);
      if (args.level === NAVIGATION_SELECTION_LEVEL && args.source === NAVIGATION_LINK_SOURCE) {
        const target = getSingleInstanceKey(current);
        // the grid still shows content of the previous selection, so the clicked property can be found in it
        const entry = {
          selectables: previous,
          ...currentRef.current,
          via: target ? getLabelRef.current(target) : undefined,
        };
        setState((prev) => {
          const history = prev.imodelKey === imodelKey ? prev.entries : [];
          const visitedIndex = target
            ? history.findIndex(
                ({ selectables }) =>
                  selectables.length === 1 && Selectables.has(Selectables.create(selectables), target),
              )
            : -1;
          return { imodelKey, entries: visitedIndex >= 0 ? history.slice(0, visitedIndex) : [...history, entry] };
        });
      } else if (args.source !== WIDGET_SOURCE) {
        setState({ imodelKey, entries: [] });
      }
    });
  }, [storage, imodelKey]);

  /** Restores the history entry at `index` and drops it, together with all entries after it. */
  const goTo = (index: number) => {
    const target = entries.at(index);
    if (!target) {
      return;
    }
    setState({ imodelKey, entries: entries.slice(0, index) });
    storage.replaceSelection({
      imodelKey,
      source: WIDGET_SOURCE,
      level: NAVIGATION_SELECTION_LEVEL,
      selectables: target.selectables,
    });
  };

  return { entries, goTo };
}

/** `getSelection` returns the live selection container, so copy it. */
export function snapshot(storage: SelectionStorage, imodelKey: string, level = 0): Selectable[] {
  const result: Selectable[] = [];
  Selectables.forEach(storage.getSelection({ imodelKey, level }), (selectable) => result.push(selectable));
  return result;
}

/** Loads label of the given instance, display label of its class, and its `BisCore` icon. */
export async function loadInstanceInfo(
  imodelAccess: ImodelAccess,
  key: InstanceKey,
  labelsFactory: IInstanceLabelSelectClauseFactory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess }),
): Promise<InstanceInfo> {
  const { className, id } = key;
  const labelSelector = await labelsFactory.createSelectClause({ classAlias: "x", className });
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT ${labelSelector} FROM ${className} [x] WHERE [x].[ECInstanceId] = ?`,
      bindings: [{ type: "id", value: id }],
    },
    { rowFormat: "Indexes" },
  );
  const [ecClass, icon] = await Promise.all([
    getClass(imodelAccess, className),
    getBisCoreInstanceIcon(imodelAccess, key),
  ]);
  const classLabel = ecClass.label ?? ecClass.name;
  for await (const row of reader) {
    const label = await formatConcatenatedValue({
      value: parseInstanceLabel(row[0] as string | undefined),
      valueFormatter: labelFormatter,
    });
    return { key, label, classLabel, icon };
  }
  throw new Error(`Could not load label for ${className} ${id}`);
}

/** Summarizes the ECClass distribution of a multi-instance selection without extra database queries. */
export async function loadSelectionClassSummary(
  imodelAccess: Pick<ECSchemaProvider, "classDerivesFrom" | "getSchema">,
  items: ReadonlyArray<{ primaryKey: InstanceKey }>,
): Promise<SelectionClassSummary | undefined> {
  const countsByClass = new Map<string, number>();
  for (const item of items) {
    const className = normalizeFullClassName(item.primaryKey.className);
    countsByClass.set(className, (countsByClass.get(className) ?? 0) + 1);
  }
  if (countsByClass.size === 0) {
    return undefined;
  }
  const resolved = await Promise.all(
    [...countsByClass.entries()].map(async ([className, count]) => ({
      className,
      label: await getInstanceClassLabel(imodelAccess, className),
      count,
    })),
  );
  resolved.sort((lhs, rhs) => rhs.count - lhs.count || lhs.label.localeCompare(rhs.label));
  if (resolved.length === 1) {
    const icon = await getBisCoreInstanceIcon(imodelAccess, {
      className: resolved[0].className as InstanceKey["className"],
      id: "",
    });
    return { subtitle: resolved[0].label, icon };
  }
  const breakdown = resolved.map(({ label, count }) => ({ label, count }));
  if (resolved.length === 2) {
    return { subtitle: `${resolved[0].label}, ${resolved[1].label}`, breakdown };
  }
  return {
    subtitle: IModelApp.localization.getLocalizedString("Sample:property-grid.selected-types-count", {
      count: resolved.length,
      defaultValue: `${resolved.length} types`,
    }),
    breakdown,
  };
}

function SelectionClassBreakdown(props: { breakdown: ReadonlyArray<{ label: string; count: number }> }) {
  const { breakdown } = props;
  const remaining = breakdown.length - MAX_BREAKDOWN_TOOLTIP_ITEMS;
  return (
    <div className="ContentPropertiesWidget-class-breakdown">
      {breakdown.slice(0, MAX_BREAKDOWN_TOOLTIP_ITEMS).map(({ label, count }) => (
        <div key={label} className="ContentPropertiesWidget-class-breakdown-row">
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
