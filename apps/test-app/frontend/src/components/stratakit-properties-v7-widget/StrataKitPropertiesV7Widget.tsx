/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { Range3d } from "@itwin/core-geometry";
import { getContent } from "@itwin/presentation-content-react";
import { createECSchemaProvider, createECSqlQueryExecutor, createIModelKey } from "@itwin/presentation-core-interop";
import { Selectables } from "@itwin/unified-selection";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { useSelectedIModels } from "../content-properties-widget/ContentPropertiesWidget";
import {
  getErrorMessage,
  IModelContentCollector,
  useCollectedIModelData,
} from "../content-properties-widget/MultiIModelPropertiesShared";
import { adaptContentToV3Elements, createV3IModelSource } from "./AdaptContentToV3";
import { PerIModelPropertiesPanel } from "./components/PerIModelPropertiesPanel";

import type { IModelConnection } from "@itwin/core-frontend";
import type { Selectable } from "@itwin/unified-selection";
import type { NavigationTargetInfo } from "./AdaptContentToV3";
import type { SwitcherIModelOption } from "./components/IModelContextSwitcher";
import type { SubsetBannerContext } from "./components/PerIModelPropertiesPanel";
import type { ElementRecord, IModelSource } from "./model/types";

const INSTANCES_LIMIT = 100;
const SELECTION_SOURCE = "StrataKitPropertiesV7Widget";

interface SubsetFilterState {
  imodelKey: string;
  filterLabel: string;
  baseCount: number;
}

/**
 * Variant 15 — StrataKit Native (Per-iModel):
 * Keeps properties from different iModels strictly separate (never merged into a single view).
 * Loads content on-demand for only the active iModel, preserves focus across selection edits
 * (STRIDE D), and supports SelectionStorage level-1 drill-in/subset filtering per iModel.
 */
