/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "./ContentPropertiesWidget.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useResizeDetector } from "react-resize-detector";
import { PropertyValueFormat, StandardTypeNames } from "@itwin/appui-abstract";
import {
  EditorsRegistryProvider,
  MutableGridItemFactory,
  Orientation,
  PropertyDataChangeEvent,
  PropertyGridModelSource,
  usePropertyGridEventHandler,
  VirtualizedPropertyGrid,
} from "@itwin/components-react";
import { BeEvent } from "@itwin/core-bentley";
import { IModelApp } from "@itwin/core-frontend";
import { createIModelContentConfiguration } from "@itwin/presentation-content";
import { useUnifiedSelectionContent } from "@itwin/presentation-content-react";
import {
  createECSchemaProvider,
  createECSqlQueryExecutor,
  createIModelKey,
  registerTxnListeners,
} from "@itwin/presentation-core-interop";
import { createIModelInstanceLabelSelectClauseFactory, InstanceKey } from "@itwin/presentation-shared";
import { UnifiedSelectionContextProvider, useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import {
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  LinearProgress,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronUp } from "@stratakit/icons/chevron-up";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgSearch } from "@stratakit/icons/search";
import { Icon } from "@stratakit/mui";
import { BisCoreIconProvider } from "./BisCoreIcons";
import { createNavigationEditorSpec, createUrlTextEditorSpec } from "./NavigationPropertyEditor";
import { filterPropertyData } from "./PropertySearch";
import { loadRelatedData, RelationshipsPanel } from "./RelatedCollections";
import { getNavigationRoleLabels } from "./RelationshipLabels";
import {
  loadInstanceInfo,
  loadSelectionClassSummary,
  NAVIGATION_LINK_SOURCE,
  NAVIGATION_SELECTION_LEVEL,
  PROPERTIES_TAB_ID,
  RELATED_TAB_ID,
  SelectionHeader,
  TAB_PANEL_ID,
} from "./SelectionHeader";
import { createPropertyData } from "./TransformToPropertyRecord";
import { DEFAULT_WIDGET_SETTINGS, WidgetSettingsButton } from "./WidgetSettings";

import type { PropertyRecord, PropertyValue } from "@itwin/appui-abstract";
import type {
  HighlightingComponentProps,
  IPropertyDataProvider,
  PropertyData,
  PropertyUpdatedArgs,
} from "@itwin/components-react";
import type { IModelConnection } from "@itwin/core-frontend";
import type { Content } from "@itwin/presentation-content-react";
import type {
  ECSchemaProvider,
  ECSqlQueryExecutor,
  IInstanceLabelSelectClauseFactory,
} from "@itwin/presentation-shared";
import type { DirectNavigationLink, RelatedData } from "./RelatedCollections";
import type { InstanceInfo, PropertiesTab, SelectionClassSummary } from "./SelectionHeader";
import type { EditingMode, WidgetSettings } from "./WidgetSettings";

/**
 * Properties widget backed by `useUnifiedSelectionContent` from `@itwin/presentation-content-react`. Loads content
 * of the selected instances and renders it with the `PropertyGrid` component.
 */
