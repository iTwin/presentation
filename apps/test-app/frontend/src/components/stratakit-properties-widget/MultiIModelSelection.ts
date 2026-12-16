/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useState } from "react";
import { IModelApp, IModelConnection } from "@itwin/core-frontend";
import { createECSchemaProvider, createECSqlQueryExecutor, createIModelKey } from "@itwin/presentation-core-interop";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  ECSql,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import { Selectable, Selectables } from "@itwin/unified-selection";
import { getInstanceClassLabel } from "../content-properties-widget/BisCoreIcons";
import { getInstanceKeyString } from "./InstanceLabels";

import type { EC, ECSchemaProvider, ECSqlQueryExecutor, InstanceKey } from "@itwin/presentation-shared";
import type { SelectionStorage } from "@itwin/unified-selection";

export const APP_SELECTION_LEVEL = 0;
export const DROPDOWN_SELECTION_LEVEL = 1;
export const NAVIGATION_SELECTION_LEVEL = 2;

const INSTANCES_LIMIT = 100;
const QUERY_BATCH_SIZE = 50;

const labelFormatter = createDefaultValueFormatter();

type IModelAccess = ECSqlQueryExecutor & ECSchemaProvider;

interface CachedGroupResult {
  elements: readonly IModelElementOption[];
  totalCount: number;
  isOverLimit: boolean;
}

const imodelAccessCache = new WeakMap<IModelConnection, IModelAccess>();
const resolvedGroupCache = new WeakMap<IModelConnection, Map<string, CachedGroupResult>>();
const inFlightGroupLoads = new WeakMap<IModelConnection, Map<string, Promise<CachedGroupResult>>>();

export interface SelectedIModelInfo {
  imodel: IModelConnection;
  key: string;
  name: string;
  isPrimary: boolean;
  selectables: Selectables;
  selectedKeys: InstanceKey[];
  hasLazySelectables: boolean;
  baseSelectedCount: number;
}

export type ActiveScope =
  | { kind: "imodel"; imodelKey: string }
  | { kind: "element"; imodelKey: string; key: InstanceKey };

export interface IModelElementOption {
  key: InstanceKey;
  label: string;
  className: string;
  classLabel: string;
}

export interface IModelSelectionGroup {
  info: SelectedIModelInfo;
  elements: readonly IModelElementOption[];
  totalCount: number;
  isLoading: boolean;
  isOverLimit: boolean;
}

/**
 * Tracks all open iModels in the active viewport (falling back to `primaryIModel`) that currently have
 * level-0 selected instances in `selectionStorage`, along with the most recently changed iModel key and
 * a revision counter that increments on every level-0 selection change.
 */
export function useSelectedIModels(selectionStorage: SelectionStorage, primaryIModel: IModelConnection) {
  const [state, setState] = useState<{
    selectedIModels: SelectedIModelInfo[];
    lastChangedKey: string | undefined;
    selectionRevision: number;
  }>(() => {
    const initial = collectSelectedIModels(selectionStorage, primaryIModel);
    return { selectedIModels: initial, lastChangedKey: initial[0]?.key, selectionRevision: 0 };
  });

  useEffect(() => {
    const refresh = (changedKey?: string, isLevel0Change = false, closingIModel?: IModelConnection) => {
      const next = collectSelectedIModels(selectionStorage, primaryIModel, closingIModel);
      setState((prev) => ({
        selectedIModels: next,
        lastChangedKey:
          changedKey && next.some((x) => x.key === changedKey)
            ? changedKey
            : prev.lastChangedKey && next.some((x) => x.key === prev.lastChangedKey)
              ? prev.lastChangedKey
              : next[0]?.key,
        selectionRevision: isLevel0Change ? prev.selectionRevision + 1 : prev.selectionRevision,
      }));
    };

    refresh();

    let disposeViewportListeners: (() => void) | undefined;
    const bindViewport = () => {
      disposeViewportListeners?.();
      const vp = IModelApp.viewManager.selectedView;
      if (!vp) {
        disposeViewportListeners = undefined;
        return;
      }
      const cleanups: Array<() => void> = [];
      const bindRefs = () => {
        const refs = vp.view.iModelRefs;
        if (refs.isSpatial) {
          cleanups.push(
            refs.onLinked.addListener(() => refresh()),
            refs.onUnlinked.addListener(() => refresh()),
          );
        }
      };
      bindRefs();
      cleanups.push(
        vp.onChangeView.addListener(() => {
          bindViewport();
          refresh();
        }),
      );
      disposeViewportListeners = () => cleanups.forEach((fn) => fn());
    };

    bindViewport();
    const removeSelectionListener = selectionStorage.selectionChangeEvent.addListener((args) => {
      if (args.level !== APP_SELECTION_LEVEL) {
        return;
      }
      refresh(args.imodelKey, true);
    });
    const removeViewportListener = IModelApp.viewManager.onSelectedViewportChanged.addListener(() => {
      bindViewport();
      refresh();
    });
    const removeCloseListener = IModelConnection.onClose.addListener((closedIModel) =>
      refresh(undefined, false, closedIModel),
    );

    return () => {
      disposeViewportListeners?.();
      removeSelectionListener();
      removeViewportListener();
      removeCloseListener();
    };
  }, [selectionStorage, primaryIModel]);

  return state;
}

