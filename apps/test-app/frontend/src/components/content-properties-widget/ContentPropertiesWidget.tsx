/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "./ContentPropertiesWidget.css";

import { useEffect, useState } from "react";
import { IModelApp, IModelConnection } from "@itwin/core-frontend";
import { createIModelKey } from "@itwin/presentation-core-interop";
import { Selectables } from "@itwin/unified-selection";
import { useUnifiedSelectionContext } from "@itwin/unified-selection-react";
import { NativeSelect, Typography } from "@mui/material";
import { StrataKitPropertiesV7Widget } from "../stratakit-properties-v7-widget/StrataKitPropertiesV7Widget";
import { StrataKitPropertiesV10Widget } from "../stratakit-properties-v10-widget/StrataKitPropertiesV10Widget";
import { Message } from "./MultiIModelPropertiesShared";
import { OverviewDrilldownProperties } from "./MultiIModelPropertyViews";

import type { SelectionStorage } from "@itwin/unified-selection";
import type { SelectedIModelInfo } from "./MultiIModelPropertiesShared";

type MultiIModelLayoutMode = "overview-drilldown" | "stratakit-v7" | "stratakit-v10";

const LAYOUT_MODES: Array<{ id: MultiIModelLayoutMode; label: string }> = [
  { id: "overview-drilldown", label: "5. Overview → Drill-down (VPG)" },
  { id: "stratakit-v7", label: "15. StrataKit Native (Per-iModel)" },
  { id: "stratakit-v10", label: "18. Blank-Canvas v2 (Per-iModel + Class Groups)" },
];

/**
 * Properties widget backed by `useUnifiedSelectionContent` from `@itwin/presentation-content-react`.
 * Includes a live layout switcher to compare multiple multi-iModel UX approaches against the same selection.
 */
export function ContentPropertiesWidget({ imodel: primaryIModel }: { imodel: IModelConnection }) {
  const unifiedSelectionContext = useUnifiedSelectionContext();
  if (!unifiedSelectionContext) {
    throw new Error("Unified selection context is not available");
  }

  const [mode, setMode] = useState<MultiIModelLayoutMode>("stratakit-v10");
  const { selectedIModels, lastChangedKey } = useSelectedIModels(unifiedSelectionContext.storage, primaryIModel);

  return (
    <div className="ContentPropertiesWidget">
      <div className="ContentPropertiesWidget-header">
        <Typography variant="body-sm" className="ContentPropertiesWidget-title">
          Properties
        </Typography>
        <NativeSelect
          size="small"
          value={mode}
          onChange={(e) => setMode(e.target.value as MultiIModelLayoutMode)}
          className="ContentPropertiesWidget-modeSelect"
          inputProps={{ "aria-label": "Multi-iModel UI approach" }}
        >
          {LAYOUT_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </NativeSelect>
      </div>

      {mode === "stratakit-v7" ? (
        <div className="ContentContainer">
          <StrataKitPropertiesV7Widget imodel={primaryIModel} />
        </div>
      ) : mode === "stratakit-v10" ? (
        <div className="ContentContainer">
          <StrataKitPropertiesV10Widget imodel={primaryIModel} />
        </div>
      ) : selectedIModels.length === 0 ? (
        <div className="ContentContainer">
          <Message>
            <Typography variant="body-sm">
              {IModelApp.localization.getLocalizedString("Sample:property-grid.no-elements-selected")}
            </Typography>
          </Message>
        </div>
      ) : (
        <OverviewDrilldownProperties
          selectedIModels={selectedIModels}
          lastChangedKey={lastChangedKey}
          selectionStorage={unifiedSelectionContext.storage}
        />
      )}
    </div>
  );
}

/**
 * Tracks every open iModel in the selected viewport that currently has selected instances, along with
 * the key of the most recently modified iModel selection.
 */
export function useSelectedIModels(selectionStorage: SelectionStorage, primaryIModel: IModelConnection) {
  const [state, setState] = useState<{ selectedIModels: SelectedIModelInfo[]; lastChangedKey?: string }>(() => ({
    selectedIModels: collectSelectedIModels(selectionStorage, primaryIModel),
  }));

  useEffect(() => {
    const refresh = (changedKey?: string) => {
      const next = collectSelectedIModels(selectionStorage, primaryIModel);
      setState((prev) => ({
        selectedIModels: next,
        lastChangedKey:
          changedKey && next.some((x) => x.key === changedKey)
            ? changedKey
            : prev.lastChangedKey && next.some((x) => x.key === prev.lastChangedKey)
              ? prev.lastChangedKey
              : next[0]?.key,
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
      // When top-level (level 0) selection changes on one iModel, clear any stale sub-level drill-in on other iModels.
      if (args.level === 0) {
        const view = IModelApp.viewManager.selectedView?.view;
        const viewIModels = view ? Array.from(view.iModelRefs.iModels) : [primaryIModel];
        for (const imodel of viewIModels) {
          if (imodel.isClosed) {
            continue;
          }
          const key = createIModelKey(imodel);
          if (key !== args.imodelKey && selectionStorage.getSelectionLevels({ imodelKey: key }).some((l) => l > 0)) {
            selectionStorage.clearSelection({ imodelKey: key, level: 1, source: "ContentPropertiesWidget" });
          }
        }
      }
      refresh(args.imodelKey);
    });
    const removeViewportListener = IModelApp.viewManager.onSelectedViewportChanged.addListener(() => {
      bindViewport();
      refresh();
    });
    const removeCloseListener = IModelConnection.onClose.addListener(() => refresh());

    return () => {
      disposeViewportListeners?.();
      removeSelectionListener();
      removeViewportListener();
      removeCloseListener();
    };
  }, [selectionStorage, primaryIModel]);

  return state;
}

function collectSelectedIModels(
  selectionStorage: SelectionStorage,
  primaryIModel: IModelConnection,
): SelectedIModelInfo[] {
  const view = IModelApp.viewManager.selectedView?.view;
  const viewIModels = view ? Array.from(view.iModelRefs.iModels) : [primaryIModel];
  const primary = view ? view.iModelRefs.primary.iModel : primaryIModel;

  const result: SelectedIModelInfo[] = [];
  for (const imodel of viewIModels) {
    if (imodel.isClosed) {
      continue;
    }
    const key = createIModelKey(imodel);
    const activeLevel = selectionStorage.getSelectionLevels({ imodelKey: key }).at(-1) ?? 0;
    const selectedCount = Selectables.size(selectionStorage.getSelection({ imodelKey: key, level: activeLevel }));
    const baseSelectedCount =
      activeLevel === 0 ? selectedCount : Selectables.size(selectionStorage.getSelection({ imodelKey: key, level: 0 }));
    if (selectedCount > 0 || baseSelectedCount > 0) {
      result.push({
        imodel,
        key,
        name: imodel.name || key,
        isPrimary: imodel === primary,
        selectedCount,
        activeLevel,
        baseSelectedCount,
      });
    }
  }
  return result;
}