export function ContentPropertiesWidget({ imodel }: { imodel: IModelConnection }) {
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }

  const imodelAccess = useMemo(
    () => ({
      ...createECSqlQueryExecutor(imodel),
      ...createECSchemaProvider(imodel),
      imodelKey: createIModelKey(imodel),
    }),
    [imodel],
  );
  const labelFactory = useMemo(() => createIModelInstanceLabelSelectClauseFactory({ imodelAccess }), [imodelAccess]);
  const selectionStorage = unifiedSelectionContext.storage;
  const [imodelChanged] = useState(() => new BeEvent<() => void>());
  useEffect(() => {
    if (imodel.isBriefcaseConnection()) {
      return registerTxnListeners(imodel.txns, () => imodelChanged.raiseEvent());
    }
    return undefined;
  }, [imodel, imodelChanged]);

  const getChangedContentConfiguration = useCallback(async () => {
    const config = await createIModelContentConfiguration({ imodelAccess, compactRelatedElements: true });
    return {
      ...config,
      externalFieldsProviders: config.externalFieldsProviders?.filter(
        ({ id }) => id !== "biscore-links_v1" && id !== "biscore-element-references_v1",
      ),
    };
  }, [imodelAccess]);
  const [settings, setSettings] = useState(DEFAULT_WIDGET_SETTINGS);
  const [activeTab, setActiveTab] = useState<PropertiesTab>("properties");
  const [searchText, setSearchText] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastRelatedNavigationRef = useRef<{ key: InstanceKey; roleLabel: string } | undefined>(undefined);
  const [mockEdits, setMockEdits] = useState<ReadonlyMap<string, ReadonlyMap<string, PropertyValue>>>(() => new Map());
  const isInitialView = settings.view === "initial";
  const editingMode: EditingMode = isInitialView ? "off" : settings.editingMode;
  const handleSettingsChange = useCallback(
    (next: WidgetSettings) => {
      if (next.view === "initial") {
        selectionStorage.replaceSelection({
          imodelKey: imodelAccess.imodelKey,
          source: "ContentPropertiesWidget",
          level: NAVIGATION_SELECTION_LEVEL,
          selectables: [],
        });
      }
      setSettings(next);
    },
    [imodelAccess.imodelKey, selectionStorage],
  );
  const { content, error, reload, isLoading, isOverLimit, selectedInstancesCount } = useUnifiedSelectionContent({
    imodelAccess,
    imodelChanged,
    getContentConfiguration: isInitialView ? undefined : getChangedContentConfiguration,
    selectionStorage,
  });
  const propertyData = usePropertyData(content, isLoading, imodel, imodelAccess, labelFactory, isInitialView);
  const isEmpty = !isLoading && selectedInstancesCount === 0;
  const displayedCount = propertyData.data ? (propertyData.content?.items.length ?? 0) : 0;
  const displayedInstanceId =
    displayedCount === 1 && propertyData.content
      ? `${propertyData.content.items[0].primaryKey.className}:${propertyData.content.items[0].primaryKey.id}`
      : undefined;
  const instanceMockEdits = displayedInstanceId ? mockEdits.get(displayedInstanceId) : undefined;
  const displayedPropertiesData = useMemo(
    () => (propertyData.data ? applyMockEdits(propertyData.data, instanceMockEdits) : undefined),
    [propertyData.data, instanceMockEdits],
  );
  const effectiveTab: PropertiesTab = !isInitialView && displayedCount === 1 ? activeTab : "properties";
  const related = useRelatedData(
    propertyData.content,
    displayedPropertiesData,
    propertyData.roleLabels,
    !isInitialView && effectiveTab === "related",
    imodel,
    imodelAccess,
    labelFactory,
  );
  const loadingError = error ?? (!isLoading && propertyData.content === content ? propertyData.error : undefined);
  const data = !isOverLimit && !isEmpty && loadingError === undefined ? displayedPropertiesData : undefined;
  const relatedForDisplayed = related.content === propertyData.content;
  const relatedError = effectiveTab === "related" && relatedForDisplayed ? related.error : undefined;
  const relatedData =
    !isOverLimit && !isEmpty && loadingError === undefined && relatedError === undefined && relatedForDisplayed
      ? related.data
      : undefined;
  const isRelatedLoading = effectiveTab === "related" && !!data && !relatedForDisplayed;
  const isRefreshing =
    !!data && (isLoading || propertyData.content !== content || propertyData.isInitialView !== isInitialView);
  const mockEditsCount = useMemo(() => {
    let count = 0;
    for (const edits of mockEdits.values()) {
      count += edits.size;
    }
    return count;
  }, [mockEdits]);
  const handleResetMockEdits = useCallback(() => setMockEdits(new Map()), []);
  const handlePropertyUpdated = useCallback(
    async (args: PropertyUpdatedArgs): Promise<boolean> => {
      if (!displayedInstanceId) {
        return false;
      }
      setMockEdits((prev) => {
        const next = new Map(prev);
        const itemEdits = new Map(next.get(displayedInstanceId));
        itemEdits.set(args.propertyRecord.property.name, args.newValue);
        next.set(displayedInstanceId, itemEdits);
        return next;
      });
      return true;
    },
    [displayedInstanceId],
  );
  const navigationEditorSpecs = useMemo(
    () => [createNavigationEditorSpec({ imodelAccess, labelFactory, selectionStorage }), createUrlTextEditorSpec()],
    [imodelAccess, labelFactory, selectionStorage],
  );
  const trimmedSearch = searchText.trim();
  const filteredProperties = useMemo(
    () => (data && !isInitialView ? filterPropertyData(data, trimmedSearch) : undefined),
    [data, isInitialView, trimmedSearch],
  );
  const matchCount = filteredProperties?.matches.length ?? 0;
  const safeMatchIndex = matchCount > 0 ? activeMatchIndex % matchCount : 0;
  const propertiesHighlight = useMemo<HighlightingComponentProps | undefined>(
    () =>
      trimmedSearch && filteredProperties
        ? {
            highlightedText: trimmedSearch,
            activeHighlight: filteredProperties.matches[safeMatchIndex],
            filteredTypes: filteredProperties.filteredTypes,
          }
        : undefined,
    [trimmedSearch, filteredProperties, safeMatchIndex],
  );
  const handleRelatedNavigate = useCallback(
    (key: InstanceKey, roleLabel: string) => {
      lastRelatedNavigationRef.current = { key, roleLabel };
      selectionStorage.replaceSelection({
        imodelKey: imodelAccess.imodelKey,
        source: NAVIGATION_LINK_SOURCE,
        level: NAVIGATION_SELECTION_LEVEL,
        selectables: [key],
      });
    },
    [imodelAccess.imodelKey, selectionStorage],
  );
  const showPropertiesSearch = !isInitialView && effectiveTab === "properties" && !!data;

  const { width, height, ref } = useResizeDetector();
  const hasTabs = !isInitialView && !!(data && width && height && displayedCount > 0);
  return (
    <UnifiedSelectionContextProvider storage={selectionStorage} selectionLevel={NAVIGATION_SELECTION_LEVEL}>
      <BisCoreIconProvider schemaProvider={imodelAccess}>
        <EditorsRegistryProvider editors={navigationEditorSpecs}>
          <div
            className={
              isInitialView ? "ContentPropertiesWidget ContentPropertiesWidget--initial" : "ContentPropertiesWidget"
            }
          >
            {isInitialView ? (
              <Stack direction="row" className="ContentPropertiesWidget-title">
                <Typography variant="subtitle-sm" render={<div />} className="ContentPropertiesWidget-initial-title">
                  Properties (presentation-content)
                </Typography>
                <WidgetSettingsButton settings={settings} onChange={handleSettingsChange} />
              </Stack>
            ) : (
              <SelectionHeader
                imodelAccess={imodelAccess}
                selectionStorage={selectionStorage}
                current={propertyData.info}
                multiSummary={propertyData.multiSummary}
                isRefreshing={isRefreshing}
                selectedInstancesCount={data && width && height ? displayedCount : 0}
                activeTab={effectiveTab}
                onTabChange={setActiveTab}
                relatedCount={relatedForDisplayed ? related.count : undefined}
                settings={settings}
                onSettingsChange={handleSettingsChange}
                mockEditsCount={mockEditsCount}
                onResetMockEdits={handleResetMockEdits}
                getNavigationPropertyLabel={(key) => {
                  const lastRelated = lastRelatedNavigationRef.current;
                  if (lastRelated && InstanceKey.equals(lastRelated.key, key)) {
                    lastRelatedNavigationRef.current = undefined;
                    return lastRelated.roleLabel;
                  }
                  return displayedPropertiesData
                    ? findNavigationPropertyLabel(displayedPropertiesData, key, propertyData.roleLabels)
                    : undefined;
                }}
              />
            )}
            <div
              id={hasTabs ? TAB_PANEL_ID : undefined}
              role={hasTabs ? "tabpanel" : undefined}
              aria-labelledby={hasTabs ? (effectiveTab === "related" ? RELATED_TAB_ID : PROPERTIES_TAB_ID) : undefined}
              className="ContentPropertiesWidget-tabpanel"
            >
              {showPropertiesSearch ? (
                <TextField
                  className="ContentPropertiesWidget-search"
                  size="small"
                  fullWidth
                  inputRef={searchInputRef}
                  placeholder="Search properties..."
                  value={searchText}
                  onChange={(event) => {
                    setSearchText(event.target.value);
                    setActiveMatchIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && searchText) {
                      event.stopPropagation();
                      setSearchText("");
                      setActiveMatchIndex(0);
                      searchInputRef.current?.focus();
                    } else if (event.key === "Enter" && event.target instanceof HTMLInputElement && matchCount > 0) {
                      event.preventDefault();
                      setActiveMatchIndex((i) =>
                        event.shiftKey ? (i - 1 + matchCount) % matchCount : (i + 1) % matchCount,
                      );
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
                      endAdornment: trimmedSearch ? (
                        <InputAdornment position="end">
                          <span className="ContentPropertiesWidget-search-controls">
                            <Typography
                              variant="caption-md"
                              color="textSecondary"
                              role="status"
                              aria-live="polite"
                              className="ContentPropertiesWidget-search-count"
                              render={<span />}
                            >
                              {matchCount > 0 ? `${safeMatchIndex + 1} of ${matchCount}` : "0 results"}
                            </Typography>
                            {matchCount > 1 ? (
                              <>
                                <IconButton
                                  size="small"
                                  className="ContentPropertiesWidget-search-action"
                                  label="Previous match (Shift+Enter)"
                                  onClick={() => setActiveMatchIndex((i) => (i - 1 + matchCount) % matchCount)}
                                >
                                  <Icon href={svgChevronUp} />
                                </IconButton>
                                <IconButton
                                  size="small"
                                  className="ContentPropertiesWidget-search-action"
                                  label="Next match (Enter)"
                                  onClick={() => setActiveMatchIndex((i) => (i + 1) % matchCount)}
                                >
                                  <Icon href={svgChevronDown} />
                                </IconButton>
                              </>
                            ) : null}
                            <IconButton
                              size="small"
                              className="ContentPropertiesWidget-search-action"
                              label="Clear search"
                              onClick={() => {
                                setSearchText("");
                                setActiveMatchIndex(0);
                                searchInputRef.current?.focus();
                              }}
                            >
                              <Icon href={svgDismiss} />
                            </IconButton>
                          </span>
                        </InputAdornment>
                      ) : undefined,
                    },
                  }}
                />
              ) : null}
              <div className="ContentContainer" aria-busy={isRefreshing}>
                <div ref={ref} className="ContentPropertiesWidget-grid" inert={isRefreshing}>
                  {(() => {
                    if (isOverLimit) {
                      return (
                        <Message>
                          <Typography variant="body-sm" color="textSecondary">
                            {IModelApp.localization.getLocalizedString(
                              "Sample:property-grid.too-many-elements-selected",
                            )}
                          </Typography>
                        </Message>
                      );
                    }
                    if (loadingError !== undefined) {
                      return (
                        <Message>
                          <Typography variant="body-sm" role="alert" color="error">
                            {getErrorMessage(loadingError)}
                          </Typography>
                          <Button size="small" onClick={reload}>
                            Reload
                          </Button>
                        </Message>
                      );
                    }
                    if (isEmpty) {
                      return (
                        <Message>
                          <Typography variant="body-sm" color="textSecondary">
                            {IModelApp.localization.getLocalizedString("Sample:property-grid.no-elements-selected")}
                          </Typography>
                        </Message>
                      );
                    }
                    if (!data || !width || !height) {
                      return (
                        <Message>
                          <CircularProgress
                            size={24}
                            aria-label={IModelApp.localization.getLocalizedString(
                              "Sample:controls.notifications.loading",
                              { defaultValue: "Loading..." },
                            )}
                          />
                        </Message>
                      );
                    }
                    if (effectiveTab === "related") {
                      if (isRelatedLoading) {
                        return (
                          <Message>
                            <CircularProgress
                              size={24}
                              aria-label={IModelApp.localization.getLocalizedString(
                                "Sample:controls.notifications.loading",
                                { defaultValue: "Loading..." },
                              )}
                            />
                          </Message>
                        );
                      }
                      if (relatedError !== undefined) {
                        return (
                          <Message>
                            <Typography variant="body-sm" role="alert" color="error">
                              {getErrorMessage(relatedError)}
                            </Typography>
                            <Button size="small" onClick={related.retry}>
                              Retry
                            </Button>
                          </Message>
                        );
                      }
                      if (!relatedData || (relatedData.groups.length === 0 && !relatedData.linksCollection)) {
                        return (
                          <Message>
                            <Typography variant="body-sm" color="textSecondary">
                              No relationships
                            </Typography>
                          </Message>
                        );
                      }
                      return (
                        <RelationshipsPanel
                          key={`related-${related.revision}`}
                          data={relatedData}
                          onNavigate={handleRelatedNavigate}
                        />
                      );
                    }
                    if (trimmedSearch && filteredProperties && filteredProperties.data.categories.length === 0) {
                      return (
                        <Message>
                          <Typography variant="body-sm" color="textSecondary">
                            No properties matching &ldquo;{trimmedSearch}&rdquo;
                          </Typography>
                          <Button
                            size="small"
                            onClick={() => {
                              setSearchText("");
                              setActiveMatchIndex(0);
                              searchInputRef.current?.focus();
                            }}
                          >
                            Clear search
                          </Button>
                        </Message>
                      );
                    }
                    return (
                      <LoadedPropertyGrid
                        key={`properties-${propertyData.revision}-${editingMode}`}
                        width={width}
                        height={height}
                        data={filteredProperties?.data ?? data}
                        isInitialView={propertyData.isInitialView}
                        editingMode={displayedCount === 1 ? editingMode : "off"}
                        onPropertyUpdated={displayedCount === 1 ? handlePropertyUpdated : undefined}
                        highlight={propertiesHighlight}
                      />
                    );
                  })()}
                </div>
                {isRefreshing && (
                  <div className="ContentPropertiesWidget-refresh-progress">
                    <LinearProgress
                      aria-label={IModelApp.localization.getLocalizedString("Sample:controls.notifications.loading")}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        </EditorsRegistryProvider>
      </BisCoreIconProvider>
    </UnifiedSelectionContextProvider>
  );
}