/** Returns a shallow snapshot of the selectables stored at `level` for `imodelKey`. */
export function snapshotSelection(selectionStorage: SelectionStorage, imodelKey: string, level: number): Selectable[] {
  const result: Selectable[] = [];
  Selectables.forEach(selectionStorage.getSelection({ imodelKey, level }), (selectable) => result.push(selectable));
  return result;
}

/**
 * Lazily resolves display labels and ECClass display labels for each selected iModel's level-0 selection,
 * caching results per iModel and selection signature so reopening the elements selector is instant.
 */
export function useSelectedIModelGroups(
  selectedIModels: readonly SelectedIModelInfo[],
  enabled: boolean,
): IModelSelectionGroup[] {
  const [loadedMap, setLoadedMap] = useState<ReadonlyMap<string, CachedGroupResult>>(() => new Map());

  const signatures = useMemo(
    () => selectedIModels.map((info) => ({ info, signature: createSelectionSignature(info) })),
    [selectedIModels],
  );

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    let cancelled = false;
    const pendingLoads: Array<Promise<void>> = [];

    for (const { info, signature } of signatures) {
      if ((!info.hasLazySelectables && info.baseSelectedCount > INSTANCES_LIMIT) || info.imodel.isClosed) {
        continue;
      }
      if (getCachedGroup(info.imodel, signature)) {
        continue;
      }
      const load = loadElementsForIModel(info, signature).then((result) => {
        if (!cancelled) {
          setLoadedMap((prev) => {
            const next = new Map(prev);
            next.set(signature, result);
            return next;
          });
        }
      });
      pendingLoads.push(load);
    }

    if (pendingLoads.length === 0) {
      return undefined;
    }

    void Promise.all(pendingLoads);
    return () => {
      cancelled = true;
    };
  }, [enabled, signatures]);

  return useMemo(
    () =>
      signatures.map(({ info, signature }) => {
        if (!info.hasLazySelectables && info.baseSelectedCount > INSTANCES_LIMIT) {
          return { info, elements: [], totalCount: info.baseSelectedCount, isLoading: false, isOverLimit: true };
        }
        const cached = loadedMap.get(signature) ?? getCachedGroup(info.imodel, signature);
        if (cached) {
          return {
            info,
            elements: cached.elements,
            totalCount: cached.totalCount,
            isLoading: false,
            isOverLimit: cached.isOverLimit,
          };
        }
        return {
          info,
          elements: [],
          totalCount: info.baseSelectedCount,
          isLoading: enabled && (info.selectedKeys.length > 0 || info.hasLazySelectables) && !info.imodel.isClosed,
          isOverLimit: false,
        };
      }),
    [signatures, enabled, loadedMap],
  );
}

function collectSelectedIModels(
  selectionStorage: SelectionStorage,
  primaryIModel: IModelConnection,
  closingIModel?: IModelConnection,
): SelectedIModelInfo[] {
  const view = IModelApp.viewManager.selectedView?.view;
  const viewIModels = view ? Array.from(view.iModelRefs.iModels) : [primaryIModel];
  const primary = view ? view.iModelRefs.primary.iModel : primaryIModel;

  const result: SelectedIModelInfo[] = [];
  for (const imodel of viewIModels) {
    if (imodel.isClosed || imodel === closingIModel) {
      continue;
    }
    const key = createIModelKey(imodel);
    const selectables = selectionStorage.getSelection({ imodelKey: key, level: 0 });
    const selectablesSize = Selectables.size(selectables);
    if (selectablesSize === 0) {
      continue;
    }
    const selectedKeys: InstanceKey[] = [];
    Selectables.forEach(selectables, (selectable) => {
      if (Selectable.isInstanceKey(selectable)) {
        selectedKeys.push({ className: normalizeFullClassName(selectable.className), id: selectable.id });
      }
    });
    const hasLazySelectables = selectedKeys.length < selectablesSize;
    result.push({
      imodel,
      key,
      name: imodel.name || key,
      isPrimary: imodel === primary,
      selectables,
      selectedKeys,
      hasLazySelectables,
      baseSelectedCount: Math.max(selectedKeys.length, selectablesSize),
    });
  }
  return result;
}

function createSelectionSignature(info: SelectedIModelInfo): string {
  const ids: string[] = [];
  Selectables.forEach(info.selectables, (selectable) => {
    ids.push(
      Selectable.isInstanceKey(selectable)
        ? getInstanceKeyString({ className: normalizeFullClassName(selectable.className), id: selectable.id })
        : selectable.identifier,
    );
  });
  return `${info.key}\0${ids.join(",")}`;
}

