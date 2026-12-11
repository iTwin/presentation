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
import { Button, CircularProgress, LinearProgress, Stack, Typography } from "@mui/material";
import { BisCoreIconProvider } from "./BisCoreIcons";
import { createNavigationEditorSpec, createUrlTextEditorSpec } from "./NavigationPropertyEditor";
import { createRelatedRecords, REFERENCE_GROUP_TYPE } from "./RelatedCollections";
import { getNavigationRoleLabels } from "./RelationshipLabels";
import { loadInstanceInfo, NAVIGATION_SELECTION_LEVEL, SelectionHeader } from "./SelectionHeader";
import { createPropertyData, RELATED_CATEGORY } from "./TransformToPropertyRecord";
import { DEFAULT_WIDGET_SETTINGS, WidgetSettingsButton } from "./WidgetSettings";

import type { PropertyRecord, PropertyValue } from "@itwin/appui-abstract";
import type { IPropertyDataProvider, PropertyData, PropertyUpdatedArgs } from "@itwin/components-react";
import type { IModelConnection } from "@itwin/core-frontend";
import type { Content } from "@itwin/presentation-content-react";
import type {
  ECSchemaProvider,
  ECSqlQueryExecutor,
  IInstanceLabelSelectClauseFactory,
} from "@itwin/presentation-shared";
import type { DirectNavigationLink } from "./RelatedCollections";
import type { InstanceInfo, PropertiesTab } from "./SelectionHeader";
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
  const loadingError =
    error ??
    (!isLoading && propertyData.content === content ? propertyData.error : undefined) ??
    (effectiveTab === "related" && related.content === propertyData.content ? related.error : undefined);
  const data = !isOverLimit && !isEmpty && loadingError === undefined ? displayedPropertiesData : undefined;
  const relatedForDisplayed = related.content === propertyData.content;
  const relatedData =
    !isOverLimit && !isEmpty && loadingError === undefined && relatedForDisplayed ? related.data : undefined;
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

  const { width, height, ref } = useResizeDetector();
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
                <Typography className="ContentPropertiesWidget-initial-title">
                  Properties (presentation-content)
                </Typography>
                <WidgetSettingsButton settings={settings} onChange={handleSettingsChange} />
              </Stack>
            ) : (
              <SelectionHeader
                imodelAccess={imodelAccess}
                selectionStorage={selectionStorage}
                current={propertyData.info}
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
                  const primary = effectiveTab === "related" ? relatedData : displayedPropertiesData;
                  const secondary = effectiveTab === "related" ? displayedPropertiesData : relatedData;
                  return (
                    (primary ? findNavigationPropertyLabel(primary, key, propertyData.roleLabels) : undefined) ??
                    (secondary ? findNavigationPropertyLabel(secondary, key, propertyData.roleLabels) : undefined)
                  );
                }}
              />
            )}
            <div className="ContentContainer" aria-busy={isRefreshing}>
              <div
                ref={ref}
                className={
                  effectiveTab === "related"
                    ? "ContentPropertiesWidget-grid ContentPropertiesWidget-grid--related"
                    : "ContentPropertiesWidget-grid"
                }
                inert={isRefreshing}
              >
                {(() => {
                  if (isOverLimit) {
                    return (
                      <Message>
                        {IModelApp.localization.getLocalizedString("Sample:property-grid.too-many-elements-selected")}
                      </Message>
                    );
                  }
                  if (loadingError !== undefined) {
                    return (
                      <Message>
                        <Typography color="error">{getErrorMessage(loadingError)}</Typography>
                        <Button onClick={reload}>Reload</Button>
                      </Message>
                    );
                  }
                  if (isEmpty) {
                    return (
                      <Message>
                        {IModelApp.localization.getLocalizedString("Sample:property-grid.no-elements-selected")}
                      </Message>
                    );
                  }
                  if (!data || !width || !height) {
                    return (
                      <Message>
                        <CircularProgress size={24} />
                      </Message>
                    );
                  }
                  if (effectiveTab === "related") {
                    if (isRelatedLoading) {
                      return (
                        <Message>
                          <CircularProgress size={24} />
                        </Message>
                      );
                    }
                    if (!relatedData) {
                      return <Message>No relationships</Message>;
                    }
                    return (
                      <LoadedPropertyGrid
                        key={`related-${related.revision}`}
                        width={width}
                        height={height}
                        data={relatedData}
                      />
                    );
                  }
                  return (
                    <LoadedPropertyGrid
                      key={`properties-${propertyData.revision}-${editingMode}`}
                      width={width}
                      height={height}
                      data={data}
                      isInitialView={propertyData.isInitialView}
                      editingMode={displayedCount === 1 ? editingMode : "off"}
                      onPropertyUpdated={displayedCount === 1 ? handlePropertyUpdated : undefined}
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
      const nestedLabel =
        record.property.typename === REFERENCE_GROUP_TYPE || record.value.valueFormat === PropertyValueFormat.Array
          ? label
          : undefined;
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
      getNavigationRoleLabels(imodel, content.descriptor),
    ]).then(
      ([data, info, roleLabels]) =>
        !cancelled &&
        setState((prev) => ({
          imodel,
          content,
          data,
          info,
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

/** Lazily loads related-element collections only when the Relationships tab is active, caching per loaded content. */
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
    data?: PropertyData;
    count?: number;
    error?: unknown;
  }>({});
  useEffect(() => {
    if (!content || !propertiesData || content.items.length !== 1) {
      return undefined;
    }
    if (!enabled || (state.imodel === imodel && state.content === content && state.propertiesData === propertiesData)) {
      return undefined;
    }
    let cancelled = false;
    const isCancelled = () => cancelled;
    void createRelatedRecords({
      target: content.items[0].primaryKey,
      imodel,
      imodelAccess,
      linksLabel: IModelApp.localization.getLocalizedString("Sample:property-grid.links", { defaultValue: "Links" }),
      labelFactory,
      directLinks: extractDirectNavigationLinks(propertiesData, roleLabels),
      replaceRecord: (previous, next) => {
        if (isCancelled()) {
          return;
        }
        setState((current) => {
          const currentRelated = current.data;
          if (current.content !== content || !currentRelated) {
            return current;
          }
          return {
            ...current,
            data: {
              ...currentRelated,
              reusePropertyDataState: true,
              records: {
                ...currentRelated.records,
                [RELATED_CATEGORY.name]: currentRelated.records[RELATED_CATEGORY.name].map((r) =>
                  r === previous ? next : r,
                ),
              },
            },
          };
        });
      },
    }).then(
      ({ records, totalCount }) => {
        if (isCancelled()) {
          return;
        }
        const data: PropertyData | undefined =
          records.length > 0
            ? {
                label: propertiesData.label,
                categories: [{ ...RELATED_CATEGORY, expand: true }],
                records: { [RELATED_CATEGORY.name]: records },
              }
            : undefined;
        setState((prev) => ({
          imodel,
          content,
          propertiesData,
          data,
          count: totalCount,
          revision: (prev.revision ?? 0) + 1,
        }));
      },
      (error: unknown) => {
        if (!isCancelled()) {
          setState({ imodel, content, propertiesData, error });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    content,
    propertiesData,
    roleLabels,
    enabled,
    imodel,
    imodelAccess,
    labelFactory,
    state.imodel,
    state.content,
    state.propertiesData,
  ]);
  return content && state.imodel === imodel ? state : {};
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
}: {
  data: PropertyData;
  width: number;
  height: number;
  isInitialView?: boolean;
  editingMode?: EditingMode;
  onPropertyUpdated?: (args: PropertyUpdatedArgs) => Promise<boolean>;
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
