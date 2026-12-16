/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useState } from "react";
import { Badge, Button, Divider, IconButton, Typography } from "@mui/material";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgChevronRight } from "@stratakit/icons/chevron-right";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { Icon } from "@stratakit/mui";
import {
  formatPropertyRecordValue,
  getIModelIcon,
  IModelContentCollector,
  IModelSourceHeader,
  SingleIModelVirtualizedGrid,
  useCollectedIModelData,
} from "./MultiIModelPropertiesShared";

import type { SelectionStorage } from "@itwin/unified-selection";
import type { LoadedIModelData, SelectedIModelInfo } from "./MultiIModelPropertiesShared";

export interface MultiIModelViewProps {
  selectedIModels: SelectedIModelInfo[];
  lastChangedKey?: string;
  selectionStorage: SelectionStorage;
}

/** Clears selection for a single iModel in unified selection storage. */
function clearIModelSelection(selectionStorage: SelectionStorage, imodelKey: string) {
  selectionStorage.clearSelection({ imodelKey, source: "ContentPropertiesWidget", level: 0 });
}

/* ============================================================================
 * 5. Overview → Drill-down (Selection Cards → VirtualizedPropertyGrid)
 * ========================================================================== */

export function OverviewDrilldownProperties({ selectedIModels, selectionStorage }: MultiIModelViewProps) {
  const { items, onDataChange } = useCollectedIModelData(selectedIModels);
  const [drilledKey, setDrilledKey] = useState<string | undefined>();

  // Auto-open single iModel directly without requiring an extra click.
  if (selectedIModels.length === 1) {
    const only = selectedIModels[0];
    return (
      <div className="MultiIModelView">
        <IModelSourceHeader info={only} />
        <SingleIModelVirtualizedGrid key={only.key} info={only} selectionStorage={selectionStorage} />
      </div>
    );
  }

  const drilled = selectedIModels.find((x) => x.key === drilledKey);
  if (drilled) {
    return (
      <div className="MultiIModelView">
        <div className="DrilldownBar">
          <Button
            size="small"
            variant="text"
            startIcon={<Icon href={svgArrowLeft} />}
            onClick={() => setDrilledKey(undefined)}
          >
            All selected iModels ({selectedIModels.length})
          </Button>
        </div>
        <IModelSourceHeader info={drilled} compact />
        <SingleIModelVirtualizedGrid key={drilled.key} info={drilled} selectionStorage={selectionStorage} />
      </div>
    );
  }

  return (
    <div className="MultiIModelView">
      {selectedIModels.map((info) => (
        <IModelContentCollector
          key={info.key}
          info={info}
          selectionStorage={selectionStorage}
          onDataChange={onDataChange}
        />
      ))}
      <div className="OverviewHeader">
        <Typography variant="body-sm">
          Elements selected across {selectedIModels.length} iModels. Choose one to inspect its properties:
        </Typography>
      </div>
      <div className="OverviewCards">
        {items.map((item) => {
          const previewLabel = getSelectionPreviewLabel(item);
          const categoryCount = item.propertyData?.categories.length;
          return (
            <div key={item.info.key} className="OverviewCard">
              <button type="button" className="OverviewCard-main" onClick={() => setDrilledKey(item.info.key)}>
                <div className="OverviewCard-top">
                  <Icon href={getIModelIcon(item.info.isPrimary)} className="IModelSourceHeader-icon" />
                  <Typography variant="body-sm" className="OverviewCard-name">
                    {item.info.name}
                  </Typography>
                  <Badge
                    badgeContent={item.info.isPrimary ? "Primary" : "Linked"}
                    color={item.info.isPrimary ? "secondary" : "info"}
                    type={item.info.isPrimary ? "outlined" : "muted"}
                    variant="inline"
                    size="small"
                  />
                </div>
                <div className="OverviewCard-meta">
                  <Typography variant="caption-md" className="OverviewCard-subtitle">
                    {item.info.selectedCount} {item.info.selectedCount === 1 ? "element" : "elements"}
                    {previewLabel ? ` · ${previewLabel}` : ""}
                    {categoryCount !== undefined ? ` · ${categoryCount} categories` : ""}
                  </Typography>
                  <Icon href={svgChevronRight} className="OverviewCard-chevron" />
                </div>
              </button>
              <Divider orientation="vertical" flexItem />
              <IconButton
                size="small"
                label={`Clear selection in ${item.info.name}`}
                onClick={() => clearIModelSelection(selectionStorage, item.info.key)}
              >
                <Icon href={svgDismiss} />
              </IconButton>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function getSelectionPreviewLabel(item: LoadedIModelData): string | undefined {
  if (!item.propertyData) {
    return item.isLoading ? "Loading…" : undefined;
  }
  const label = formatPropertyRecordValue(item.propertyData.label);
  return label || undefined;
}
