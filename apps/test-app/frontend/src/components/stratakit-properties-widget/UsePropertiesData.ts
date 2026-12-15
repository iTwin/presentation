/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { BeEvent } from "@itwin/core-bentley";
import { IModelApp } from "@itwin/core-frontend";
import { useContent, useUnifiedSelectionContent } from "@itwin/presentation-content-react";
import {
  createECSchemaProvider,
  createECSqlQueryExecutor,
  createIModelKey,
  createValueFormatter,
  registerTxnListeners,
} from "@itwin/presentation-core-interop";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { createPropertiesContentConfiguration } from "./ContentConfiguration";
import { useClassLabels, useInstanceLabels } from "./InstanceLabels";
import { createPropertiesViewModel } from "./PropertiesViewModel";
import { withSampleNestedValues } from "./SampleNestedValues";
import {
  getSimulatedElementContent,
  isSimulatedElement,
  SIMULATED_IMODEL_NAME,
  withSimulatedElement,
  withSimulatedElementLabel,
} from "./SimulatedIModel";
import { translate } from "./Translate";

import type { IModelConnection } from "@itwin/core-frontend";
import type { ContentConfiguration } from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type {
  DeepReadonly,
  ECSchemaProvider,
  ECSqlQueryExecutor,
  Event,
  InstanceKey,
} from "@itwin/presentation-shared";
import type {
  PropertiesViewModel,
  PropertiesViewModelOptions,
  PropertyCategoryModel,
  PropertyRowModel,
} from "./PropertiesViewModel";

export type Key = DeepReadonly<InstanceKey>;
export type IModelAccess = ECSqlQueryExecutor & ECSchemaProvider & { imodelKey: string };

const SELECTION_SOURCE = "StrataKitPropertiesWidget";

/**
 * Test data for what the test iModel doesn't have, so that the panel's handling of it can be tried out. Not meant to
 * be part of a real properties widget.
 */
export interface PropertiesDemoData {
  /** Adds fake struct and array properties to every instance (see `SampleNestedValues.ts`). */
  sampleNestedValues: boolean;
  /** Adds an element of another iModel to the selection (see `SimulatedIModel.ts`). */
  simulateOtherIModel: boolean;
}

export type PropertiesStatus =
  | { kind: "over-limit" }
  | { kind: "error"; error: unknown; reload: () => void }
  | { kind: "no-selection" }
  | { kind: "loading" }
  | { kind: "ready"; viewModel: PropertiesViewModel; content: Content };

/** What's needed to load properties of any instance in the same way as properties of the selection. */
export interface PropertiesLoader {
  imodelAccess: IModelAccess;
  imodelChanged: Event<() => void>;
  getContentConfiguration: (props: {
    imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  }) => Promise<ContentConfiguration>;
  formatter: ReturnType<typeof useValueFormatter>;
  options: PropertiesViewModelOptions;
}

export interface PropertiesData {
  loader: PropertiesLoader;
  status: PropertiesStatus;
  /** Instances whose properties were opened from links, on top of the selection. */
  navigationStack: Key[];
  showProperties: (key: Key) => void;
  goBack: () => void;
  selectInstance: (key: Key) => void;
  /** Replaces the selection with the given instances, e.g. ones having one of differing values of a property. */
  selectInstances: (keys: Key[]) => void;
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  /** Name of the iModel that an element of the selection is in. */
  getIModelName: (key: Key) => string;
  /** Changes whenever properties of other instances are shown, so that views can reset their state. */
  viewVersion: number;
}

/**
 * Loads properties of the selected instances, or of instances opened from links, and keeps track of navigation
 * between them.
 */
