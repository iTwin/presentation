/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import * as React from "react";
import Button from "@mui/material/Button";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";
import { formatCoord, formatDateValue, getIModel, isPropertyValueEmpty, serializePropertyValue } from "../model/utils";
import { HighlightText } from "./HighlightText";
import { industryIcons } from "./icons";

import type { IModelSource, PropertyValue } from "../model/types";

interface NativeValueRendererProps {
  value: PropertyValue;
  query: string;
  iModels: Record<string, IModelSource>;
  onNavigateTarget: (targetElementId: string, viaLabel: string) => void;
  propertyLabel: string;
  dense?: boolean;
}

const ARRAY_COLLAPSE_THRESHOLD = 4;

/**
 * Box-free StrataKit-native value renderer using `body-sm` / `mono-sm` typography
 * aligned cleanly inside the right column of `PropertiesPanel` rows.
 */
export function NativeValueRenderer({
  value,
  query,
  iModels,
  onNavigateTarget,
  propertyLabel,
  dense = false,
}: NativeValueRendererProps): React.ReactElement {
  const [arrayExpanded, setArrayExpanded] = React.useState(false);

  switch (value.kind) {
    case "empty":
      return (
        <Typography variant="body-sm" className="pi5-val-empty" render={<span />}>
          <span aria-hidden="true">—</span>
          <span className="pi5-sr-only">{value.reason ?? "Not set"}</span>
        </Typography>
      );

    case "string":
      if (value.value.trim().length === 0) {
        return (
          <Typography variant="body-sm" className="pi5-val-empty" render={<span />}>
            <span aria-hidden="true">—</span>
            <span className="pi5-sr-only">Not set</span>
          </Typography>
        );
      }
      return (
        <Typography
          variant="body-sm"
          className={`pi5-val-text${value.multiline && !dense ? " pi5-val-text--multiline" : ""}`}
          render={<span />}
          title={value.value}
        >
          <HighlightText text={value.value} query={query} />
        </Typography>
      );

    case "quantity":
      return (
        <Typography variant="mono-sm" className="pi5-val-mono" render={<span />}>
          <HighlightText text={value.formatted} query={query} />
        </Typography>
      );

    case "number": {
      const formatted = value.unit
        ? `${value.value.toLocaleString("en-US")} ${value.unit}`
        : value.value.toLocaleString("en-US");
      return (
        <Typography variant="mono-sm" className="pi5-val-mono" render={<span />}>
          <HighlightText text={formatted} query={query} />
        </Typography>
      );
    }

    case "point3d": {
      if (dense) {
        const inline = `${formatCoord(value.x)}, ${formatCoord(value.y)}, ${formatCoord(value.z)}${value.unit ? ` ${value.unit}` : ""}`;
        return (
          <Typography variant="mono-sm" className="pi5-val-mono" render={<span />}>
            <HighlightText text={inline} query={query} />
          </Typography>
        );
      }
      return (
        <span className="pi5-val-coords" role="group" aria-label={`${propertyLabel} coordinates`}>
          {(
            [
              ["X", value.x],
              ["Y", value.y],
              ["Z", value.z],
            ] as const
          ).map(([axis, num]) => (
            <span key={axis} className="pi5-coord-pair">
              <Typography variant="caption-md" className="pi5-tertiary" render={<span />}>
                {axis}
              </Typography>
              <Typography variant="mono-sm" className="pi5-val-mono" render={<span />}>
                <HighlightText text={formatCoord(num)} query={query} />
              </Typography>
            </span>
          ))}
          {value.unit ? (
            <Typography variant="caption-md" className="pi5-tertiary" render={<span />}>
              {value.unit}
            </Typography>
          ) : null}
        </span>
      );
    }

    case "boolean": {
      const text = value.value ? (value.trueLabel ?? "Yes") : (value.falseLabel ?? "No");
      return (
        <span className="pi5-val-inline">
          <Icon href={value.value ? industryIcons.checkmark : industryIcons.minus} />
          <Typography variant="body-sm" render={<span />}>
            <HighlightText text={text} query={query} />
          </Typography>
        </span>
      );
    }

    case "date": {
      const display = formatDateValue(value.iso, value.formatted);
      return (
        <Typography variant="body-sm" className="pi5-val-mono" render={<span />} title={value.iso}>
          <HighlightText text={display} query={query} />
        </Typography>
      );
    }

    case "url": {
      const display = value.label ?? value.href.replace(/^https?:\/\//, "");
      if (dense) {
        return (
          <span className="pi5-val-inline">
            <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
              <HighlightText text={display} query={query} />
            </Typography>
          </span>
        );
      }
      return (
        <Link href={value.href} target="_blank" rel="noopener noreferrer" color="primary" className="pi5-val-inline">
          <span className="pi5-truncate">
            <HighlightText text={display} query={query} />
          </span>
          <Icon href={industryIcons.windowPopout} />
        </Link>
      );
    }

    case "navigation": {
      const targetModel = value.targetIModelId ? getIModel(iModels, value.targetIModelId) : undefined;
      const isLinked = targetModel?.role === "linked";
      if (dense) {
        return (
          <span className={`pi5-val-inline${isLinked ? " pi5-nav-link--linked" : ""}`}>
            <span className="pi5-nav-link-icon" aria-hidden="true">
              <Icon href={isLinked ? industryIcons.link : industryIcons.documentReference} />
            </span>
            <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
              <HighlightText text={value.targetLabel} query={query} />
            </Typography>
          </span>
        );
      }
      return (
        <button
          type="button"
          className={`pi5-nav-link${isLinked ? " pi5-nav-link--linked" : ""}`}
          onClick={() => onNavigateTarget(value.targetElementId, propertyLabel)}
          title={`Inspect ${value.targetLabel} (${value.targetClass})`}
        >
          <span className="pi5-nav-link-icon" aria-hidden="true">
            <Icon href={isLinked ? industryIcons.link : industryIcons.documentReference} />
          </span>
          <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
            <HighlightText text={value.targetLabel} query={query} />
          </Typography>
        </button>
      );
    }

    case "struct": {
      if (value.fields.length === 0) {
        return (
          <Typography variant="body-sm" className="pi5-val-empty" render={<span />}>
            —
          </Typography>
        );
      }
      return (
        <div className="pi5-struct">
          {value.fields.map((field) => (
            <div key={field.key} className="pi5-struct-row">
              <Typography variant="caption-md" className="pi5-muted" render={<span />}>
                <HighlightText text={field.label} query={query} />
              </Typography>
              <NativeValueRenderer
                value={field.value}
                query={query}
                iModels={iModels}
                onNavigateTarget={onNavigateTarget}
                propertyLabel={`${propertyLabel} › ${field.label}`}
                dense={dense}
              />
            </div>
          ))}
        </div>
      );
    }

    case "array": {
      if (value.items.length === 0) {
        return (
          <Typography variant="body-sm" className="pi5-val-empty" render={<span />}>
            —
          </Typography>
        );
      }
      const allShortPrimitives = value.items.every(
        (item) =>
          (item.kind === "string" && !item.multiline && item.value.length <= 32) ||
          item.kind === "quantity" ||
          item.kind === "number",
      );
      if (allShortPrimitives) {
        const joined = value.items.map((i) => serializePropertyValue(i)).join(", ");
        return (
          <Typography variant="body-sm" className="pi5-val-text" render={<span />}>
            <HighlightText text={joined} query={query} />
          </Typography>
        );
      }

      const visible =
        arrayExpanded || value.items.length <= ARRAY_COLLAPSE_THRESHOLD
          ? value.items
          : value.items.slice(0, ARRAY_COLLAPSE_THRESHOLD);

      return (
        <div className="pi5-array-list">
          {visible.map((item, i) => (
            <div key={i} className="pi5-array-item">
              <Typography variant="mono-sm" className="pi5-tertiary" render={<span />}>
                {i + 1}.
              </Typography>
              {isPropertyValueEmpty(item) ? (
                <Typography variant="body-sm" className="pi5-val-empty" render={<span />}>
                  —
                </Typography>
              ) : (
                <NativeValueRenderer
                  value={item}
                  query={query}
                  iModels={iModels}
                  onNavigateTarget={onNavigateTarget}
                  propertyLabel={`${propertyLabel} #${i + 1}`}
                  dense={dense}
                />
              )}
            </div>
          ))}
          {value.items.length > ARRAY_COLLAPSE_THRESHOLD ? (
            <Button variant="text" size="small" onClick={() => setArrayExpanded((prev) => !prev)}>
              {arrayExpanded ? "Show fewer" : `Show ${value.items.length - visible.length} more`}
            </Button>
          ) : null}
        </div>
      );
    }
  }
}
