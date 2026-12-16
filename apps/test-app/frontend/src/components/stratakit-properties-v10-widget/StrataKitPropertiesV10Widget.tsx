/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "./styles/inspector.css";
import "./styles/v10-overrides.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import { getContent } from "@itwin/presentation-content-react";
import { createECSchemaProvider, createECSqlQueryExecutor, createIModelKey } from "@itwin/presentation-core-interop";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { useSelectedIModels } from "../content-properties-widget/ContentPropertiesWidget";
import {
  getErrorMessage,
  IModelContentCollector,
  useCollectedIModelData,
} from "../content-properties-widget/MultiIModelPropertiesShared";
import { adaptContentToV2Elements, createV2IModelInfo } from "./AdaptContentToV2";
import { PropertyInspectorV10 } from "./components/PropertyInspectorV10";

import type { IModelConnection } from "@itwin/core-frontend";
import type { NavigationTargetInfo } from "./AdaptContentToV2";
import type { ActiveScope, IModelSelectionGroup } from "./components/InspectorHeaderV10";
import type { ElementRecord } from "./model/types";

const INSTANCES_LIMIT = 100;
const SELECTION_SOURCE = "StrataKitPropertiesV10Widget";

/**
 * Variant 18 — Blank-Canvas v2 (Per-iModel + Class Groups):
 * Built from Variant 10 with three enhancements:
 * 1. Elements inside the selection dropdown are grouped by EC class (within each iModel).
 * 2. Never merges properties across multiple iModels — displays only one active iModel at a time,
 *    with instant switching via the elements dropdown to either a single element or any iModel's whole selection.
 * 3. Displays an inline iModel provenance badge directly next to the elements dropdown.
 */