export function usePropertiesData(props: { imodel: IModelConnection; demoData: PropertiesDemoData }): PropertiesData {
  const { imodel, demoData } = props;
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }
  const selectionStorage = unifiedSelectionContext.storage;

  const imodelAccess = useMemo<IModelAccess>(
    () => ({
      ...createECSqlQueryExecutor(imodel),
      ...createECSchemaProvider(imodel),
      imodelKey: createIModelKey(imodel),
    }),
    [imodel],
  );
  const [imodelChanged] = useState(() => new BeEvent<() => void>());
  useEffect(() => {
    if (imodel.isBriefcaseConnection()) {
      return registerTxnListeners(imodel.txns, () => imodelChanged.raiseEvent());
    }
    return undefined;
  }, [imodel, imodelChanged]);

  const getContentConfiguration = useCallback(
    async (configProps: { imodelAccess: ECSqlQueryExecutor & ECSchemaProvider }) =>
      createPropertiesContentConfiguration(configProps),
    [],
  );

  const [navigationStack, setNavigationStack] = useState<Key[]>([]);
  const [viewVersion, setViewVersion] = useState(0);
  const resetView = useCallback(() => setViewVersion((prev) => prev + 1), []);

  const selectionContent = useUnifiedSelectionContent({
    imodelAccess,
    imodelChanged,
    selectionStorage,
    getContentConfiguration,
  });

  // After a selection change, keep showing current properties until content of the new selection is loaded, rather
  // than flashing content of the previous selection while properties of an instance opened from a link are shown.
  const latestSelectionContent = useLatest(selectionContent);
  const pendingSelection = useRef<{ staleContent: Content | undefined; sawLoading: boolean }>(undefined);
  const [hasPendingSelection, setHasPendingSelection] = useState(false);
  useEffect(
    () =>
      selectionStorage.selectionChangeEvent.addListener(({ imodelKey }) => {
        if (imodelKey === imodelAccess.imodelKey) {
          pendingSelection.current = { staleContent: latestSelectionContent.current.content, sawLoading: false };
          setHasPendingSelection(true);
        }
      }),
    [selectionStorage, imodelAccess, latestSelectionContent],
  );
  useEffect(() => {
    const pending = pendingSelection.current;
    if (!hasPendingSelection || !pending) {
      return;
    }
    if (selectionContent.isLoading) {
      pending.sawLoading = true;
      return;
    }
    const contentChanged = selectionContent.content !== pending.staleContent;
    const isSettled =
      contentChanged ||
      pending.sawLoading ||
      selectionContent.error !== undefined ||
      selectionContent.selectedInstancesCount === 0 ||
      selectionContent.isOverLimit;
    if (!isSettled) {
      return;
    }
    pendingSelection.current = undefined;
    setHasPendingSelection(false);
    setNavigationStack((prev) => (prev.length > 0 ? [] : prev));
    resetView();
  }, [hasPendingSelection, selectionContent, resetView]);

  const showProperties = useCallback(
    (key: Key) => {
      setNavigationStack((prev) => [...prev, key]);
      resetView();
    },
    [resetView],
  );
  const goBack = useCallback(() => {
    setNavigationStack((prev) => prev.slice(0, -1));
    resetView();
  }, [resetView]);
  // Simulated elements of other iModels can't be selected in the opened iModel.
  const selectInstance = useCallback(
    (key: Key) => {
      if (isSimulatedElement(key)) {
        return;
      }
      selectionStorage.replaceSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        selectables: [{ className: key.className, id: key.id }],
        level: 0,
      });
    },
    [selectionStorage, imodelAccess],
  );

  const selectInstances = useCallback(
    (keys: Key[]) => {
      const selectables = keys
        .filter((key) => !isSimulatedElement(key))
        .map(({ className, id }) => ({ className, id }));
      if (selectables.length === 0) {
        return;
      }
      selectionStorage.replaceSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        selectables,
        level: 0,
      });
    },
    [selectionStorage, imodelAccess],
  );

  const currentInstance = navigationStack.length > 0 ? navigationStack[navigationStack.length - 1] : undefined;
  const navigationContent = useInstanceContent({
    loader: { imodelAccess, imodelChanged, getContentConfiguration },
    instanceKey: currentInstance,
  });
  const { sampleNestedValues, simulateOtherIModel } = demoData;
  // The simulated element is added before sample values, so that it gets sample values of its own. Its properties
  // can't be loaded from the iModel, so when it's opened, they're taken from the selection's content.
  const simulatedInstanceContent =
    currentInstance && isSimulatedElement(currentInstance) && selectionContent.content
      ? getSimulatedElementContent(selectionContent.content)
      : undefined;
  const activeContent = withSampleValuesIf(
    simulatedInstanceContent
      ? { ...selectionContent, content: simulatedInstanceContent }
      : currentInstance
        ? navigationContent
        : withSimulatedElementIf(selectionContent, simulateOtherIModel),
    sampleNestedValues,
  );

  const formatter = useValueFormatter(imodel);
  const options = useMemo<PropertiesViewModelOptions>(
    () => ({
      fields: "common",
      targetCategoryLabel: translate("target-category"),
      aspectsCategoryLabel: translate("aspects-category"),
      formatVaries: (valuesCount) => translate("varies", { number: `${valuesCount}` }),
    }),
    [],
  );
  const viewModelState = usePropertiesViewModel({
    content: activeContent.content,
    formatter,
    schemaProvider: imodelAccess,
    options,
  });
  const viewModel = viewModelState.viewModel;

  const labelKeys = useMemo(
    () => [...navigationStack, ...(viewModel ? collectInstanceKeys(viewModel) : [])],
    [navigationStack, viewModel],
  );
  const loadedInstanceLabels = useInstanceLabels({ imodelAccess, keys: labelKeys });
  const classLabels = useClassLabels({
    imodelAccess,
    classNames: useMemo(() => viewModel?.instanceKeys.map((key) => key.className) ?? [], [viewModel]),
  });
  const instanceLabels = useMemo(
    () =>
      withSimulatedElementLabel({
        instanceLabels: loadedInstanceLabels,
        instanceKeys: viewModel?.instanceKeys ?? [],
        classLabels,
      }),
    [loadedInstanceLabels, viewModel, classLabels],
  );
  const imodelName = imodel.name;
  const getIModelName = useCallback(
    (key: Key) => (isSimulatedElement(key) ? SIMULATED_IMODEL_NAME : imodelName),
    [imodelName],
  );

  const loadingError = activeContent.error ?? viewModelState.error;
  const status = ((): PropertiesStatus => {
    if (!currentInstance && selectionContent.isOverLimit) {
      return { kind: "over-limit" };
    }
    if (loadingError !== undefined) {
      return { kind: "error", error: loadingError, reload: activeContent.reload };
    }
    if (!currentInstance && selectionContent.selectedInstancesCount === 0) {
      return { kind: "no-selection" };
    }
    if (!viewModel || !activeContent.content) {
      return { kind: "loading" };
    }
    return { kind: "ready", viewModel, content: activeContent.content };
  })();

  return {
    loader: useMemo(
      () => ({ imodelAccess, imodelChanged, getContentConfiguration, formatter, options }),
      [imodelAccess, imodelChanged, getContentConfiguration, formatter, options],
    ),
    status,
    navigationStack,
    showProperties,
    goBack,
    selectInstance,
    selectInstances,
    instanceLabels,
    classLabels,
    getIModelName,
    viewVersion,
  };
}

