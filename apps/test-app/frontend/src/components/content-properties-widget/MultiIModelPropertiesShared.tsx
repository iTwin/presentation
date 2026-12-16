/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useMemo, useState } from "react";
import { useResizeDetector } from "react-resize-detector";
import { PropertyValueFormat } from "@itwin/appui-abstract";
import { Orientation, PropertyDataChangeEvent, VirtualizedPropertyGridWithDataProvider } from "@itwin/components-react";
import { BeEvent } from "@itwin/core-bentley";
import { IModelApp } from "@itwin/core-frontend";
import { useUnifiedSelectionContent } from "@itwin/presentation-content-react";
import {
  createECSchemaProvider,
  createECSqlQueryExecutor,
  createIModelKey,
  registerTxnListeners,
} from "@itwin/presentation-core-interop";
import { Badge, Button, CircularProgress, Stack, Tooltip, Typography } from "@mui/material";
import { Icon } from "@stratakit/mui";
import { createPropertyData } from "./TransformToPropertyRecord";

import iModelSvg from "@stratakit/icons/imodel.svg";
import linkSvg from "@stratakit/icons/link.svg";

import type { PropertyRecord } from "@itwin/appui-abstract";
import type { IPropertyDataProvider, PropertyData } from "@itwin/components-react";
import type { IModelConnection } from "@itwin/core-frontend";
import type { Content } from "@itwin/presentation-content-react";
import type { SelectionStorage } from "@itwin/unified-selection";

export interface SelectedIModelInfo {
  imodel: IModelConnection;
  key: string;
  name: string;
  isPrimary: boolean;
  selectedCount: number;
  activeLevel: number;
  baseSelectedCount: number;
}

export interface LoadedIModelData {
  info: SelectedIModelInfo;
  content?: Content;
  propertyData?: PropertyData;
  isLoading: boolean;
  isOverLimit: boolean;
  error?: unknown;
  reload: () => void;
}

/**
 * Returns the icon URL for an iModel based on whether it's the primary iModel or a linked one.
 */
export function getIModelIcon(isPrimary: boolean): string {
  return isPrimary ? iModelSvg : linkSvg;
}

/**
 * Compact StrataKit provenance strip identifying which iModel the displayed properties come from.
 */
export function IModelSourceHeader({
  info,
  compact,
  endSlot,
}: {
  info: SelectedIModelInfo;
  compact?: boolean;
  endSlot?: React.ReactNode;
}) {
  return (
    <div className={compact ? "IModelSourceHeader IModelSourceHeader--compact" : "IModelSourceHeader"}>
      <Icon href={getIModelIcon(info.isPrimary)} className="IModelSourceHeader-icon" />
      <Tooltip title={info.name}>
        <Typography variant="body-sm" className="IModelSourceHeader-name">
          {info.name}
        </Typography>
      </Tooltip>
      <Badge
        badgeContent={info.isPrimary ? "Primary" : "Linked"}
        color={info.isPrimary ? "secondary" : "info"}
        type={info.isPrimary ? "outlined" : "muted"}
        variant="inline"
        size="small"
      />
      <Badge
        badgeContent={`${info.selectedCount} selected`}
        color="secondary"
        type="outlined"
        variant="inline"
        size="small"
      />
      {endSlot}
    </div>
  );
}

/**
 * Loads `PropertyData` for one iModel using `useUnifiedSelectionContent` and `createPropertyData`.
 */