/** Finds the role (or, if unavailable, the grid label) of the navigation link to the given instance. */
function findNavigationPropertyLabel(
  data: PropertyData,
  key: InstanceKey,
  roleLabels: ReadonlyMap<string, string> | undefined,
): string | undefined {
  const find = (records: PropertyRecord[], arrayLabel?: string): string | undefined => {
    for (const record of records) {
      const label =
        roleLabels?.get(record.property.name) ??
        (record as { roleLabel?: string }).roleLabel ??
        arrayLabel ??
        record.property.displayLabel;
      if (
        record.property.typename === StandardTypeNames.Navigation &&
        record.value.valueFormat === PropertyValueFormat.Primitive
      ) {
        const target = record.value.value as InstanceKey | undefined;
        if (target && InstanceKey.equals(target, key)) {
          return label;
        }
      }
      const nestedLabel = record.value.valueFormat === PropertyValueFormat.Array ? label : undefined;
      const nested = find(record.getChildrenRecords(), nestedLabel);
      if (nested) {
        return nested;
      }
    }
    return undefined;
  };
  return find(Object.values(data.records).flat());
}

/** Extracts populated direct navigation links from property records so they can be mirrored in the Related view. */
function extractDirectNavigationLinks(
  data: PropertyData,
  roleLabels: ReadonlyMap<string, string> | undefined,
): DirectNavigationLink[] {
  const links: DirectNavigationLink[] = [];
  const collect = (records: PropertyRecord[], arrayLabel?: string) => {
    for (const record of records) {
      const roleLabel =
        roleLabels?.get(record.property.name) ??
        (record as { roleLabel?: string }).roleLabel ??
        arrayLabel ??
        record.property.displayLabel;
      if (
        record.property.typename === StandardTypeNames.Navigation &&
        record.value.valueFormat === PropertyValueFormat.Primitive
      ) {
        const key = record.value.value as InstanceKey | undefined;
        if (key?.id && key.className) {
          links.push({ key, displayValue: record.value.displayValue || key.id, roleLabel });
        }
      }
      const nestedLabel = record.value.valueFormat === PropertyValueFormat.Array ? roleLabel : undefined;
      collect(record.getChildrenRecords(), nestedLabel);
    }
  };
  collect(Object.values(data.records).flat());
  return links;
}

