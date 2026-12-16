/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import { BeEvent } from "@itwin/core-bentley";
import { IModelApp } from "@itwin/core-frontend";
import { createIModelContentConfiguration } from "@itwin/presentation-content";
import { useContent } from "@itwin/presentation-content-react";
import {
  createECSchemaProvider,
  createECSqlQueryExecutor,
  createIModelKey,
  createValueFormatter,
  registerTxnListeners,
} from "@itwin/presentation-core-interop";
import { normalizeFullClassName } from "@itwin/presentation-shared";
import { Selectable, Selectables, TRANSIENT_ELEMENT_CLASSNAME } from "@itwin/unified-selection";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { useClassLabels, useInstanceLabels } from "./InstanceLabels";
import { APP_SELECTION_LEVEL, DROPDOWN_SELECTION_LEVEL, snapshotSelection } from "./MultiIModelSelection";
import { createPropertiesViewModel } from "./PropertiesViewModel";
import { withSampleNestedValues } from "./SampleNestedValues";
import { translate } from "./Translate";

import type { IModelConnection } from "@itwin/core-frontend";
import type { ContentConfiguration, ContentTarget } from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type {
  DeepReadonly,
  EC,
  ECSchemaProvider,
  ECSqlQueryExecutor,
  Event,
  InstanceKey,
} from "@itwin/presentation-shared";
import type { SelectionStorage } from "@itwin/unified-selection";
import type {
  PropertiesViewModel,
  PropertiesViewModelOptions,
  PropertyCategoryModel,
  PropertyRowModel,
} from "./PropertiesViewModel";

export type Key = DeepReadonly<InstanceKey>;
export type IModelAccess = ECSqlQueryExecutor & ECSchemaProvider & { imodelKey: string };

export const SELECTION_SOURCE = "StrataKitPropertiesWidget";
const INSTANCES_LIMIT = 100;

/**
 * Test data for what the test iModel doesn't have, so that the panel's handling of it can be tried out. Not meant to
 * be part of a real properties widget.
 */
export interface PropertiesDemoData {
  /** Adds fake struct and array properties to every instance (see `SampleNestedValues.ts`). */
  sampleNestedValues: boolean;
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
  /** Deepest non-empty selection level currently displayed (`0`, `1`, or `2`). */
  activeLevel: number;
  /** Replaces level-0 selection with a single instance and clears higher levels. */
  selectInstance: (key: Key) => void;
  /** Replaces level-0 selection with the given instances, e.g. ones having one of differing values of a property. */
  selectInstances: (keys: Key[]) => void;
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  /** Name of the iModel that an element of the selection is in. */
  getIModelName: (key: Key) => string;
  /** Changes whenever properties of other instances are shown, so that views can reset their state. */
  viewVersion: number;
}

/**
 * Loads properties for the deepest non-empty selection level (0: app selection, 1: selection dropdown,
 * 2: navigation property drill-in) of the active iModel in `selectionStorage`.
 */