export function StrataKitPropertiesV7Widget({ imodel: primaryIModel }: { imodel: IModelConnection }) {
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }

  const { selectedIModels, lastChangedKey } = useSelectedIModels(unifiedSelectionContext.storage, primaryIModel);
  const [preferredIModelKey, setPreferredIModelKey] = useState<string | undefined>(undefined);
  const [subsetFilter, setSubsetFilter] = useState<SubsetFilterState | undefined>(undefined);

  // Preserve the user's chosen iModel if it still has selected elements (STRIDE D — Direct Focus);
  // otherwise fall back to lastChangedKey or the first available iModel (Primary first).
  const activeIModelInfo = useMemo(() => {
    if (selectedIModels.length === 0) {
      return undefined;
    }
    if (preferredIModelKey) {
      const match = selectedIModels.find((x) => x.key === preferredIModelKey);
      if (match) {
        return match;
      }
    }
    if (lastChangedKey) {
      const changed = selectedIModels.find((x) => x.key === lastChangedKey);
      if (changed) {
        return changed;
      }
    }
    return selectedIModels[0];
  }, [selectedIModels, preferredIModelKey, lastChangedKey]);

  const activeIModelSource = useMemo<IModelSource | undefined>(
    () =>
      activeIModelInfo
        ? createV3IModelSource(activeIModelInfo.imodel, activeIModelInfo.key, activeIModelInfo.isPrimary)
        : undefined,
    [activeIModelInfo],
  );

  // Clear local subset banner if the active iModel returns to level 0 externally
  if (
    subsetFilter !== undefined &&
    (!activeIModelInfo || activeIModelInfo.key !== subsetFilter.imodelKey || activeIModelInfo.activeLevel === 0)
  ) {
    setSubsetFilter(undefined);
  }

  // Only collect & query content for the single active iModel!
  const activeList = useMemo(() => (activeIModelInfo ? [activeIModelInfo] : []), [activeIModelInfo]);
  const { items, onDataChange } = useCollectedIModelData(activeList);

  const [adapted, setAdapted] = useState<{ signature: string; elements: ElementRecord[]; error?: unknown }>({
    signature: "",
    elements: [],
  });
  const [loadedRefs, setLoadedRefs] = useState<Map<string, ElementRecord>>(() => new Map());
  const refTargetsRef = useRef<Map<string, NavigationTargetInfo>>(new Map());

  const activeItem = items.at(0);
  const contentSignature = useMemo(() => {
    if (!activeItem) {
      return "";
    }
    return `${activeItem.info.key}@${activeItem.info.activeLevel}:${activeItem.content?.items.map((x) => x.primaryKey.id).join(",") ?? "none"}`;
  }, [activeItem]);

  useEffect(() => {
    if (!activeItem?.content || !activeIModelSource) {
      return undefined;
    }

    const { content } = activeItem;
    const abortController = new AbortController();
    const { signal } = abortController;

    void (async () => {
      try {
        const elements = await adaptContentToV3Elements({
          content,
          imodelSource: activeIModelSource,
          collectedRefTargets: refTargetsRef.current,
        });
        if (!signal.aborted) {
          setAdapted({ signature: contentSignature, elements });
        }
      } catch (error: unknown) {
        if (!signal.aborted) {
          setAdapted({ signature: contentSignature, elements: [], error });
        }
      }
    })();

    return () => {
      abortController.abort();
    };
  }, [activeItem, activeIModelSource, contentSignature]);

  const { selectedElements, elementsById, isLoading, errorState, overLimitState } = useMemo(() => {
    const emptyMap = new Map<string, ElementRecord>();
    if (!activeIModelInfo) {
      return {
        selectedElements: [] as ElementRecord[],
        elementsById: emptyMap,
        isLoading: false,
        errorState: undefined,
        overLimitState: undefined,
      };
    }

    if (activeItem?.isOverLimit || activeIModelInfo.selectedCount > INSTANCES_LIMIT) {
      return {
        selectedElements: [] as ElementRecord[],
        elementsById: emptyMap,
        isLoading: false,
        errorState: undefined,
        overLimitState: { count: activeIModelInfo.selectedCount, limit: INSTANCES_LIMIT },
      };
    }

    const firstError = activeItem?.error ?? adapted.error;
    if (firstError !== undefined && adapted.elements.length === 0) {
      return {
        selectedElements: [] as ElementRecord[],
        elementsById: emptyMap,
        isLoading: false,
        errorState: { message: "Failed to load properties", detail: getErrorMessage(firstError) },
        overLimitState: undefined,
      };
    }

    const hasFreshElements = adapted.signature === contentSignature && adapted.elements.length > 0;
    if (!hasFreshElements) {
      return {
        selectedElements: [] as ElementRecord[],
        elementsById: emptyMap,
        isLoading: true,
        errorState: undefined,
        overLimitState: undefined,
      };
    }

    const map = new Map<string, ElementRecord>();
    for (const [id, refEl] of loadedRefs) {
      map.set(id, refEl);
    }
    for (const el of adapted.elements) {
      map.set(el.id, el);
    }

    return {
      selectedElements: adapted.elements,
      elementsById: map,
      isLoading: false,
      errorState: undefined,
      overLimitState: undefined,
    };
  }, [activeIModelInfo, activeItem, adapted, loadedRefs, contentSignature]);

  const resolveElement = useCallback((elementId: string) => elementsById.get(elementId), [elementsById]);

  const handleRequestElement = useCallback(
    async (targetId: string): Promise<ElementRecord | undefined> => {
      const targetInfo = refTargetsRef.current.get(targetId);
      if (!targetInfo) {
        return undefined;
      }
      const view = IModelApp.viewManager.selectedView?.view;
      const allIModels = view ? Array.from(view.iModelRefs.iModels) : [primaryIModel];
      const primary = view ? view.iModelRefs.primary.iModel : primaryIModel;
      const imodel = allIModels.find((m) => !m.isClosed && createIModelKey(m) === targetInfo.imodelKey);
      if (!imodel) {
        return undefined;
      }

      const imodelSource = createV3IModelSource(imodel, targetInfo.imodelKey, imodel === primary);
      const imodelAccess = { ...createECSqlQueryExecutor(imodel), ...createECSchemaProvider(imodel) };

      try {
        const refContent = await getContent({
          imodelAccess,
          targets: [
            { primaryClass: targetInfo.className as `${string}.${string}`, instanceIds: [targetInfo.instanceId] },
          ],
        });
        const adaptedTargets = await adaptContentToV3Elements({
          content: refContent,
          imodelSource,
          collectedRefTargets: refTargetsRef.current,
        });
        const record = adaptedTargets.at(0);
        if (!record) {
          return undefined;
        }
        setLoadedRefs((prev) => {
          const next = new Map(prev);
          next.set(record.id, record);
          return next;
        });
        return record;
      } catch {
        return undefined;
      }
    },
    [primaryIModel],
  );

  // Restores SelectionStorage back to level 0 on a specific iModel so legacy widgets stay in sync.
  const restoreLevel0ForIModel = useCallback(
    (imodelKey: string) => {
      setSubsetFilter(undefined);
      const storage = unifiedSelectionContext.storage;
      const level0Selectables: Selectable[] = [];
      Selectables.forEach(storage.getSelection({ imodelKey, level: 0 }), (s) => level0Selectables.push(s));
      storage.clearSelection({ imodelKey, level: 0, source: SELECTION_SOURCE });
      if (level0Selectables.length > 0) {
        storage.replaceSelection({ imodelKey, level: 0, source: SELECTION_SOURCE, selectables: level0Selectables });
      }
    },
    [unifiedSelectionContext.storage],
  );

  const handleSelectIModel = useCallback(
    (nextKey: string) => {
      if (activeIModelInfo && activeIModelInfo.key !== nextKey && activeIModelInfo.activeLevel > 0) {
        restoreLevel0ForIModel(activeIModelInfo.key);
      }
      setPreferredIModelKey(nextKey);
    },
    [activeIModelInfo, restoreLevel0ForIModel],
  );

  const handleSelectSubset = useCallback(
    (elementIds: string[], filterLabel: string) => {
      if (!activeIModelInfo) {
        return;
      }
      const selectables: Selectable[] = [];
      for (const id of elementIds) {
        const target = refTargetsRef.current.get(id);
        if (target && target.imodelKey === activeIModelInfo.key) {
          selectables.push({ className: target.className, id: target.instanceId });
        }
      }
      if (selectables.length === 0) {
        return;
      }

      setSubsetFilter((prev) => ({
        imodelKey: activeIModelInfo.key,
        filterLabel,
        baseCount: prev?.imodelKey === activeIModelInfo.key ? prev.baseCount : adapted.elements.length,
      }));

      unifiedSelectionContext.storage.replaceSelection({
        imodelKey: activeIModelInfo.key,
        level: 1,
        source: SELECTION_SOURCE,
        selectables,
      });
    },
    [activeIModelInfo, adapted.elements.length, unifiedSelectionContext.storage],
  );

  const handleLocateElement = useCallback((elementId: string) => {
    const targetInfo = refTargetsRef.current.get(elementId);
    const viewport = IModelApp.viewManager.selectedView;
    if (!targetInfo || !viewport) {
      return;
    }

    const primary = viewport.view.iModelRefs.primary.iModel;
    if (createIModelKey(primary) === targetInfo.imodelKey) {
      void viewport.zoomToElements([targetInfo.instanceId], { animateFrustumChange: true });
      return;
    }

    void (async () => {
      for (const ref of viewport.view.iModelRefs) {
        if (ref.iModel === primary || ref.iModel.isClosed) {
          continue;
        }
        if (createIModelKey(ref.iModel) !== targetInfo.imodelKey) {
          continue;
        }
        try {
          const reader = ref.iModel.createQueryReader(
            `SELECT Origin.X, Origin.Y, Origin.Z, BBoxLow.X, BBoxLow.Y, BBoxLow.Z, BBoxHigh.X, BBoxHigh.Y, BBoxHigh.Z, Model.Id FROM bis.GeometricElement3d WHERE ECInstanceId = ${targetInfo.instanceId}`,
          );
          if (await reader.step()) {
            const r = reader.current;
            const ox = Number(r[0] ?? 0);
            const oy = Number(r[1] ?? 0);
            const oz = Number(r[2] ?? 0);
            const range = Range3d.createXYZXYZ(
              ox + Number(r[3] ?? -1),
              oy + Number(r[4] ?? -1),
              oz + Number(r[5] ?? -1),
              ox + Number(r[6] ?? 1),
              oy + Number(r[7] ?? 1),
              oz + Number(r[8] ?? 1),
            );
            const modelId = typeof r[9] === "string" ? r[9] : "";
            if (ref.modelDisplayTransformProvider && modelId) {
              const dt = ref.modelDisplayTransformProvider.getModelDisplayTransform(modelId);
              dt?.transform.multiplyRange(range, range);
            }
            viewport.zoomToVolume(range, { animateFrustumChange: true });
          }
        } catch {
          // Non-geometric elements cannot be zoomed in 3D.
        }
        break;
      }
    })();
  }, []);

  const imodelOptions = useMemo<SwitcherIModelOption[]>(
    () =>
      selectedIModels.map((info) => ({
        key: info.key,
        name: info.name,
        isPrimary: info.isPrimary,
        baseSelectedCount: info.baseSelectedCount,
      })),
    [selectedIModels],
  );

  const subsetBanner: SubsetBannerContext | undefined = useMemo(() => {
    if (!subsetFilter || !activeIModelInfo || activeIModelInfo.activeLevel === 0) {
      return undefined;
    }
    return {
      label: `All ${subsetFilter.baseCount} selected`,
      reason: subsetFilter.filterLabel,
      onClear: () => restoreLevel0ForIModel(activeIModelInfo.key),
    };
  }, [subsetFilter, activeIModelInfo, restoreLevel0ForIModel]);

  const handleInspectSample = useMemo(() => {
    if (!activeIModelInfo) {
      return undefined;
    }
    return () => {
      const firstId = Array.from(activeIModelInfo.imodel.selectionSet.elements).at(0);
      if (firstId) {
        activeIModelInfo.imodel.selectionSet.replace(firstId);
      } else {
        unifiedSelectionContext.storage.clearSelection({
          imodelKey: activeIModelInfo.key,
          source: SELECTION_SOURCE,
          level: 0,
        });
      }
    };
  }, [activeIModelInfo, unifiedSelectionContext.storage]);

  return (
    <div style={{ width: "100%", height: "100%", overflow: "hidden" }}>
      {activeList.map((info) => (
        <IModelContentCollector
          key={`${info.key}:${info.activeLevel}`}
          info={info}
          selectionStorage={unifiedSelectionContext.storage}
          onDataChange={onDataChange}
        />
      ))}
      <PerIModelPropertiesPanel
        imodelOptions={imodelOptions}
        activeIModel={activeIModelSource}
        onSelectIModel={handleSelectIModel}
        selectedElements={selectedElements}
        subsetBanner={subsetBanner}
        resolveElement={resolveElement}
        onRequestElement={handleRequestElement}
        onSelectSubset={handleSelectSubset}
        onLocateElement={handleLocateElement}
        loading={isLoading}
        error={errorState ? { ...errorState, onRetry: () => activeItem?.reload() } : undefined}
        overLimit={overLimitState ? { ...overLimitState, onInspectSample: handleInspectSample } : undefined}
      />
    </div>
  );
}