function Message({ children }: { children: React.ReactNode }) {
  return <Stack className="ContentPropertiesWidget-message">{children}</Stack>;
}

/** Loads the selection heading and property records together. */
function usePropertyData(
  content: Content | undefined,
  isLoading: boolean,
  imodel: IModelConnection,
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string },
  labelFactory: IInstanceLabelSelectClauseFactory,
  isInitialView: boolean,
) {
  const [state, setState] = useState<{
    imodel?: IModelConnection;
    content?: Content;
    revision?: number;
    isInitialView?: boolean;
    data?: PropertyData;
    roleLabels?: ReadonlyMap<string, string>;
    info?: InstanceInfo;
    multiSummary?: SelectionClassSummary;
    error?: unknown;
  }>({});
  // Cancel unfinished formatting when a newer selection starts loading, but keep the displayed records' handlers.
  const waitForLatestContent = isLoading && (state.content !== content || state.isInitialView !== isInitialView);
  useEffect(() => {
    if (!content) {
      // oxlint-disable-next-line react/set-state-in-effect
      setState({});
      return undefined;
    }
    if (waitForLatestContent) {
      return undefined;
    }
    let cancelled = false;
    if (isInitialView) {
      createPropertyData(content, imodelAccess.imodelKey, { initialView: true }).then(
        (data) =>
          !cancelled &&
          setState((prev) => ({ imodel, content, data, isInitialView: true, revision: (prev.revision ?? 0) + 1 })),
        (error: unknown) => !cancelled && setState({ imodel, content, isInitialView: true, error }),
      );
      return () => {
        cancelled = true;
      };
    }
    Promise.all([
      createPropertyData(content, imodelAccess.imodelKey),
      content.items.length === 1
        ? loadInstanceInfo(imodelAccess, content.items[0].primaryKey, labelFactory)
        : undefined,
      content.items.length > 1 ? loadSelectionClassSummary(imodelAccess, content.items) : undefined,
      getNavigationRoleLabels(imodel, content.descriptor),
    ]).then(
      ([data, info, multiSummary, roleLabels]) =>
        !cancelled &&
        setState((prev) => ({
          imodel,
          content,
          data,
          info,
          multiSummary,
          roleLabels,
          isInitialView: false,
          revision: (prev.revision ?? 0) + 1,
        })),
      (error: unknown) => !cancelled && setState({ imodel, content, isInitialView: false, error }),
    );
    return () => {
      cancelled = true;
    };
  }, [content, waitForLatestContent, imodel, imodelAccess, labelFactory, isInitialView]);
  return content && state.imodel === imodel ? state : {};
}

