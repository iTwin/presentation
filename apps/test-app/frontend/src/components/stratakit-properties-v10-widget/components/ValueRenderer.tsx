/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useState } from "react";
import Link from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";
import { HighlightText } from "./HighlightText";

import svgBisElement from "@stratakit/icons/bis-element.svg";
import svgCategory from "@stratakit/icons/category.svg";
import svgChevronRight from "@stratakit/icons/chevron-right.svg";
import svgLayers from "@stratakit/icons/layers.svg";
import svgModel from "@stratakit/icons/model.svg";
import svgWindowPopout from "@stratakit/icons/window-popout.svg";

import type { PropertyValue } from "../model/types";

interface ValueRendererProps {
  readonly value: PropertyValue;
  readonly searchQuery: string;
  readonly onInspectElement: (elementId: string) => void;
}

function refIconFor(refKind: "category" | "model" | "material" | "element"): string {
  switch (refKind) {
    case "category":
      return svgCategory;
    case "model":
      return svgModel;
    case "material":
      return svgLayers;
    case "element":
      return svgBisElement;
    default: {
      const _exhaustive: never = refKind;
      return _exhaustive;
    }
  }
}

export function ValueRenderer({ value, searchQuery, onInspectElement }: ValueRendererProps) {
  switch (value.kind) {
    case "empty":
      return (
        <Typography variant="body-sm" className="pi2-value-empty" aria-label="Empty">
          —
        </Typography>
      );

    case "text":
      if (value.multiline) {
        return <MultilineText text={value.value} searchQuery={searchQuery} />;
      }
      return (
        <Typography variant={value.mono ? "mono-sm" : "body-sm"}>
          <HighlightText text={value.value} query={searchQuery} />
        </Typography>
      );

    case "number":
      return (
        <Typography variant="body-sm" className="pi2-value-tabular">
          <HighlightText text={value.formatted} query={searchQuery} />
        </Typography>
      );

    case "quantity":
      return (
        <Typography variant="body-sm" className="pi2-value-tabular">
          <HighlightText text={value.formatted} query={searchQuery} />
        </Typography>
      );

    case "boolean":
      return (
        <Typography variant="body-sm">
          <HighlightText text={value.value ? "Yes" : "No"} query={searchQuery} />
        </Typography>
      );

    case "date":
      return (
        <Typography variant="body-sm" className="pi2-value-tabular" title={value.iso}>
          <HighlightText text={value.formatted} query={searchQuery} />
        </Typography>
      );

    case "enum":
      return (
        <Typography variant="body-sm" title={value.code ? `Code: ${value.code}` : undefined}>
          <HighlightText text={value.label} query={searchQuery} />
        </Typography>
      );

    case "url":
      return (
        <Link href={value.href} target="_blank" rel="noopener noreferrer" className="pi2-url-link">
          <Typography variant="body-sm" render={<span />}>
            <HighlightText text={value.label} query={searchQuery} />
          </Typography>
          <Icon href={svgWindowPopout} />
        </Link>
      );

    case "elementRef":
      return (
        <button
          type="button"
          className="pi2-element-ref"
          onClick={() => onInspectElement(value.targetId)}
          title={`Inspect ${value.label}`}
        >
          <Icon href={refIconFor(value.refKind)} />
          <span className="pi2-truncate">
            <HighlightText text={value.label} query={searchQuery} />
          </span>
        </button>
      );

    case "struct":
      return (
        <StructValue
          summary={value.summary}
          fields={value.fields}
          searchQuery={searchQuery}
          onInspectElement={onInspectElement}
        />
      );

    case "array":
      return <ArrayValue items={value.items} searchQuery={searchQuery} onInspectElement={onInspectElement} />;

    default: {
      const _exhaustive: never = value;
      return _exhaustive;
    }
  }
}

function MultilineText({ text, searchQuery }: { readonly text: string; readonly searchQuery: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 130 || text.includes("\n");
  const showFull = expanded || searchQuery.trim().length > 0;

  return (
    <div>
      <Typography
        variant="body-sm"
        className={`pi2-value-multiline${isLong && !showFull ? " pi2-value-multiline--clamped" : ""}`}
      >
        <HighlightText text={text} query={searchQuery} />
      </Typography>
      {isLong && searchQuery.trim().length === 0 ? (
        <button
          type="button"
          className="pi2-quiet-link-btn"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

function StructValue({
  summary,
  fields,
  searchQuery,
  onInspectElement,
}: {
  readonly summary: string;
  readonly fields: readonly { readonly id: string; readonly label: string; readonly value: PropertyValue }[];
  readonly searchQuery: string;
  readonly onInspectElement: (elementId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const effectiveOpen = open || searchQuery.trim().length > 0;

  return (
    <div>
      <button
        type="button"
        className="pi2-composite-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={effectiveOpen}
      >
        <span className="pi2-category-chevron" data-expanded={effectiveOpen}>
          <Icon href={svgChevronRight} />
        </span>
        <span className="pi2-value-tabular">
          <HighlightText text={summary} query={searchQuery} />
        </span>
      </button>
      {effectiveOpen ? (
        <div className="pi2-composite-body">
          {fields.map((field) => (
            <div key={field.id} className="pi2-struct-field">
              <Typography variant="caption-lg" color="textSecondary">
                <HighlightText text={field.label} query={searchQuery} />
              </Typography>
              <ValueRenderer value={field.value} searchQuery={searchQuery} onInspectElement={onInspectElement} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ArrayValue({
  items,
  searchQuery,
  onInspectElement,
}: {
  readonly items: readonly PropertyValue[];
  readonly searchQuery: string;
  readonly onInspectElement: (elementId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const effectiveOpen = open || searchQuery.trim().length > 0;

  if (items.length === 0) {
    return (
      <Typography variant="body-sm" className="pi2-value-empty" aria-label="Empty">
        —
      </Typography>
    );
  }

  return (
    <div>
      <button
        type="button"
        className="pi2-composite-trigger"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={effectiveOpen}
      >
        <span className="pi2-category-chevron" data-expanded={effectiveOpen}>
          <Icon href={svgChevronRight} />
        </span>
        <span>
          {items.length} {items.length === 1 ? "item" : "items"}
        </span>
      </button>
      {effectiveOpen ? (
        <div className="pi2-composite-body">
          {items.map((item, idx) => (
            <div key={idx} className="pi2-array-item">
              <Typography variant="caption-md" className="pi2-array-index">
                {idx + 1}.
              </Typography>
              <ValueRenderer value={item} searchQuery={searchQuery} onInspectElement={onInspectElement} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