/**
 * Loads content of a single instance. While content of another instance loads, the content hook still returns the
 * previous content, which is hidden here.
 */
function useInstanceContent(props: {
  loader: Pick<PropertiesLoader, "imodelAccess" | "imodelChanged" | "getContentConfiguration">;
  instanceKey: Key | undefined;
}) {
  const { loader, instanceKey } = props;
  const targets = useMemo(
    () => (instanceKey ? [{ primaryClass: instanceKey.className, instanceIds: [instanceKey.id] }] : undefined),
    [instanceKey],
  );
  const result = useContent({
    imodelAccess: loader.imodelAccess,
    imodelChanged: loader.imodelChanged,
    targets,
    getContentConfiguration: loader.getContentConfiguration,
  });
  const isCurrent = !!instanceKey && !!result.content?.items.some((item) => item.primaryKey.id === instanceKey.id);
  return { ...result, content: isCurrent ? result.content : undefined };
}

function withSimulatedElementIf<T extends { content?: Content }>(result: T, enabled: boolean): T {
  // Content with the simulated element is cached for the original content, so its identity is stable between renders.
  return enabled && result.content ? { ...result, content: withSimulatedElement(result.content) } : result;
}

function withSampleValuesIf<T extends { content?: Content }>(result: T, enabled: boolean): T {
  // Content with sample values is cached for the original content, so its identity is stable between renders.
  return enabled && result.content ? { ...result, content: withSampleNestedValues(result.content) } : result;
}