/** Lazily loads related-element groups only when the Relationships tab is active, caching per loaded content. */
function useRelatedData(
  content: Content | undefined,
  propertiesData: PropertyData | undefined,
  roleLabels: ReadonlyMap<string, string> | undefined,
  enabled: boolean,
  imodel: IModelConnection,
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string },
  labelFactory: IInstanceLabelSelectClauseFactory,
) {
  const [state, setState] = useState<{
    imodel?: IModelConnection;
    content?: Content;
    propertiesData?: PropertyData;
    revision?: number;
    data?: RelatedData;
    count?: number;
    error?: unknown;
  }>({});
  const activeLoadRef = useRef<
    { imodel: IModelConnection; content: Content; propertiesData: PropertyData; retryToken: number } | undefined
  >(undefined);
  const [retryToken, setRetryToken] = useState(0);
  const retry = useCallback(() => {
    setState({});
    setRetryToken((t) => t + 1);
  }, []);
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      activeLoadRef.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (!enabled || !content || !propertiesData || content.items.length !== 1) {
      return;
    }
    if (
      activeLoadRef.current?.imodel === imodel &&
      activeLoadRef.current.content === content &&
      activeLoadRef.current.propertiesData === propertiesData &&
      activeLoadRef.current.retryToken === retryToken
    ) {
      return;
    }
    activeLoadRef.current = { imodel, content, propertiesData, retryToken };
    const isCurrent = () =>
      !unmountedRef.current &&
      activeLoadRef.current?.imodel === imodel &&
      activeLoadRef.current.content === content &&
      activeLoadRef.current.propertiesData === propertiesData &&
      activeLoadRef.current.retryToken === retryToken;
    void loadRelatedData({
      target: content.items[0].primaryKey,
      imodel,
      imodelAccess,
      linksLabel: IModelApp.localization.getLocalizedString("Sample:property-grid.links", { defaultValue: "Links" }),
      labelFactory,
      directLinks: extractDirectNavigationLinks(propertiesData, roleLabels),
    }).then(
      (data) => {
        if (!isCurrent()) {
          return;
        }
        setState((prev) => ({
          imodel,
          content,
          propertiesData,
          data,
          count: data.totalCount,
          revision: (prev.revision ?? 0) + 1,
        }));
      },
      (error: unknown) => {
        if (isCurrent()) {
          setState({ imodel, content, propertiesData, error });
        }
      },
    );
  }, [content, propertiesData, roleLabels, enabled, imodel, imodelAccess, labelFactory, retryToken]);
  return { ...(content && state.imodel === imodel ? state : {}), retry };
}