export function usePropertiesData(props: {
  imodel: IModelConnection;
  /** Additional instance keys whose labels should be resolved alongside the view model (e.g. history entries). */
  extraLabelKeys?: readonly Key[];
  demoData: PropertiesDemoData;
}): PropertiesData {
  const { imodel, extraLabelKeys, demoData } = props;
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
      createIModelContentConfiguration({ imodelAccess: configProps.imodelAccess, compactRelatedElements: true }),
    [],
  );

  const activeSelection = useActiveLevelSelection(selectionStorage, imodelAccess.imodelKey);

  const [viewVersion, setViewVersion] = useState(0);
  const prevSelectionIdentityRef = useRef(activeSelection.signature);
  useEffect(() => {
    if (prevSelectionIdentityRef.current !== activeSelection.signature) {
      prevSelectionIdentityRef.current = activeSelection.signature;
      // oxlint-disable-next-line react/set-state-in-effect
      setViewVersion((prev) => prev + 1);
    }
  }, [activeSelection.signature]);

  const contentResult = useContent({
    imodelAccess,
    imodelChanged,
    targets: activeSelection.targets,
    getContentConfiguration,
  });

  const selectInstance = useCallback(
    (key: Key) => {
      selectionStorage.clearSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        level: DROPDOWN_SELECTION_LEVEL,
      });
      selectionStorage.replaceSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        selectables: [{ className: key.className, id: key.id }],
        level: APP_SELECTION_LEVEL,
      });
    },
    [selectionStorage, imodelAccess],
  );

  const selectInstances = useCallback(
    (keys: Key[]) => {
      const selectables = keys.map(({ className, id }) => ({ className, id }));
      if (selectables.length === 0) {
        return;
      }
      selectionStorage.clearSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        level: DROPDOWN_SELECTION_LEVEL,
      });
      selectionStorage.replaceSelection({
        imodelKey: imodelAccess.imodelKey,
        source: SELECTION_SOURCE,
        selectables,
        level: APP_SELECTION_LEVEL,
      });
    },
    [selectionStorage, imodelAccess],
  );

  const { sampleNestedValues } = demoData;
  const activeContent = withSampleValuesIf(contentResult, sampleNestedValues);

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
    () => [...(extraLabelKeys ?? []), ...(viewModel ? collectInstanceKeys(viewModel) : [])],
    [extraLabelKeys, viewModel],
  );
  const instanceLabels = useInstanceLabels({ imodelAccess, keys: labelKeys });
  const classLabels = useClassLabels({
    imodelAccess,
    classNames: useMemo(() => viewModel?.instanceKeys.map((key) => key.className) ?? [], [viewModel]),
  });
  const imodelName = imodel.name || imodel.iModelId || "";
  const getIModelName = useCallback(() => imodelName, [imodelName]);

  const loadingError = activeSelection.error ?? activeContent.error ?? viewModelState.error;
  const reload = useCallback(() => {
    if (activeSelection.error !== undefined) {
      activeSelection.retry();
    } else {
      activeContent.reload();
    }
  }, [activeSelection, activeContent]);

  const status = ((): PropertiesStatus => {
    if (activeSelection.isOverLimit) {
      return { kind: "over-limit" };
    }
    if (loadingError !== undefined) {
      return { kind: "error", error: loadingError, reload };
    }
    if (activeSelection.isEmpty) {
      return { kind: "no-selection" };
    }
    if (activeSelection.isLoading || !viewModel || !activeContent.content) {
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
    activeLevel: activeSelection.activeLevel,
    selectInstance,
    selectInstances,
    instanceLabels,
    classLabels,
    getIModelName,
    viewVersion,
  };
}

interface ActiveLevelSnapshot {
  imodelKey: string;
  activeLevel: number;
  selectables: Selectables;
  signature: string;
  isEmpty: boolean;
  isOverLimit: boolean;
}

function readActiveLevelSnapshot(selectionStorage: SelectionStorage, imodelKey: string): ActiveLevelSnapshot {
  const activeLevel = selectionStorage.getSelectionLevels({ imodelKey }).at(-1) ?? APP_SELECTION_LEVEL;
  const list = snapshotSelection(selectionStorage, imodelKey, activeLevel);
  const signature = `${imodelKey}@${activeLevel}:${list
    .map((s) => (Selectable.isInstanceKey(s) ? `${normalizeFullClassName(s.className)}:${s.id}` : s.identifier))
    .join(",")}`;
  return {
    imodelKey,
    activeLevel,
    selectables: Selectables.create(list),
    signature,
    isEmpty: list.length === 0,
    isOverLimit: list.length > INSTANCES_LIMIT,
  };
}

/**
 * Tracks the deepest non-empty selection level in `selectionStorage` for `imodelKey` and resolves its
 * `ContentTarget[]` (falling back cleanly to lower levels when a higher level is cleared).
 */
function useActiveLevelSelection(selectionStorage: SelectionStorage, imodelKey: string) {
  const [snapshot, setSnapshot] = useState<ActiveLevelSnapshot>(() =>
    readActiveLevelSnapshot(selectionStorage, imodelKey),
  );
  const [retryToken, setRetryToken] = useState(0);
  const [resolved, setResolved] = useState<{
    signature: string;
    targets?: ContentTarget[];
    isOverLimit: boolean;
    error?: unknown;
  }>({ signature: "", isOverLimit: false });

  useEffect(() => {
    const sync = () => setSnapshot(readActiveLevelSnapshot(selectionStorage, imodelKey));
    sync();
    return selectionStorage.selectionChangeEvent.addListener((args) => {
      if (args.imodelKey === imodelKey) {
        sync();
      }
    });
  }, [selectionStorage, imodelKey]);

  const currentSnapshot =
    snapshot.imodelKey === imodelKey ? snapshot : readActiveLevelSnapshot(selectionStorage, imodelKey);

  useEffect(() => {
    if (currentSnapshot.isEmpty || currentSnapshot.isOverLimit) {
      return undefined;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const idsByClass = new Map<EC.FullClassNameDotNotation, Set<string>>();
        let count = 0;
        let isOverLimit = false;
        for await (const key of Selectables.load(currentSnapshot.selectables)) {
          if (controller.signal.aborted) {
            return;
          }
          if (key.className === TRANSIENT_ELEMENT_CLASSNAME) {
            continue;
          }
          const primaryClass = normalizeFullClassName(key.className);
          let ids = idsByClass.get(primaryClass);
          if (!ids) {
            ids = new Set();
            idsByClass.set(primaryClass, ids);
          }
          if (!ids.has(key.id)) {
            count++;
            if (count > INSTANCES_LIMIT) {
              isOverLimit = true;
              break;
            }
            ids.add(key.id);
          }
        }
        if (controller.signal.aborted) {
          return;
        }
        const targets = isOverLimit
          ? undefined
          : [...idsByClass].map(([primaryClass, ids]) => ({ primaryClass, instanceIds: [...ids] }));
        setResolved({ signature: currentSnapshot.signature, targets, isOverLimit });
      } catch (error: unknown) {
        if (!controller.signal.aborted) {
          setResolved({ signature: currentSnapshot.signature, isOverLimit: false, error });
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, [currentSnapshot, retryToken]);

  const retry = useCallback(() => setRetryToken((t) => t + 1), []);
  const isResolved = resolved.signature === currentSnapshot.signature;

  return {
    activeLevel: currentSnapshot.activeLevel,
    signature: currentSnapshot.signature,
    isEmpty: currentSnapshot.isEmpty || (isResolved && resolved.targets !== undefined && resolved.targets.length === 0),
    isOverLimit: currentSnapshot.isOverLimit || (isResolved && resolved.isOverLimit),
    isLoading: !currentSnapshot.isEmpty && !currentSnapshot.isOverLimit && !isResolved,
    targets: currentSnapshot.isEmpty || currentSnapshot.isOverLimit || !isResolved ? undefined : resolved.targets,
    error: isResolved ? resolved.error : undefined,
    retry,
  };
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
