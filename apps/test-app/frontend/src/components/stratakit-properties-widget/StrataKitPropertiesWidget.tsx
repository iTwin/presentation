/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "../content-properties-widget/ContentPropertiesWidget.css";
import "./StrataKitPropertiesWidget.css";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { InstanceKey } from "@itwin/presentation-shared";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { Button, CircularProgress, Typography } from "@mui/material";
import {
  BisCoreIconProvider,
  getBisCoreInstanceIcon,
  getInstanceClassLabel,
} from "../content-properties-widget/BisCoreIcons";
import { RelationshipsPanel } from "../content-properties-widget/RelatedCollections";
import { useSavedChanges } from "./Editing";
import { canShowByClass, getClassCounts } from "./ElementViews";
import { getInstanceKeyString } from "./InstanceLabels";
import { MainLayout } from "./layouts/MainLayout";
import {
  APP_SELECTION_LEVEL,
  DROPDOWN_SELECTION_LEVEL,
  NAVIGATION_SELECTION_LEVEL,
  snapshotSelection,
  useSelectedIModelGroups,
  useSelectedIModels,
} from "./MultiIModelSelection";
import { usePinnedProperties } from "./PinnedProperties";
import { countVaryingProperties, filterCategories } from "./PropertyList";
import { StrataKitPropertiesHeader } from "./StrataKitPropertiesHeader";
import { translate } from "./Translate";
import { SELECTION_SOURCE, usePersistedState, usePropertiesData } from "./UsePropertiesData";
import { useRelatedElements } from "./UseRelatedElements";

import type { IModelConnection } from "@itwin/core-frontend";
import type { BisCoreIcon } from "../content-properties-widget/BisCoreIcons";
import type { ElementsView } from "./ElementViews";
import type { ExpandCollapseSignal } from "./layouts/LayoutProps";
import type { ActiveScope } from "./MultiIModelSelection";
import type { NavigationHistoryEntry, PropertiesTab, RootSelectionSummary } from "./StrataKitPropertiesHeader";
import type { Key } from "./UsePropertiesData";

interface RawNavigationEntry {
  key: InstanceKey;
  via?: string;
}

const EMPTY_ICONS_MAP: ReadonlyMap<string, BisCoreIcon> = new Map();

/**
 * Unified StrataKit properties widget combining:
 * - Experiment 1: compact related elements loading, Properties | Relationships tabs, navigation history, BisCore icons,
 *   searchable/paginated navigation target pickers with "Go to" buttons, and URL links/editors,
 * - Experiment 2: StrataKit property list layout (virtualized list, pinning, compact groups, DifferencesBar, inline editing),
 * - Experiment 3 (V10): multi-iModel selection discovery, elements selector popover grouped by iModel and class, and
 *   inline Primary/Linked iModel provenance badge.
 */