function applyMockEdits(data: PropertyData, edits: ReadonlyMap<string, PropertyValue> | undefined): PropertyData {
  if (!edits?.size) {
    return data;
  }
  const patchRecord = (record: PropertyRecord): PropertyRecord => {
    const edited = edits.get(record.property.name);
    if (edited) {
      const updated = record.copyWithNewValue(edited);
      Object.assign(updated, { imodelKey: (record as { imodelKey?: string }).imodelKey });
      return updated;
    }
    return record;
  };
  return {
    ...data,
    reusePropertyDataState: true,
    records: Object.fromEntries(
      Object.entries(data.records).map(([category, records]) => [category, records.map(patchRecord)]),
    ),
  };
}

function LoadedPropertyGrid({
  data,
  width,
  height,
  isInitialView,
  editingMode = "off",
  onPropertyUpdated,
  highlight,
}: {
  data: PropertyData;
  width: number;
  height: number;
  isInitialView?: boolean;
  editingMode?: EditingMode;
  onPropertyUpdated?: (args: PropertyUpdatedArgs) => Promise<boolean>;
  highlight?: HighlightingComponentProps;
}) {
  const [modelSource] = useState(() => {
    const source = new PropertyGridModelSource(new StableKeyGridItemFactory());
    source.setPropertyData(data);
    return source;
  });
  const appliedData = useRef(data);
  const dataProvider = useMemo(() => new ContentPropertyDataProvider(data), [data]);
  useLayoutEffect(() => {
    if (appliedData.current !== data) {
      modelSource.setPropertyData(data);
      appliedData.current = data;
    }
  }, [data, modelSource]);
  const model = useSyncExternalStore(
    (listener) => modelSource.onModelChanged.addListener(listener),
    () => modelSource.getModel(),
  );
  const eventHandler = usePropertyGridEventHandler({ modelSource });
  const handleAlwaysEditingClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".components-property-record--horizontal")) {
      return;
    }
    // Keep interactive controls, expandable non-primitive labels, and column resizers working,
    // while preventing label/row clicks from toggling isEditing (which triggers components-react's
    // hardcoded 28px useResetHeightOnEdit on taller rows).
    if (
      target.closest(
        "button, input, textarea, select, a, [role='combobox'], .components-nonprimitive-property-label-renderer, .core-element-separator",
      )
    ) {
      return;
    }
    event.stopPropagation();
  }, []);
  if (!model) {
    return null;
  }
  const isEditing = editingMode === "on";
  return (
    <div
      className={isEditing ? "ContentPropertiesWidget-always-editing" : undefined}
      onClickCapture={isEditing ? handleAlwaysEditingClickCapture : undefined}
    >
      <VirtualizedPropertyGrid
        width={width}
        height={height}
        dataProvider={dataProvider}
        model={model}
        eventHandler={eventHandler}
        orientation={Orientation.Horizontal}
        isOrientationFixed={!isInitialView}
        horizontalOrientationMinWidth={isInitialView ? 500 : undefined}
        isPropertyEditingEnabled={isEditing}
        alwaysShowEditor={isEditing ? () => true : undefined}
        onPropertyUpdated={onPropertyUpdated}
        highlight={highlight}
        editorSystem="new"
      />
    </div>
  );
}