export function useIModelPropertyData(info: SelectedIModelInfo, selectionStorage: SelectionStorage): LoadedIModelData {
  const { imodel } = info;
  const imodelAccess = useMemo(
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

  const { content, error, reload, isOverLimit, isLoading } = useUnifiedSelectionContent({
    imodelAccess,
    imodelChanged,
    selectionStorage,
  });
  const propertyDataState = usePropertyData(content);
  const loadingError = error ?? propertyDataState.error;

  return useMemo(
    () => ({
      info,
      content,
      propertyData: propertyDataState.data,
      isLoading: isLoading || (content !== undefined && !propertyDataState.data && loadingError === undefined),
      isOverLimit,
      error: loadingError,
      reload,
    }),
    [info, content, propertyDataState.data, isLoading, loadingError, isOverLimit, reload],
  );
}

/**
 * Headless observer component that runs `useIModelPropertyData` for one iModel and reports updates upward,
 * allowing combined views to gather `PropertyData` for an arbitrary number of selected iModels.
 */
export function IModelContentCollector({
  info,
  selectionStorage,
  onDataChange,
}: {
  info: SelectedIModelInfo;
  selectionStorage: SelectionStorage;
  onDataChange: (key: string, data: LoadedIModelData | undefined) => void;
}) {
  const data = useIModelPropertyData(info, selectionStorage);
  useEffect(() => {
    onDataChange(info.key, data);
  }, [info.key, data, onDataChange]);
  useEffect(() => () => onDataChange(info.key, undefined), [info.key, onDataChange]);
  return null;
}

/**
 * Helper hook pairing with `IModelContentCollector` to keep a map of loaded `PropertyData` across multiple iModels.
 */
export function useCollectedIModelData(selectedIModels: SelectedIModelInfo[]) {
  const [dataMap, setDataMap] = useState<Map<string, LoadedIModelData>>(() => new Map());
  const onDataChange = useCallback((key: string, data: LoadedIModelData | undefined) => {
    setDataMap((prev) => {
      if (data === undefined) {
        if (!prev.has(key)) {
          return prev;
        }
        const withoutKey = new Map(prev);
        withoutKey.delete(key);
        return withoutKey;
      }
      if (prev.get(key) === data) {
        return prev;
      }
      const withData = new Map(prev);
      withData.set(key, data);
      return withData;
    });
  }, []);

  const items = useMemo(
    () =>
      selectedIModels.map(
        (info): LoadedIModelData =>
          dataMap.get(info.key) ?? { info, isLoading: true, isOverLimit: false, reload: () => {} },
      ),
    [selectedIModels, dataMap],
  );

  return { items, onDataChange };
}

/**
 * Renders `VirtualizedPropertyGridWithDataProvider` for a single iModel's selection.
 */
export function SingleIModelVirtualizedGrid({
  info,
  selectionStorage,
}: {
  info: SelectedIModelInfo;
  selectionStorage: SelectionStorage;
}) {
  const loaded = useIModelPropertyData(info, selectionStorage);
  return <VirtualizedPropertyGridSurface loaded={loaded} />;
}

/**
 * Renders `VirtualizedPropertyGridWithDataProvider` from already-loaded `PropertyData` (handles loading/error/over-limit).
 */
export function VirtualizedPropertyGridSurface({
  loaded,
}: {
  loaded: Pick<LoadedIModelData, "propertyData" | "isLoading" | "isOverLimit" | "error" | "reload">;
}) {
  const [dataProvider] = useState(() => new ContentPropertyDataProvider());
  useEffect(() => {
    if (loaded.propertyData) {
      dataProvider.setData(loaded.propertyData);
    }
  }, [dataProvider, loaded.propertyData]);

  const { width, height, ref } = useResizeDetector();

  return (
    <div ref={ref} className="ContentContainer">
      {(() => {
        if (loaded.isOverLimit) {
          return (
            <Message>
              {IModelApp.localization.getLocalizedString("Sample:property-grid.too-many-elements-selected")}
            </Message>
          );
        }
        if (loaded.error !== undefined) {
          return (
            <Message>
              <Typography variant="body-sm" color="error">
                {getErrorMessage(loaded.error)}
              </Typography>
              <Button onClick={loaded.reload}>Reload</Button>
            </Message>
          );
        }
        if (!loaded.propertyData || !width || !height) {
          return (
            <Message>
              <CircularProgress size={24} />
            </Message>
          );
        }
        return (
          <VirtualizedPropertyGridWithDataProvider
            width={width}
            height={height}
            dataProvider={dataProvider}
            orientation={Orientation.Horizontal}
            horizontalOrientationMinWidth={500}
            editorSystem="new"
          />
        );
      })()}
    </div>
  );
}

export function Message({ children }: { children: React.ReactNode }) {
  return <Stack className="ContentPropertiesWidget-message">{children}</Stack>;
}

/** Formats a `PropertyRecord` into a concise human-readable string for StrataKit-native views. */
export function formatPropertyRecordValue(record: PropertyRecord): string {
  if (record.isMerged) {
    return "Varies";
  }
  const { value } = record;
  switch (value.valueFormat) {
    case PropertyValueFormat.Primitive: {
      if (value.displayValue !== undefined && value.displayValue !== "") {
        return value.displayValue;
      }
      if (value.value === undefined) {
        return "";
      }
      if (record.property.enum && Array.isArray(record.property.enum.choices)) {
        const choice = record.property.enum.choices.find((c) => c.value === value.value);
        if (choice) {
          return choice.label;
        }
      }
      if (typeof value.value === "boolean") {
        return value.value ? "True" : "False";
      }
      if (value.value instanceof Date) {
        return value.value.toLocaleString();
      }
      if (Array.isArray(value.value)) {
        return value.value.map((n) => (typeof n === "number" ? Number(n.toFixed(3)) : String(n))).join(", ");
      }
      if (typeof value.value === "number") {
        return Number.isInteger(value.value) ? String(value.value) : Number(value.value.toFixed(4)).toString();
      }
      if (typeof value.value === "object") {
        return JSON.stringify(value.value);
      }
      return String(value.value);
    }
    case PropertyValueFormat.Struct: {
      const entries = Object.values(value.members)
        .map((m) => {
          const formatted = formatPropertyRecordValue(m);
          return formatted ? `${m.property.displayLabel}: ${formatted}` : "";
        })
        .filter(Boolean);
      return entries.length ? entries.join(" · ") : "";
    }
    case PropertyValueFormat.Array: {
      if (value.items.length === 0) {
        return "";
      }
      if (value.items.length === 1) {
        return formatPropertyRecordValue(value.items[0]);
      }
      return `${value.items.length} items`;
    }
  }
}

export function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Maps loaded content to `PropertyData`, keeping the previous data while mapping new content of the same targets. */
function usePropertyData(content: Content | undefined) {
  const [state, setState] = useState<{ data?: PropertyData; error?: unknown }>({});
  useEffect(() => {
    if (!content) {
      // oxlint-disable-next-line react/set-state-in-effect
      setState({});
      return undefined;
    }
    let cancelled = false;
    createPropertyData(content).then(
      (data) => !cancelled && setState({ data }),
      (error: unknown) => !cancelled && setState({ error }),
    );
    return () => {
      cancelled = true;
    };
  }, [content]);
  return content ? state : {};
}

export class ContentPropertyDataProvider implements IPropertyDataProvider {
  public onDataChanged = new PropertyDataChangeEvent();
  #data?: PropertyData;

  public setData(data: PropertyData) {
    this.#data = data;
    this.onDataChanged.raiseEvent();
  }

  public async getData(): Promise<PropertyData> {
    if (!this.#data) {
      throw new Error("Property data is not set");
    }
    return this.#data;
  }
}