export function StrataKitPropertiesWidget({ imodel: primaryIModel }: { imodel: IModelConnection }) {
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }
  const selectionStorage = unifiedSelectionContext.storage;

  const tabIdPrefix = useId();
  const tabPanelId = `${tabIdPrefix}-panel`;
  const [showEmptyValues, setShowEmptyValues] = usePersistedState("show-empty-values", false);
  const [sampleNestedValues, setSampleNestedValues] = usePersistedState("sample-nested-values", false);
  const [isEditing, setIsEditing] = usePersistedState("editing", false);
  const [chosenElementsView, setChosenElementsView] = usePersistedState<ElementsView | "auto">(
    "elements-view-choice",
    "auto",
  );
  const [activeTab, setActiveTab] = useState<PropertiesTab>("properties");
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [expandCollapseSignal, setExpandCollapseSignal] = useState<ExpandCollapseSignal>();
  const [onlyDifferencesState, setOnlyDifferencesState] = useState<{ version: number; enabled: boolean }>({
    version: -1,
    enabled: false,
  });

  const { selectedIModels, lastChangedKey } = useSelectedIModels(selectionStorage, primaryIModel);
  const [requestedScope, setRequestedScope] = useState<ActiveScope | undefined>(undefined);
  const [rawNavigationStack, setRawNavigationStack] = useState<RawNavigationEntry[]>([]);
  const [rootSnapshot, setRootSnapshot] = useState<{
    imodelKey: string;
    summary: RootSelectionSummary;
    rootKey?: InstanceKey;
  }>();

  // When level-0 selection changes (viewport, tree, or Select in app), reset dropdown scope & level-2 navigation
  // and clear stale sub-level selections on other iModels.
  const selectedIModelsRef = useRef(selectedIModels);
  useEffect(() => {
    selectedIModelsRef.current = selectedIModels;
  }, [selectedIModels]);

  useEffect(() => {
    return selectionStorage.selectionChangeEvent.addListener((args) => {
      if (args.level !== APP_SELECTION_LEVEL) {
        return;
      }
      for (const info of selectedIModelsRef.current) {
        if (info.key !== args.imodelKey) {
          selectionStorage.clearSelection({
            imodelKey: info.key,
            level: DROPDOWN_SELECTION_LEVEL,
            source: SELECTION_SOURCE,
          });
        }
      }
      setRequestedScope(undefined);
      setRawNavigationStack([]);
      setRootSnapshot(undefined);
    });
  }, [selectionStorage]);

  // Resolve active single-iModel scope: honor dropdown choice (level 1) while valid, otherwise follow lastChangedKey (level 0).
  const activeScope = useMemo<ActiveScope | undefined>(() => {
    if (selectedIModels.length === 0) {
      return undefined;
    }
    if (requestedScope) {
      const matched = selectedIModels.find((info) => info.key === requestedScope.imodelKey);
      if (matched) {
        return requestedScope;
      }
    }
    const fallbackKey =
      lastChangedKey && selectedIModels.some((info) => info.key === lastChangedKey)
        ? lastChangedKey
        : selectedIModels[0].key;
    return { kind: "imodel", imodelKey: fallbackKey };
  }, [selectedIModels, requestedScope, lastChangedKey]);

  const activeIModel = useMemo(
    () => (activeScope ? selectedIModels.find((info) => info.key === activeScope.imodelKey) : undefined),
    [selectedIModels, activeScope],
  );

  // Clear navigation stack if the active iModel switches away from where navigation started.
  const activeIModelKey = activeIModel?.key;
  const prevActiveIModelKeyRef = useRef(activeIModelKey);
  useEffect(() => {
    if (prevActiveIModelKeyRef.current !== activeIModelKey) {
      prevActiveIModelKeyRef.current = activeIModelKey;
      // oxlint-disable-next-line react/set-state-in-effect
      setRawNavigationStack([]);
      setRootSnapshot(undefined);
    }
  }, [activeIModelKey]);

  const totalSelectedAcrossIModels = useMemo(
    () => selectedIModels.reduce((sum, info) => sum + info.baseSelectedCount, 0),
    [selectedIModels],
  );
  const hasAnyLazySelectables = useMemo(
    () => selectedIModels.some((info) => info.hasLazySelectables),
    [selectedIModels],
  );
  const imodelGroups = useSelectedIModelGroups(
    selectedIModels,
    selectorOpen || selectedIModels.length > 1 || totalSelectedAcrossIModels > 1 || hasAnyLazySelectables,
  );

  const extraLabelKeys = useMemo<Key[]>(() => {
    const keys: Key[] = rawNavigationStack.map((entry) => entry.key);
    if (activeScope?.kind === "element") {
      keys.push(activeScope.key);
    }
    if (activeIModel?.selectedKeys.length === 1) {
      keys.push(activeIModel.selectedKeys[0]);
    }
    return keys;
  }, [rawNavigationStack, activeScope, activeIModel]);

  const data = usePropertiesData({
    imodel: activeIModel?.imodel ?? primaryIModel,
    extraLabelKeys,
    demoData: { sampleNestedValues },
  });
  const pinned = usePinnedProperties();
  // Committed changes are kept here, so that they're shown whenever their elements are selected again.
  const savedChanges = useSavedChanges();
  const { status, viewVersion } = data;

  const displayedKeys = status.kind === "ready" ? status.viewModel.instanceKeys : undefined;
  const displayedSingleKey = useMemo<InstanceKey | undefined>(() => {
    if (displayedKeys?.length === 1) {
      return { className: displayedKeys[0].className, id: displayedKeys[0].id };
    }
    if (rawNavigationStack.length > 0) {
      return rawNavigationStack[rawNavigationStack.length - 1].key;
    }
    if (activeScope?.kind === "element") {
      return activeScope.key;
    }
    if (activeIModel && !activeIModel.hasLazySelectables && activeIModel.selectedKeys.length === 1) {
      return activeIModel.selectedKeys[0];
    }
    return undefined;
  }, [displayedKeys, rawNavigationStack, activeScope, activeIModel]);

  // Resolve BisCore icons and class display labels for header identity and navigation history entries.
  const [resolvedMeta, setResolvedMeta] = useState<{
    imodelKey: string;
    icons: ReadonlyMap<string, BisCoreIcon>;
    classLabels: ReadonlyMap<string, string>;
  }>({ imodelKey: "", icons: new Map(), classLabels: new Map() });

  const metaKeysToResolve = useMemo(() => {
    const keys: InstanceKey[] = [];
    if (displayedSingleKey) {
      keys.push(displayedSingleKey);
    }
    if (displayedKeys && displayedKeys.length > 1) {
      const seenClasses = new Set<string>();
      for (const key of displayedKeys) {
        if (!seenClasses.has(key.className)) {
          seenClasses.add(key.className);
          keys.push({ className: key.className, id: key.id });
        }
      }
    }
    for (const entry of rawNavigationStack) {
      keys.push(entry.key);
    }
    if (activeIModel?.selectedKeys.length === 1) {
      keys.push(activeIModel.selectedKeys[0]);
    }
    return keys;
  }, [displayedSingleKey, displayedKeys, rawNavigationStack, activeIModel]);

  useEffect(() => {
    const imodelAccess = data.loader.imodelAccess;
    if (metaKeysToResolve.length === 0) {
      return undefined;
    }
    const controller = new AbortController();
    void (async () => {
      const icons = new Map<string, BisCoreIcon>();
      const classLabels = new Map<string, string>();
      await Promise.all(
        metaKeysToResolve.map(async (key) => {
          const [icon, clsLabel] = await Promise.all([
            getBisCoreInstanceIcon(imodelAccess, key),
            getInstanceClassLabel(imodelAccess, key.className),
          ]);
          icons.set(getInstanceKeyString(key), icon);
          classLabels.set(key.className, clsLabel);
        }),
      );
      if (!controller.signal.aborted) {
        setResolvedMeta((prev) => {
          const nextIcons = prev.imodelKey === imodelAccess.imodelKey ? new Map(prev.icons) : new Map();
          const nextClassLabels = prev.imodelKey === imodelAccess.imodelKey ? new Map(prev.classLabels) : new Map();
          for (const [k, v] of icons) {
            nextIcons.set(k, v);
          }
          for (const [k, v] of classLabels) {
            nextClassLabels.set(k, v);
          }
          return { imodelKey: imodelAccess.imodelKey, icons: nextIcons, classLabels: nextClassLabels };
        });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [data.loader.imodelAccess, metaKeysToResolve]);

  const activeIcons =
    resolvedMeta.imodelKey === data.loader.imodelAccess.imodelKey ? resolvedMeta.icons : EMPTY_ICONS_MAP;
  const activeClassLabels = useMemo(() => {
    const merged = new Map(data.classLabels);
    if (resolvedMeta.imodelKey === data.loader.imodelAccess.imodelKey) {
      for (const [cls, label] of resolvedMeta.classLabels) {
        if (!merged.has(cls)) {
          merged.set(cls, label);
        }
      }
    }
    return merged;
  }, [data.classLabels, resolvedMeta, data.loader.imodelAccess.imodelKey]);

  const title = useMemo(() => {
    if (status.kind === "ready") {
      return getSelectionTitle({
        instanceKeys: status.viewModel.instanceKeys,
        instanceLabels: data.instanceLabels,
        classLabels: activeClassLabels,
      });
    }
    if (displayedSingleKey) {
      return (
        data.instanceLabels.get(getInstanceKeyString(displayedSingleKey)) ||
        activeClassLabels.get(displayedSingleKey.className) ||
        displayedSingleKey.id
      );
    }
    const count = activeIModel?.baseSelectedCount ?? 0;
    return count > 0 ? translate("elements-count", { number: `${count}` }) : "";
  }, [status, data.instanceLabels, activeClassLabels, displayedSingleKey, activeIModel]);

  const classBreakdown = useMemo(() => {
    if (!displayedKeys || displayedKeys.length <= 1) {
      return undefined;
    }
    return [...getClassCounts(displayedKeys)]
      .map(([className, count]) => ({ label: activeClassLabels.get(className) ?? className, count }))
      .sort((lhs, rhs) => rhs.count - lhs.count || lhs.label.localeCompare(rhs.label));
  }, [displayedKeys, activeClassLabels]);

  const isMultiDisplayed =
    status.kind === "ready"
      ? status.viewModel.instanceKeys.length > 1
      : !displayedSingleKey && (activeIModel?.baseSelectedCount ?? 0) > 1;

  const displayedClassLabel = displayedSingleKey
    ? activeClassLabels.get(displayedSingleKey.className)
    : classBreakdown?.length === 1
      ? classBreakdown[0].label
      : undefined;

  const activeIcon = useMemo(() => {
    if (displayedSingleKey) {
      return activeIcons.get(getInstanceKeyString(displayedSingleKey));
    }
    if (displayedKeys && displayedKeys.length > 0) {
      const uniqueClasses = new Set(displayedKeys.map((k) => k.className));
      if (uniqueClasses.size === 1) {
        return activeIcons.get(getInstanceKeyString(displayedKeys[0]));
      }
    }
    return undefined;
  }, [displayedSingleKey, displayedKeys, activeIcons]);

  const activeGroup = useMemo(
    () => (activeIModel ? imodelGroups.find((g) => g.info.key === activeIModel.key) : undefined),
    [imodelGroups, activeIModel],
  );

  // Capture a snapshot of the base (level 1 or level 0) selection when entering level-2 navigation,
  // so Back and Navigation History return directly to it.
  const currentRootSelection = useMemo<RootSelectionSummary>(() => {
    if (activeIModel && rootSnapshot && rootSnapshot.imodelKey === activeIModel.key && rawNavigationStack.length > 0) {
      return rootSnapshot.summary;
    }
    if (displayedSingleKey) {
      return { label: title, classLabel: displayedClassLabel, icon: activeIcon, isMulti: false, count: 1 };
    }
    const count = displayedKeys?.length ?? activeGroup?.totalCount ?? activeIModel?.baseSelectedCount ?? 0;
    const subtitle =
      classBreakdown && classBreakdown.length > 1
        ? IModelApp.localization.getLocalizedString("Sample:property-grid.selected-types-count", {
            count: classBreakdown.length,
            defaultValue: `${classBreakdown.length} types`,
          })
        : classBreakdown?.[0]?.label;
    return {
      label: translate("elements-count", { number: `${count}` }),
      classLabel: subtitle,
      icon: activeIcon,
      isMulti: true,
      count,
    };
  }, [
    activeIModel,
    activeGroup,
    rootSnapshot,
    rawNavigationStack.length,
    displayedSingleKey,
    title,
    displayedClassLabel,
    activeIcon,
    displayedKeys,
    classBreakdown,
  ]);

  const rootKey =
    activeIModel && rootSnapshot && rootSnapshot.imodelKey === activeIModel.key && rawNavigationStack.length > 0
      ? rootSnapshot.rootKey
      : displayedSingleKey;

  const navigationStack = useMemo<NavigationHistoryEntry[]>(
    () =>
      rawNavigationStack.map((entry) => {
        const keyStr = getInstanceKeyString(entry.key);
        return {
          key: entry.key,
          label: data.instanceLabels.get(keyStr) || activeClassLabels.get(entry.key.className) || entry.key.id,
          classLabel: activeClassLabels.get(entry.key.className),
          icon: activeIcons.get(keyStr),
          via: entry.via,
        };
      }),
    [rawNavigationStack, data.instanceLabels, activeClassLabels, activeIcons],
  );

  // Following a navigation property or relationship writes to level 2 and records the navigation history.
  const handleShowProperties = useCallback(
    (key: Key, roleLabel?: string) => {
      if (!activeIModel) {
        return;
      }
      const targetKey: InstanceKey = { className: key.className, id: key.id };
      if (displayedSingleKey && InstanceKey.equals(displayedSingleKey, targetKey)) {
        return;
      }
      if (rawNavigationStack.length === 0) {
        setRootSnapshot({ imodelKey: activeIModel.key, summary: currentRootSelection, rootKey: displayedSingleKey });
      }
      setRawNavigationStack((prev) => {
        const visitedIndex = prev.findIndex((entry) => InstanceKey.equals(entry.key, targetKey));
        return visitedIndex >= 0 ? prev.slice(0, visitedIndex + 1) : [...prev, { key: targetKey, via: roleLabel }];
      });
      selectionStorage.replaceSelection({
        imodelKey: activeIModel.key,
        level: NAVIGATION_SELECTION_LEVEL,
        selectables: [targetKey],
        source: SELECTION_SOURCE,
      });
    },
    [activeIModel, displayedSingleKey, rawNavigationStack.length, currentRootSelection, selectionStorage],
  );

  const handleGoBack = useCallback(() => {
    if (!activeIModel || rawNavigationStack.length === 0) {
      return;
    }
    if (rawNavigationStack.length > 1) {
      const nextStack = rawNavigationStack.slice(0, -1);
      const prevEntry = nextStack[nextStack.length - 1];
      setRawNavigationStack(nextStack);
      selectionStorage.replaceSelection({
        imodelKey: activeIModel.key,
        level: NAVIGATION_SELECTION_LEVEL,
        selectables: [prevEntry.key],
        source: SELECTION_SOURCE,
      });
    } else {
      // Return to level 1 (or level 0 if level 1 is empty) by clearing level 2.
      setRawNavigationStack([]);
      setRootSnapshot(undefined);
      selectionStorage.clearSelection({
        imodelKey: activeIModel.key,
        level: NAVIGATION_SELECTION_LEVEL,
        source: SELECTION_SOURCE,
      });
    }
  }, [activeIModel, rawNavigationStack, selectionStorage]);

  const handleJumpToHistory = useCallback(
    (index: number) => {
      if (!activeIModel) {
        return;
      }
      if (index < 0) {
        setRawNavigationStack([]);
        setRootSnapshot(undefined);
        selectionStorage.clearSelection({
          imodelKey: activeIModel.key,
          level: NAVIGATION_SELECTION_LEVEL,
          source: SELECTION_SOURCE,
        });
      } else {
        const targetEntry = rawNavigationStack.at(index);
        if (!targetEntry) {
          return;
        }
        setRawNavigationStack((prev) => prev.slice(0, index + 1));
        selectionStorage.replaceSelection({
          imodelKey: activeIModel.key,
          level: NAVIGATION_SELECTION_LEVEL,
          selectables: [targetEntry.key],
          source: SELECTION_SOURCE,
        });
      }
    },
    [activeIModel, rawNavigationStack, selectionStorage],
  );

  // Selecting an iModel in the Selection dropdown sets level 1 to that iModel's level-0 selection and clears level 2.
  const handleSelectIModelAll = useCallback(
    (imodelKey: string) => {
      if (activeIModel && activeIModel.key !== imodelKey) {
        selectionStorage.clearSelection({
          imodelKey: activeIModel.key,
          level: DROPDOWN_SELECTION_LEVEL,
          source: SELECTION_SOURCE,
        });
      }
      selectionStorage.clearSelection({ imodelKey, level: NAVIGATION_SELECTION_LEVEL, source: SELECTION_SOURCE });
      const level0 = snapshotSelection(selectionStorage, imodelKey, APP_SELECTION_LEVEL);
      selectionStorage.replaceSelection({
        imodelKey,
        level: DROPDOWN_SELECTION_LEVEL,
        selectables: level0,
        source: SELECTION_SOURCE,
      });
      setRawNavigationStack([]);
      setRootSnapshot(undefined);
      setRequestedScope({ kind: "imodel", imodelKey });
    },
    [activeIModel, selectionStorage],
  );

  // Selecting an individual element in the Selection dropdown sets level 1 to that element and clears level 2.
  const handleSelectElementFromDropdown = useCallback(
    (imodelKey: string, key: InstanceKey) => {
      if (activeIModel && activeIModel.key !== imodelKey) {
        selectionStorage.clearSelection({
          imodelKey: activeIModel.key,
          level: DROPDOWN_SELECTION_LEVEL,
          source: SELECTION_SOURCE,
        });
      }
      selectionStorage.clearSelection({ imodelKey, level: NAVIGATION_SELECTION_LEVEL, source: SELECTION_SOURCE });
      selectionStorage.replaceSelection({
        imodelKey,
        level: DROPDOWN_SELECTION_LEVEL,
        selectables: [key],
        source: SELECTION_SOURCE,
      });
      setRawNavigationStack([]);
      setRootSnapshot(undefined);
      setRequestedScope({ kind: "element", imodelKey, key });
    },
    [activeIModel, selectionStorage],
  );

  // Select in app updates level 0 selection and resets the property grid (clearing levels 1 & 2 and history).
  const handleSelectInApp = useCallback(() => {
    if (!displayedSingleKey) {
      return;
    }
    setRawNavigationStack([]);
    setRootSnapshot(undefined);
    setRequestedScope(undefined);
    setActiveTab("properties");
    data.selectInstance(displayedSingleKey);
  }, [displayedSingleKey, data]);

  const isSingleReady = status.kind === "ready" && status.viewModel.instanceKeys.length === 1;
  const relationshipsDisabled = !isSingleReady;
  const effectiveTab: PropertiesTab = relationshipsDisabled ? "properties" : activeTab;

  const elementsViews = useMemo<ElementsView[]>(() => {
    if (!displayedKeys || displayedKeys.length <= 1) {
      return [];
    }
    return ["merged", ...(canShowByClass(displayedKeys) ? ["class" as const] : []), "separate"];
  }, [displayedKeys]);

  const elementsView = useMemo<ElementsView>(() => {
    if (!displayedKeys || displayedKeys.length <= 1) {
      return "merged";
    }
    const byClassAvailable = canShowByClass(displayedKeys);
    const uniqueClassCount = new Set(displayedKeys.map((key) => key.className)).size;
    const preferredView: ElementsView =
      chosenElementsView !== "auto"
        ? chosenElementsView
        : byClassAvailable
          ? "class"
          : uniqueClassCount > 1
            ? "separate"
            : "merged";
    return elementsViews.includes(preferredView) ? preferredView : "merged";
  }, [displayedKeys, chosenElementsView, elementsViews]);

  const onlyDifferences = onlyDifferencesState.version === viewVersion && onlyDifferencesState.enabled;
  const setOnlyDifferences = useCallback(
    (enabled: boolean) => setOnlyDifferencesState({ version: viewVersion, enabled }),
    [viewVersion],
  );

  const differingCount = useMemo(() => {
    if (status.kind !== "ready" || status.viewModel.instanceKeys.length <= 1) {
      return undefined;
    }
    const filtered = filterCategories({
      categories: status.viewModel.categories,
      filter: "",
      hideEmptyValues: !showEmptyValues,
      instanceLabels: data.instanceLabels,
    });
    return countVaryingProperties(filtered);
  }, [status, showEmptyValues, data.instanceLabels]);

  const related = useRelatedElements({
    enabled: isSingleReady && effectiveTab === "relationships",
    targetKey: displayedSingleKey,
    content: status.kind === "ready" ? status.content : undefined,
    imodel: activeIModel?.imodel ?? primaryIModel,
    imodelAccess: data.loader.imodelAccess,
  });

  const canExpandCollapse =
    status.kind === "ready" &&
    (effectiveTab === "properties" ||
      (!related.isLoading &&
        related.error === undefined &&
        !!related.data &&
        (related.data.groups.length > 0 || !!related.data.linksCollection)));

  const handleExpandAll = useCallback(() => {
    setExpandCollapseSignal((prev) => ({ action: "expand", version: (prev?.version ?? 0) + 1 }));
  }, []);

  const handleCollapseAll = useCallback(() => {
    setExpandCollapseSignal((prev) => ({ action: "collapse", version: (prev?.version ?? 0) + 1 }));
  }, []);

  const renderBody = () => {
    if (!activeIModel || !activeScope) {
      return <Message>{translate("no-elements-selected")}</Message>;
    }
    switch (status.kind) {
      case "over-limit":
        return <Message>{translate("too-many-elements-selected")}</Message>;
      case "error":
        return (
          <Message>
            <Typography role="alert" variant="body-sm" color="error">
              Unable to load properties. Try reloading.
            </Typography>
            <Button size="small" onClick={status.reload}>
              {translate("reload")}
            </Button>
          </Message>
        );
      case "no-selection":
        return <Message>{translate("no-elements-selected")}</Message>;
      case "loading":
        return (
          <Message>
            <CircularProgress size={24} aria-label={translate("loading")} />
          </Message>
        );
      case "ready": {
        if (effectiveTab === "relationships") {
          if (related.error !== undefined) {
            return (
              <Message>
                <Typography role="alert" variant="body-sm" color="error">
                  Unable to load relationships. Try reloading.
                </Typography>
                <Button size="small" onClick={related.retry}>
                  {translate("reload")}
                </Button>
              </Message>
            );
          }
          if (related.isLoading || !related.data) {
            return (
              <Message>
                <CircularProgress size={24} aria-label={translate("loading")} />
              </Message>
            );
          }
          if (related.data.groups.length === 0 && !related.data.linksCollection) {
            return (
              <Message>
                {IModelApp.localization.getLocalizedString("Sample:property-grid.no-relationships", {
                  defaultValue: "No relationships",
                })}
              </Message>
            );
          }
          return (
            <div className="StrataKitPropertiesWidget-relationships">
              <RelationshipsPanel
                key={related.revision}
                data={related.data}
                onNavigate={handleShowProperties}
                toolbarSearch
                expandCollapseSignal={expandCollapseSignal}
              />
            </div>
          );
        }
        return (
          <MainLayout
            // The layout's state (expansion, filter, edits) resets for properties of other elements.
            key={viewVersion}
            title={title}
            viewModel={status.viewModel}
            content={status.content}
            loader={data.loader}
            hideEmptyValues={!showEmptyValues}
            isEditing={isEditing}
            onEditingChange={setIsEditing}
            elementsView={elementsView}
            onlyDifferences={onlyDifferences}
            expandCollapseSignal={expandCollapseSignal}
            instanceLabels={data.instanceLabels}
            classLabels={activeClassLabels}
            getIModelName={data.getIModelName}
            pinned={pinned}
            onShowProperties={handleShowProperties}
            onSelectInstance={(key) => data.selectInstance(key)}
            onSelectInstances={data.selectInstances}
            savedChanges={savedChanges}
          />
        );
      }
    }
  };

  const hasHeader = Boolean(activeIModel && activeScope);
  const panelAriaLabel = title ? `${title} properties panel` : "Properties panel";
  return (
    <BisCoreIconProvider schemaProvider={data.loader.imodelAccess}>
      <section className="StrataKitPropertiesWidget" aria-label={panelAriaLabel}>
        {hasHeader && activeIModel && activeScope ? (
          <StrataKitPropertiesHeader
            title={title}
            classLabel={displayedClassLabel}
            activeIcon={activeIcon}
            isMulti={isMultiDisplayed}
            classBreakdown={classBreakdown}
            activeIModel={activeIModel}
            imodelGroups={imodelGroups}
            activeScope={activeScope}
            navigationStack={navigationStack}
            rootSelection={currentRootSelection}
            rootKey={rootKey}
            currentKey={displayedSingleKey}
            onGoBack={handleGoBack}
            onJumpToHistory={handleJumpToHistory}
            onSelectInApp={displayedSingleKey ? handleSelectInApp : undefined}
            onSelectIModelAll={handleSelectIModelAll}
            onSelectElementFromDropdown={handleSelectElementFromDropdown}
            onSelectorOpenChange={setSelectorOpen}
            relationshipsDisabled={relationshipsDisabled}
            activeTab={effectiveTab}
            onTabChange={setActiveTab}
            tabIdPrefix={tabIdPrefix}
            tabPanelId={tabPanelId}
            relationshipsCount={related.count}
            canExpandCollapse={canExpandCollapse}
            onExpandAll={handleExpandAll}
            onCollapseAll={handleCollapseAll}
            isEditing={isEditing}
            onEditingChange={setIsEditing}
            elementsView={elementsView}
            elementsViews={elementsViews}
            onElementsViewChange={setChosenElementsView}
            onlyDifferences={onlyDifferences}
            onOnlyDifferencesChange={setOnlyDifferences}
            differingCount={differingCount}
            showEmptyValues={showEmptyValues}
            onShowEmptyValuesChange={setShowEmptyValues}
            sampleNestedValues={sampleNestedValues}
            onSampleNestedValuesChange={setSampleNestedValues}
          />
        ) : null}
        <div
          id={hasHeader ? tabPanelId : undefined}
          role={hasHeader ? "tabpanel" : undefined}
          aria-labelledby={hasHeader ? `${tabIdPrefix}-${effectiveTab}` : undefined}
          className="StrataKitPropertiesWidget-body"
        >
          {renderBody()}
        </div>
      </section>
    </BisCoreIconProvider>
  );
}

function getSelectionTitle(props: {
  instanceKeys: Key[];
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
}): string {
  const { instanceKeys, instanceLabels, classLabels } = props;
  return instanceKeys.length === 1
    ? instanceLabels.get(getInstanceKeyString(instanceKeys[0])) || classLabels.get(instanceKeys[0].className) || ""
    : translate("elements-count", { number: `${instanceKeys.length}` });
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="StrataKitPropertiesWidget-message">
      {typeof children === "string" ? (
        <Typography variant="body-sm" color="textSecondary">
          {children}
        </Typography>
      ) : (
        children
      )}
    </div>
  );
}