function getIModelAccess(imodel: IModelConnection): IModelAccess {
  let access = imodelAccessCache.get(imodel);
  if (!access) {
    access = { ...createECSqlQueryExecutor(imodel), ...createECSchemaProvider(imodel) };
    imodelAccessCache.set(imodel, access);
  }
  return access;
}

function getCachedGroup(imodel: IModelConnection, signature: string): CachedGroupResult | undefined {
  return resolvedGroupCache.get(imodel)?.get(signature);
}

function setCachedGroup(imodel: IModelConnection, signature: string, result: CachedGroupResult) {
  let cache = resolvedGroupCache.get(imodel);
  if (!cache) {
    cache = new Map();
    resolvedGroupCache.set(imodel, cache);
  }
  cache.set(signature, result);
}

async function loadElementsForIModel(info: SelectedIModelInfo, signature: string): Promise<CachedGroupResult> {
  const cached = getCachedGroup(info.imodel, signature);
  if (cached) {
    return cached;
  }

  let inFlightMap = inFlightGroupLoads.get(info.imodel);
  if (!inFlightMap) {
    inFlightMap = new Map();
    inFlightGroupLoads.set(info.imodel, inFlightMap);
  }

  const existing = inFlightMap.get(signature);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<CachedGroupResult> => {
    let keys: InstanceKey[];
    let isOverLimit = false;
    let totalCount: number;

    if (info.hasLazySelectables) {
      const seen = new Set<string>();
      keys = [];
      let count = 0;
      for await (const item of Selectables.load(info.selectables)) {
        const normalized: InstanceKey = { className: normalizeFullClassName(item.className), id: item.id };
        const idKey = getInstanceKeyString(normalized);
        if (seen.has(idKey)) {
          continue;
        }
        seen.add(idKey);
        count++;
        if (keys.length < INSTANCES_LIMIT) {
          keys.push(normalized);
        } else {
          isOverLimit = true;
          break;
        }
      }
      totalCount = count;
    } else {
      totalCount = info.selectedKeys.length;
      isOverLimit = totalCount > INSTANCES_LIMIT;
      keys = isOverLimit ? [] : info.selectedKeys;
    }

    const elements = isOverLimit ? [] : await resolveElementOptions(info.imodel, keys);
    const result: CachedGroupResult = { elements, totalCount, isOverLimit };
    if (!info.imodel.isClosed) {
      setCachedGroup(info.imodel, signature, result);
    }
    return result;
  })().finally(() => {
    inFlightMap.delete(signature);
  });

  inFlightMap.set(signature, promise);
  return promise;
}

async function resolveElementOptions(
  imodel: IModelConnection,
  keys: readonly InstanceKey[],
): Promise<readonly IModelElementOption[]> {
  if (keys.length === 0 || imodel.isClosed) {
    return [];
  }

  const imodelAccess = getIModelAccess(imodel);
  const idsByClass = new Map<EC.FullClassNameDotNotation, string[]>();
  for (const key of keys) {
    const bucket = idsByClass.get(key.className);
    if (bucket) {
      bucket.push(key.id);
    } else {
      idsByClass.set(key.className, [key.id]);
    }
  }

  const labelsFactory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const classLabels = new Map<EC.FullClassNameDotNotation, string>();
  const instanceLabels = new Map<string, string>();

  await Promise.all(
    [...idsByClass.entries()].map(async ([className, ids]) => {
      const classLabel = await getInstanceClassLabel(imodelAccess, className).catch(
        () => parseFullClassName(className).className,
      );
      classLabels.set(className, classLabel);

      if (imodel.isClosed) {
        return;
      }

      try {
        const labelSelector = await labelsFactory.createSelectClause({ classAlias: "this", className });
        const classSelector = ECSql.createClassSelector(className);
        for (let offset = 0; offset < ids.length; offset += QUERY_BATCH_SIZE) {
          const batch = ids.slice(offset, offset + QUERY_BATCH_SIZE);
          const placeholders = batch.map(() => "?").join(", ");
          const reader = imodelAccess.createQueryReader(
            {
              ecsql: `SELECT [this].[ECInstanceId], ${labelSelector} FROM ${classSelector} [this] WHERE [this].[ECInstanceId] IN (${placeholders})`,
              bindings: batch.map((id) => ({ type: "id", value: id })),
            },
            { rowFormat: "Indexes" },
          );
          for await (const row of reader) {
            const id = row[0] as string;
            const formatted = await formatConcatenatedValue({
              value: parseInstanceLabel(row[1] as string | undefined),
              valueFormatter: labelFormatter,
            });
            instanceLabels.set(getInstanceKeyString({ className, id }), formatted);
          }
        }
      } catch {
        // Fall back to class label / ECInstanceId if the query fails (e.g. iModel closed mid-query).
      }
    }),
  );

  return keys.map((key) => {
    const classLabel = classLabels.get(key.className) ?? parseFullClassName(key.className).className;
    const label = instanceLabels.get(getInstanceKeyString(key)) || classLabel || key.id;
    return { key, label, className: key.className, classLabel };
  });
}