export function StrataKitPropertiesV10Widget({ imodel: primaryIModel }: { imodel: IModelConnection }) {
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }

  const { selectedIModels, lastChangedKey } = useSelectedIModels(unifiedSelectionContext.storage, primaryIModel);
  const { items, onDataChange } = useCollectedIModelData(selectedIModels);

  const [requestedScope, setRequestedScope] = useState<ActiveScope | undefined>(undefined);
  const [adaptedByIModel, setAdaptedByIModel] = useState<{
    signature: string;
    byIModel: ReadonlyMap<string, ElementRecord[]>;
    errorByIModel: ReadonlyMap<string, unknown>;
  }>(() => ({ signature: "", byIModel: new Map(), errorByIModel: new Map() }));

  const [loadedRefs, setLoadedRefs] = useState<Map<string, ElementRecord>>(() => new Map());
  const refTargetsRef = useRef<Map<string, NavigationTargetInfo>>(new Map());

  const loadedContents = useMemo(() => items.map((item) => ({ info: item.info, content: item.content })), [items]);
  const contentSignature = useMemo(
    () =>
      loadedContents
        .map(
          ({ info, content }) =>
            `${info.key}@${info.activeLevel}:${content?.items.map((x) => x.primaryKey.id).join(",") ?? "none"}`,
        )
        .join("|"),
    [loadedContents],
  );

  // Adapt each selected iModel's content separately so elements stay grouped by iModel without cross-iModel merging.
  useEffect(() => {
    const readyEntries = loadedContents.filter(
      (
        entry,
      ): entry is {
        info: (typeof loadedContents)[number]["info"];
        content: NonNullable<(typeof loadedContents)[number]["content"]>;
      } => entry.content !== undefined,
    );
    if (readyEntries.length === 0) {
      return undefined;
    }

    const abortController = new AbortController();
    const { signal } = abortController;

    void (async () => {
      const nextByIModel = new Map<string, ElementRecord[]>();
      const nextErrors = new Map<string, unknown>();

      for (const { info, content } of readyEntries) {
        const imodelInfo = createV2IModelInfo(info.imodel, info.key, info.isPrimary);
        try {
          const elements = await adaptContentToV2Elements({
            content,
            imodelInfo,
            collectedRefTargets: refTargetsRef.current,
          });
          if (signal.aborted) {
            return;
          }
          nextByIModel.set(info.key, elements);
        } catch (error: unknown) {
          if (signal.aborted) {
            return;
          }
          nextErrors.set(info.key, error);
        }
      }

      if (!signal.aborted) {
        setAdaptedByIModel({ signature: contentSignature, byIModel: nextByIModel, errorByIModel: nextErrors });
      }
    })();

    return () => {
      abortController.abort();
    };
  }, [loadedContents, contentSignature]);

  // Build per-iModel selection groups for the dropdown & property view
  const imodelGroups = useMemo<IModelSelectionGroup[]>(() => {
    const isFresh = adaptedByIModel.signature === contentSignature;
    return selectedIModels.map((info) => {
      const item = items.find((x) => x.info.key === info.key);
      const iModel = createV2IModelInfo(info.imodel, info.key, info.isPrimary);
      const isOverLimit = Boolean(item?.isOverLimit) || info.selectedCount > INSTANCES_LIMIT;
      const elements = isFresh ? (adaptedByIModel.byIModel.get(info.key) ?? []) : [];
      const err = item?.error ?? (isFresh ? adaptedByIModel.errorByIModel.get(info.key) : undefined);
      const isLoading = !isOverLimit && err === undefined && (!isFresh || item?.content === undefined);

      return {
        iModel,
        elements,
        totalCount: info.selectedCount,
        isLoading,
        isOverLimit,
        error:
          err !== undefined && elements.length === 0
            ? { message: "Failed to load properties", detail: getErrorMessage(err) }
            : undefined,
      };
    });
  }, [selectedIModels, items, adaptedByIModel, contentSignature]);

  // Resolve active single-iModel scope: honors user choice if still valid, otherwise picks a single iModel
  const activeScope = useMemo<ActiveScope | undefined>(() => {
    if (imodelGroups.length === 0) {
      return undefined;
    }
    if (requestedScope) {
      const matchingGroup = imodelGroups.find((g) => g.iModel.id === requestedScope.imodelId);
      if (matchingGroup) {
        if (requestedScope.kind === "imodel") {
          return requestedScope;
        }
        if (matchingGroup.isLoading || matchingGroup.elements.some((e) => e.id === requestedScope.elementId)) {
          return requestedScope;
        }
        return { kind: "imodel", imodelId: matchingGroup.iModel.id };
      }
    }
    if (lastChangedKey && imodelGroups.some((g) => g.iModel.id === lastChangedKey)) {
      return { kind: "imodel", imodelId: lastChangedKey };
    }
    return { kind: "imodel", imodelId: imodelGroups[0].iModel.id };
  }, [imodelGroups, requestedScope, lastChangedKey]);

  const elementsById = useMemo(() => {
    const map = new Map<string, ElementRecord>();
    for (const [id, refEl] of loadedRefs) {
      map.set(id, refEl);
    }
    for (const grp of imodelGroups) {
      for (const el of grp.elements) {
        map.set(el.id, el);
      }
    }
    return map;
  }, [loadedRefs, imodelGroups]);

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

      const imodelInfo = createV2IModelInfo(imodel, targetInfo.imodelKey, imodel === primary);
      const imodelAccess = { ...createECSqlQueryExecutor(imodel), ...createECSchemaProvider(imodel) };

      try {
        const refContent = await getContent({
          imodelAccess,
          targets: [
            { primaryClass: targetInfo.className as `${string}.${string}`, instanceIds: [targetInfo.instanceId] },
          ],
        });
        const adaptedTargets = await adaptContentToV2Elements({
          content: refContent,
          imodelInfo,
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

  const handleSelectIModelAll = useCallback((imodelId: string) => {
    setRequestedScope({ kind: "imodel", imodelId });
  }, []);

  const handleSelectElement = useCallback((imodelId: string, elementId: string) => {
    setRequestedScope({ kind: "element", imodelId, elementId });
  }, []);

  const handleRetry = useCallback(
    (imodelId: string) => {
      items.find((x) => x.info.key === imodelId)?.reload();
    },
    [items],
  );

  const handleInspectSample = useCallback(
    (imodelId: string) => {
      const target = selectedIModels.find((x) => x.key === imodelId);
      if (!target) {
        return;
      }
      const firstId = Array.from(target.imodel.selectionSet.elements).at(0);
      if (firstId) {
        target.imodel.selectionSet.replace(firstId);
      } else {
        unifiedSelectionContext.storage.clearSelection({ imodelKey: target.key, source: SELECTION_SOURCE, level: 0 });
      }
    },
    [selectedIModels, unifiedSelectionContext.storage],
  );

  return (
    <div style={{ width: "100%", height: "100%", overflow: "hidden" }}>
      {selectedIModels.map((info) => (
        <IModelContentCollector
          key={`${info.key}:${info.activeLevel}`}
          info={info}
          selectionStorage={unifiedSelectionContext.storage}
          onDataChange={onDataChange}
        />
      ))}
      <PropertyInspectorV10
        imodelGroups={imodelGroups}
        activeScope={activeScope}
        elementsById={elementsById}
        scenarioKey={contentSignature}
        onSelectIModelAll={handleSelectIModelAll}
        onSelectElement={handleSelectElement}
        onRetry={handleRetry}
        onInspectSample={handleInspectSample}
        onRequestElement={handleRequestElement}
      />
    </div>
  );
}