/** Assigns stable React keys from `selectionKey` so incremental `setPropertyData` updates keep existing rows mounted. */
class StableKeyGridItemFactory extends MutableGridItemFactory {
  public override createPrimitiveProperty(...args: Parameters<MutableGridItemFactory["createPrimitiveProperty"]>) {
    return withStableKey(super.createPrimitiveProperty(...args));
  }
  public override createArrayProperty(...args: Parameters<MutableGridItemFactory["createArrayProperty"]>) {
    return withStableKey(super.createArrayProperty(...args));
  }
  public override createStructProperty(...args: Parameters<MutableGridItemFactory["createStructProperty"]>) {
    return withStableKey(super.createStructProperty(...args));
  }
  public override createGridCategory(...args: Parameters<MutableGridItemFactory["createGridCategory"]>) {
    return withStableKey(super.createGridCategory(...args));
  }
}

function withStableKey<T extends { readonly key: string; selectionKey: string }>(item: T): T {
  (item as { key: string }).key = item.selectionKey;
  return item;
}

class ContentPropertyDataProvider implements IPropertyDataProvider {
  public onDataChanged = new PropertyDataChangeEvent();

  public constructor(private readonly data: PropertyData) {}

  public async getData(): Promise<PropertyData> {
    return this.data;
  }
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