/** Collects keys of instances referenced by the view model, whose labels are needed for display. */
function collectInstanceKeys(viewModel: PropertiesViewModel): Key[] {
  const keys: Key[] = [...viewModel.instanceKeys];
  const visitRows = (rows: PropertyRowModel[]) =>
    rows.forEach((row) => {
      if (row.instanceKey) {
        keys.push(row.instanceKey);
      }
      if (row.instancesWithValue) {
        keys.push(...row.instancesWithValue);
      }
      if (row.value.kind === "instances") {
        keys.push(...row.value.keys);
      }
      if (row.children) {
        visitRows(row.children);
      }
    });
  const visitCategories = (categories: PropertyCategoryModel[]) =>
    categories.forEach((category) => {
      visitRows(category.rows);
      visitCategories(category.childCategories);
    });
  visitRows(viewModel.relatedElements);
  visitCategories(viewModel.categories);
  return keys;
}

/** Creates a value formatter that formats values with kinds of quantities using the active unit system. */
function useValueFormatter(imodel: IModelConnection) {
  const [unitSystemVersion, setUnitSystemVersion] = useState(0);
  useEffect(
    () =>
      IModelApp.quantityFormatter.onActiveFormattingUnitSystemChanged.addListener(() =>
        setUnitSystemVersion((prev) => prev + 1),
      ),
    [],
  );
  return useMemo(
    () =>
      createValueFormatter({
        // The app replaces formats provider when an iModel is opened, so look it up when formatting.
        formatsProvider: { getFormat: async (...args) => IModelApp.formatsProvider.getFormat(...args) },
        unitsProvider: IModelApp.quantityFormatter,
        imodel,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [imodel, unitSystemVersion],
  );
}

/** Maps loaded content to a view model, keeping the previous view model while mapping new content. */
function usePropertiesViewModel(props: {
  content: Content | undefined;
  formatter: ReturnType<typeof useValueFormatter>;
  schemaProvider: ECSchemaProvider;
  options: PropertiesViewModelOptions;
}) {
  const { content, formatter, schemaProvider, options } = props;
  const [state, setState] = useState<{ viewModel?: PropertiesViewModel; error?: unknown }>({});
  useEffect(() => {
    if (!content) {
      // oxlint-disable-next-line react/set-state-in-effect
      setState({});
      return undefined;
    }
    let cancelled = false;
    createPropertiesViewModel({ ...content, formatter, schemaProvider, options }).then(
      (viewModel) => !cancelled && setState({ viewModel }),
      (error: unknown) => !cancelled && setState({ error }),
    );
    return () => {
      cancelled = true;
    };
  }, [content, formatter, schemaProvider, options]);
  return content ? state : {};
}

/** Keeps the latest value in a ref, so callbacks can use it without depending on it. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useInsertionEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

/** A boolean or string setting persisted in local storage. */
export function usePersistedState<T>(key: string, defaultValue: T): [T, (value: T) => void] {
  const storageKey = `test-app/stratakit-properties-widget/${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored !== null ? (JSON.parse(stored) as T) : defaultValue;
    } catch {
      return defaultValue;
    }
  });
  const update = useCallback(
    (newValue: T) => {
      setValue(newValue);
      localStorage.setItem(storageKey, JSON.stringify(newValue));
    },
    [storageKey],
  );
  return [value, update];
}
