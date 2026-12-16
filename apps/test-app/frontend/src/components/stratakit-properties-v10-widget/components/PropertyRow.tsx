/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useState } from "react";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";
import { formatPropertyValueForCopy, isValueEmpty, summarizeVaryingPreview } from "../model/aggregate";
import { HighlightText } from "./HighlightText";
import { ValueRenderer } from "./ValueRenderer";

import svgCheckmark from "@stratakit/icons/checkmark.svg";
import svgChevronRight from "@stratakit/icons/chevron-right.svg";
import svgCopy from "@stratakit/icons/copy.svg";
import svgImodel from "@stratakit/icons/imodel.svg";
import svgLink from "@stratakit/icons/link.svg";

import type { DisplayPropertyRow, PerElementPropertyValue, PropertyValue } from "../model/types";

interface PropertyRowProps {
  readonly row: DisplayPropertyRow;
  readonly nested: boolean;
  readonly isMultiIModel: boolean;
  readonly searchQuery: string;
  readonly onInspectElement: (elementId: string) => void;
  readonly onAnnounce: (message: string) => void;
}

export function PropertyRow({
  row,
  nested,
  isMultiIModel,
  searchQuery,
  onInspectElement,
  onAnnounce,
}: PropertyRowProps) {
  const [varyingExpanded, setVaryingExpanded] = useState(false);

  const isVarying = row.displayValue.kind === "varying";
  const effectiveVaryingOpen = isVarying && (varyingExpanded || searchQuery.trim().length > 0);

  return (
    <div className="pi2-row-wrap">
      <div className={`pi2-row${nested ? " pi2-row--nested" : ""}`}>
        <Typography variant="body-sm" className="pi2-row-label" title={row.description ?? row.label}>
          <HighlightText text={row.label} query={searchQuery} />
        </Typography>

        <div className="pi2-row-value-cell">
          <div className="pi2-row-value-main">
            {row.displayValue.kind === "uniform" ? (
              <ValueRenderer
                value={row.displayValue.value}
                searchQuery={searchQuery}
                onInspectElement={onInspectElement}
              />
            ) : (
              <VaryingSummaryTrigger
                entries={row.displayValue.entries}
                expanded={effectiveVaryingOpen}
                onToggle={() => setVaryingExpanded((prev) => !prev)}
                propertyLabel={row.label}
              />
            )}
          </div>

          {row.displayValue.kind === "uniform" && !isValueEmpty(row.displayValue.value) ? (
            <CopyAction label={row.label} value={row.displayValue.value} onAnnounce={onAnnounce} />
          ) : null}
        </div>
      </div>

      {row.displayValue.kind === "varying" && effectiveVaryingOpen ? (
        <div
          className={`pi2-varying-list${nested ? " pi2-varying-list--nested" : ""}`}
          role="list"
          aria-label={`${row.label} values by element`}
        >
          {row.displayValue.entries.map((entry) => (
            <div key={entry.element.id} className="pi2-varying-row" role="listitem">
              <div className="pi2-varying-element-col">
                <button
                  type="button"
                  className="pi2-varying-element-btn"
                  onClick={() => onInspectElement(entry.element.id)}
                  title={`Inspect ${entry.element.label} (${entry.element.iModel.name})`}
                >
                  <HighlightText text={entry.element.label} query={searchQuery} />
                </button>
                {isMultiIModel ? (
                  <span className="pi2-varying-imodel-tag">
                    <Icon href={entry.element.iModel.role === "linked" ? svgLink : svgImodel} />
                    <Typography variant="caption-sm" className="pi2-truncate">
                      {entry.element.iModel.role === "linked"
                        ? `Linked · ${entry.element.iModel.name}`
                        : entry.element.iModel.name}
                    </Typography>
                  </span>
                ) : null}
              </div>

              <div className="pi2-row-value-cell">
                <div className="pi2-row-value-main">
                  <ValueRenderer value={entry.value} searchQuery={searchQuery} onInspectElement={onInspectElement} />
                </div>
                {!isValueEmpty(entry.value) ? (
                  <CopyAction
                    label={`${row.label} for ${entry.element.label}`}
                    value={entry.value}
                    onAnnounce={onAnnounce}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function VaryingSummaryTrigger({
  entries,
  expanded,
  onToggle,
  propertyLabel,
}: {
  readonly entries: readonly PerElementPropertyValue[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly propertyLabel: string;
}) {
  const { distinctCount, emptyCount, shortPreview } = summarizeVaryingPreview(entries);

  const labelText =
    distinctCount === 0
      ? "All empty"
      : emptyCount > 0
        ? `${distinctCount} ${distinctCount === 1 ? "value" : "values"} · ${emptyCount} empty`
        : `${distinctCount} ${distinctCount === 1 ? "value" : "values"}`;

  return (
    <button
      type="button"
      className="pi2-varying-trigger"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-label={`${propertyLabel}: ${labelText}. ${expanded ? "Collapse" : "Expand"} per-element values`}
    >
      <span className="pi2-category-chevron" data-expanded={expanded}>
        <Icon href={svgChevronRight} />
      </span>
      <span className="pi2-varying-count">{labelText}</span>
      {shortPreview ? <span className="pi2-varying-preview pi2-truncate">· {shortPreview}</span> : null}
    </button>
  );
}

function CopyAction({
  label,
  value,
  onAnnounce,
}: {
  readonly label: string;
  readonly value: PropertyValue;
  readonly onAnnounce: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const textToCopy = formatPropertyValueForCopy(value);
    if (!textToCopy) {
      return;
    }
    void navigator.clipboard.writeText(textToCopy).catch(() => undefined);
    setCopied(true);
    onAnnounce(`Copied ${label}`);
    window.setTimeout(() => setCopied(false), 1400);
  };

  return (
    <IconButton
      size="small"
      className="pi2-copy-btn"
      data-copied={copied}
      label={copied ? "Copied" : `Copy ${label}`}
      onClick={handleCopy}
    >
      <Icon href={copied ? svgCheckmark : svgCopy} />
    </IconButton>
  );
}
