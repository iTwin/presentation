/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import * as React from "react";
import Badge from "@mui/material/Badge";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import { Icon } from "@stratakit/mui";
import {
  arePropertyValuesEqual,
  isPropertyValueEmpty,
  serializeMergedPropertyForCopy,
  serializePropertyValue,
} from "../model/utils";
import { CopyButton } from "./CopyButton";
import { HighlightText } from "./HighlightText";
import { industryIcons } from "./icons";
import { NativeValueRenderer } from "./NativeValueRenderer";

import type { ElementPropertyEntry, IModelSource, MergedCategory, MergedProperty, PropertyValue } from "../model/types";

interface DistinctValueGroup {
  key: string;
  value: PropertyValue;
  entries: ElementPropertyEntry[];
  isEmpty: boolean;
  iModels: IModelSource[];
}

const MAX_VISIBLE_GROUPS = 5;

function collectDistinctIModels(entries: ElementPropertyEntry[]): IModelSource[] {
  const seen = new Map<string, IModelSource>();
  for (const entry of entries) {
    if (!seen.has(entry.iModel.id)) {
      seen.set(entry.iModel.id, entry.iModel);
    }
  }
  return [...seen.values()].sort((a, b) =>
    a.role === b.role ? a.name.localeCompare(b.name) : a.role === "primary" ? -1 : 1,
  );
}

function groupDistinctValues(entries: ElementPropertyEntry[]): DistinctValueGroup[] {
  const groups: DistinctValueGroup[] = [];
  for (const entry of entries) {
    const existing = groups.find((g) => arePropertyValuesEqual(g.value, entry.value));
    if (existing) {
      existing.entries.push(entry);
    } else {
      groups.push({
        key: `${groups.length}:${serializePropertyValue(entry.value)}`,
        value: entry.value,
        entries: [entry],
        isEmpty: isPropertyValueEmpty(entry.value),
        iModels: [],
      });
    }
  }
  for (const group of groups) {
    group.iModels = collectDistinctIModels(group.entries);
  }
  return groups.sort((a, b) => {
    if (a.isEmpty !== b.isEmpty) {
      return a.isEmpty ? 1 : -1;
    }
    return b.entries.length - a.entries.length;
  });
}

function mergeStructMembers(prop: MergedProperty): {
  members: MergedProperty[];
  structOwnerCount: number;
  structIModels: IModelSource[];
} {
  const order: string[] = [];
  const buckets = new Map<string, { key: string; label: string; entries: ElementPropertyEntry[] }>();
  const ownerEntries: ElementPropertyEntry[] = [];

  for (const entry of prop.entries) {
    if (entry.value.kind !== "struct") {
      continue;
    }
    ownerEntries.push(entry);
    for (const field of entry.value.fields) {
      let bucket = buckets.get(field.key);
      if (!bucket) {
        bucket = { key: field.key, label: field.label, entries: [] };
        buckets.set(field.key, bucket);
        order.push(field.key);
      }
      bucket.entries.push({ element: entry.element, iModel: entry.iModel, value: field.value });
    }
  }

  const members: MergedProperty[] = order.map((key) => {
    const bucket = buckets.get(key)!;
    const firstVal = bucket.entries.at(0)?.value;
    const allEqual =
      firstVal !== undefined && bucket.entries.every((entry) => arePropertyValuesEqual(entry.value, firstVal));
    const allEmpty = bucket.entries.every((entry) => isPropertyValueEmpty(entry.value));
    const isUniform = bucket.entries.length === prop.totalElements && allEqual;
    return {
      key: `${prop.key}.${bucket.key}`,
      label: bucket.label,
      isUniform,
      presentCount: bucket.entries.length,
      totalElements: prop.totalElements,
      uniformValue: allEqual ? firstVal : undefined,
      entries: bucket.entries,
      allEmpty,
    };
  });

  return { members, structOwnerCount: ownerEntries.length, structIModels: collectDistinctIModels(ownerEntries) };
}

function summarizeDistinctTriggerValue(value: PropertyValue): string | undefined {
  if (value.kind === "array") {
    const hasComplex = value.items.some((item) => item.kind === "struct" || item.kind === "array");
    if (hasComplex) {
      return `${value.items.length} ${value.items.length === 1 ? "item" : "items"}`;
    }
  }
  if (value.kind === "struct") {
    return serializePropertyValue(value) || "Empty";
  }
  return undefined;
}

/**
 * Compact StrataKit inline provenance Badge (text + icon backing color per Strata UX Rules 2–4).
 * Replaces ambiguous dots so multiple Linked iModels are distinguishable at a glance.
 */
export function InlineSourceBadge({ iModels }: { iModels: IModelSource[] }): React.ReactElement | null {
  if (iModels.length === 0) {
    return null;
  }
  if (iModels.length === 1) {
    const m = iModels[0];
    const isLinked = m.role === "linked";
    return (
      <Badge
        variant="inline"
        size="small"
        color={isLinked ? "info" : "secondary"}
        type={isLinked ? "muted" : "outlined"}
        badgeContent={
          <span className="pi6-source-badge-inner" title={`${isLinked ? "Linked" : "Primary"} iModel: ${m.name}`}>
            <Icon href={isLinked ? industryIcons.link : industryIcons.iModel} />
            <span>{m.shortName ?? m.name}</span>
          </span>
        }
      />
    );
  }
  const names = iModels.map((m) => `${m.role === "linked" ? "Linked" : "Primary"}: ${m.name}`).join(", ");
  return (
    <Badge
      variant="inline"
      size="small"
      color="secondary"
      type="outlined"
      badgeContent={
        <span className="pi6-source-badge-inner" title={names}>
          <span>{iModels.length} iModels</span>
        </span>
      }
    />
  );
}

function ProvenanceDistinctValues({
  prop,
  query,
  iModels,
  isCrossIModel,
  onNavigateTarget,
  onInspectElement,
  onSelectSubset,
}: {
  prop: MergedProperty;
  query: string;
  iModels: Record<string, IModelSource>;
  isCrossIModel: boolean;
  onNavigateTarget: (targetElementId: string, viaLabel: string) => void;
  onInspectElement: (elementId: string) => void;
  onSelectSubset: (elementIds: string[], filterLabel: string) => void;
}): React.ReactElement {
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const [showAll, setShowAll] = React.useState(false);

  const groups = React.useMemo(() => groupDistinctValues(prop.entries), [prop.entries]);
  const visible = showAll || groups.length <= MAX_VISIBLE_GROUPS ? groups : groups.slice(0, MAX_VISIBLE_GROUPS);

  return (
    <div className="pi5-dist-list" role="list" aria-label={`${prop.label} distinct values`}>
      {visible.map((group) => {
        const isOpen = openKey === group.key;
        const label = serializePropertyValue(group.value) || "Empty";
        const compactSummary = summarizeDistinctTriggerValue(group.value);
        const provenanceLabel =
          group.iModels.length === 1
            ? `${group.iModels[0].role === "linked" ? "Linked" : "Primary"} ${group.iModels[0].name}`
            : group.iModels.map((m) => m.name).join(", ");

        return (
          <div key={group.key} className="pi5-dist-item" role="listitem">
            <div className="pi5-dist-row">
              <button
                type="button"
                className="pi5-dist-trigger"
                aria-expanded={isOpen}
                aria-label={`${label}, ${group.entries.length} ${group.entries.length === 1 ? "element" : "elements"}${isCrossIModel ? `, from ${provenanceLabel}` : ""}`}
                onClick={() => setOpenKey(isOpen ? null : group.key)}
                title={`${label} (${group.entries.length})${isCrossIModel ? ` — ${provenanceLabel}` : ""}`}
              >
                <Icon href={isOpen ? industryIcons.chevronDown : industryIcons.chevronRight} />
                <span className="pi5-dist-val">
                  {compactSummary ? (
                    <Typography variant="body-sm" className="pi5-val-text" render={<span />}>
                      <HighlightText text={compactSummary} query={query} />
                    </Typography>
                  ) : (
                    <NativeValueRenderer
                      value={group.value}
                      query={query}
                      iModels={iModels}
                      onNavigateTarget={onNavigateTarget}
                      propertyLabel={prop.label}
                      dense
                    />
                  )}
                </span>
                <span className="pi6-dist-badges">
                  {isCrossIModel ? <InlineSourceBadge iModels={group.iModels} /> : null}
                  <Badge
                    variant="inline"
                    size="small"
                    color="secondary"
                    type="outlined"
                    badgeContent={group.entries.length}
                  />
                </span>
              </button>

              <IconButton
                size="small"
                label={`Select ${group.entries.length} matching (${prop.label} = ${label})`}
                className="pi6-dist-select"
                onClick={() =>
                  onSelectSubset(
                    group.entries.map((e) => e.element.id),
                    `${prop.label}: ${label}`,
                  )
                }
              >
                <Icon href={industryIcons.cursorSelect} />
              </IconButton>
            </div>

            {isOpen ? (
              <div className="pi5-dist-members">
                {group.entries.map((entry) => {
                  const isLinked = entry.iModel.role === "linked";
                  return (
                    <button
                      key={entry.element.id}
                      type="button"
                      className="pi5-dist-member"
                      onClick={() => onInspectElement(entry.element.id)}
                      title={`Inspect ${entry.element.label} (${entry.iModel.name})`}
                    >
                      <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
                        <HighlightText text={entry.element.label} query={query} />
                      </Typography>
                      <Typography
                        variant="caption-md"
                        className={`pi5-truncate ${isLinked ? "pi5-dist-member-imodel--linked" : "pi5-tertiary"}`}
                        render={<span />}
                      >
                        {isCrossIModel
                          ? `${isLinked ? "Linked · " : "Primary · "}${entry.iModel.shortName ?? entry.iModel.name}`
                          : entry.element.className}
                      </Typography>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}

      {groups.length > MAX_VISIBLE_GROUPS ? (
        <Button variant="text" size="small" onClick={() => setShowAll((prev) => !prev)}>
          {showAll ? "Show fewer values" : `Show ${groups.length - MAX_VISIBLE_GROUPS} more values`}
        </Button>
      ) : null}
    </div>
  );
}

function ProvenanceStructGroup({
  prop,
  depth,
  query,
  hideEmpty,
  iModels,
  isCrossIModel,
  onNavigateTarget,
  onInspectElement,
  onScopeToIModel,
  onSelectSubset,
  onCopied,
}: {
  prop: MergedProperty;
  depth: number;
  query: string;
  hideEmpty: boolean;
  iModels: Record<string, IModelSource>;
  isCrossIModel: boolean;
  onNavigateTarget: (targetElementId: string, viaLabel: string) => void;
  onInspectElement: (elementId: string) => void;
  onScopeToIModel: (imodelId: string) => void;
  onSelectSubset: (elementIds: string[], filterLabel: string) => void;
  onCopied: (message: string) => void;
}): React.ReactElement {
  const [open, setOpen] = React.useState(true);
  const [showEmptyMembers, setShowEmptyMembers] = React.useState(false);

  const { members, structOwnerCount, structIModels } = React.useMemo(() => mergeStructMembers(prop), [prop]);
  const hasQuery = query.trim().length > 0;
  const populated = React.useMemo(() => (hasQuery ? members : members.filter((m) => !m.allEmpty)), [members, hasQuery]);
  const emptyMembers = React.useMemo(
    () => (hasQuery || hideEmpty ? [] : members.filter((m) => m.allEmpty)),
    [members, hasQuery, hideEmpty],
  );
  const isPartialStruct = prop.totalElements > 1 && structOwnerCount < prop.totalElements;

  return (
    <div className="pi5-struct-group" style={{ "--pi5-struct-depth": depth } as React.CSSProperties}>
      <button type="button" className="pi5-struct-toggle" aria-expanded={open} onClick={() => setOpen((prev) => !prev)}>
        <Icon href={open ? industryIcons.chevronDown : industryIcons.chevronRight} />
        <Typography variant="body-sm" className="pi5-struct-toggle-label" render={<span />}>
          <HighlightText text={prop.label} query={query} />
        </Typography>
        {isPartialStruct && isCrossIModel && structIModels.length === 1 ? (
          <InlineSourceBadge iModels={structIModels} />
        ) : null}
        {isPartialStruct ? (
          <Typography variant="caption-md" className="pi5-tertiary" render={<span />}>
            {structOwnerCount}/{prop.totalElements}
          </Typography>
        ) : null}
      </button>

      {open ? (
        <div className="pi5-struct-children">
          {populated.map((member) => (
            <ProvenancePropertyRow
              key={member.key}
              prop={member}
              depth={depth + 1}
              query={query}
              hideEmpty={hideEmpty}
              iModels={iModels}
              isCrossIModel={isCrossIModel}
              onNavigateTarget={onNavigateTarget}
              onInspectElement={onInspectElement}
              onScopeToIModel={onScopeToIModel}
              onSelectSubset={onSelectSubset}
              onCopied={onCopied}
            />
          ))}
          {emptyMembers.length > 0 ? (
            <div className="pi5-empty-disclosure">
              <button
                type="button"
                className="pi5-empty-toggle"
                aria-expanded={showEmptyMembers}
                onClick={() => setShowEmptyMembers((prev) => !prev)}
              >
                <Icon href={showEmptyMembers ? industryIcons.chevronDown : industryIcons.chevronRight} />
                <Typography variant="body-sm" render={<span />}>
                  {showEmptyMembers
                    ? `Hide ${emptyMembers.length} empty`
                    : `Show ${emptyMembers.length} empty ${emptyMembers.length === 1 ? "field" : "fields"}`}
                </Typography>
              </button>
              {showEmptyMembers
                ? emptyMembers.map((member) => (
                    <ProvenancePropertyRow
                      key={member.key}
                      prop={member}
                      depth={depth + 1}
                      query={query}
                      hideEmpty={hideEmpty}
                      iModels={iModels}
                      isCrossIModel={isCrossIModel}
                      onNavigateTarget={onNavigateTarget}
                      onInspectElement={onInspectElement}
                      onScopeToIModel={onScopeToIModel}
                      onSelectSubset={onSelectSubset}
                      onCopied={onCopied}
                    />
                  ))
                : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ProvenancePropertyRow({
  prop,
  depth = 0,
  query,
  hideEmpty,
  iModels,
  isCrossIModel,
  onNavigateTarget,
  onInspectElement,
  onScopeToIModel,
  onSelectSubset,
  onCopied,
}: {
  prop: MergedProperty;
  depth?: number;
  query: string;
  hideEmpty: boolean;
  iModels: Record<string, IModelSource>;
  isCrossIModel: boolean;
  onNavigateTarget: (targetElementId: string, viaLabel: string) => void;
  onInspectElement: (elementId: string) => void;
  onScopeToIModel: (imodelId: string) => void;
  onSelectSubset: (elementIds: string[], filterLabel: string) => void;
  onCopied: (message: string) => void;
}): React.ReactElement {
  const isMulti = prop.totalElements > 1;
  const isPartial = isMulti && prop.presentCount < prop.totalElements;
  const showDistinct = isMulti && !prop.isUniform && !(prop.entries.length === 1 && isPartial);
  const soleOwner = isPartial && prop.entries.length === 1 ? prop.entries[0] : undefined;
  const contributingIModels = React.useMemo(
    () => (isPartial && !soleOwner ? collectDistinctIModels(prop.entries) : []),
    [isPartial, soleOwner, prop.entries],
  );

  if (prop.entries.some((entry) => entry.value.kind === "struct")) {
    return (
      <ProvenanceStructGroup
        prop={prop}
        depth={depth}
        query={query}
        hideEmpty={hideEmpty}
        iModels={iModels}
        isCrossIModel={isCrossIModel}
        onNavigateTarget={onNavigateTarget}
        onInspectElement={onInspectElement}
        onScopeToIModel={onScopeToIModel}
        onSelectSubset={onSelectSubset}
        onCopied={onCopied}
      />
    );
  }

  const singlePartialIModel = contributingIModels.length === 1 ? contributingIModels[0] : undefined;
  const copyPayload = serializeMergedPropertyForCopy(prop);

  return (
    <div className="pi5-row" style={depth > 0 ? ({ "--pi5-row-depth": depth } as React.CSSProperties) : undefined}>
      <div className="pi5-label-col">
        <Typography variant="body-sm" className="pi5-label" render={<span />} title={prop.description ?? prop.label}>
          <HighlightText text={prop.label} query={query} />
        </Typography>

        {soleOwner ? (
          <button
            type="button"
            className={`pi5-origin-link${soleOwner.iModel.role === "linked" ? " pi5-origin-link--linked" : ""}`}
            onClick={() => onInspectElement(soleOwner.element.id)}
            title={`Present only on ${soleOwner.element.label} (${soleOwner.iModel.name}) — click to inspect`}
          >
            <Icon href={soleOwner.iModel.role === "linked" ? industryIcons.link : industryIcons.iModel} />
            <Typography variant="caption-md" className="pi5-truncate" render={<span />}>
              {isCrossIModel
                ? `${soleOwner.iModel.shortName ?? soleOwner.iModel.name} · ${soleOwner.element.label}`
                : soleOwner.element.label}
            </Typography>
          </button>
        ) : isPartial && singlePartialIModel && isCrossIModel ? (
          <button
            type="button"
            className={`pi5-origin-link${singlePartialIModel.role === "linked" ? " pi5-origin-link--linked" : ""}`}
            onClick={() => onScopeToIModel(singlePartialIModel.id)}
            title={`Present on ${prop.presentCount} of ${prop.totalElements} elements (${singlePartialIModel.name}) — click to scope to this iModel`}
          >
            <Icon href={singlePartialIModel.role === "linked" ? industryIcons.link : industryIcons.iModel} />
            <Typography variant="caption-md" className="pi5-truncate" render={<span />}>
              {singlePartialIModel.shortName ?? singlePartialIModel.name} · {prop.presentCount}/{prop.totalElements}
            </Typography>
          </button>
        ) : isPartial && prop.uniformValue ? (
          <Typography
            variant="caption-md"
            className="pi5-tertiary"
            render={<span />}
            title={contributingIModels.map((m) => m.name).join(", ")}
          >
            {prop.presentCount}/{prop.totalElements}
            {contributingIModels.length > 1 ? ` · ${contributingIModels.length} iModels` : " elements"}
          </Typography>
        ) : null}
      </div>

      <div className="pi5-value-col">
        <div className="pi5-value-main">
          {showDistinct ? (
            <ProvenanceDistinctValues
              prop={prop}
              query={query}
              iModels={iModels}
              isCrossIModel={isCrossIModel}
              onNavigateTarget={onNavigateTarget}
              onInspectElement={onInspectElement}
              onSelectSubset={onSelectSubset}
            />
          ) : (
            <NativeValueRenderer
              value={prop.uniformValue ?? prop.entries[0].value}
              query={query}
              iModels={iModels}
              onNavigateTarget={onNavigateTarget}
              propertyLabel={prop.label}
            />
          )}
        </div>
        {copyPayload && !showDistinct ? (
          <CopyButton value={copyPayload} label={prop.label} onCopied={onCopied} />
        ) : null}
      </div>
    </div>
  );
}

/** Collects the distinct iModels represented across all entries of a category tree. */
export function collectCategoryIModels(category: MergedCategory): IModelSource[] {
  const seen = new Map<string, IModelSource>();
  const visit = (cat: MergedCategory) => {
    for (const prop of cat.properties) {
      for (const entry of prop.entries) {
        if (!seen.has(entry.iModel.id)) {
          seen.set(entry.iModel.id, entry.iModel);
        }
      }
    }
    cat.subcategories.forEach(visit);
  };
  visit(category);
  return [...seen.values()];
}

export function ProvenanceCategoryContent({
  category,
  query,
  hideEmpty,
  iModels,
  isCrossIModel,
  onNavigateTarget,
  onInspectElement,
  onScopeToIModel,
  onSelectSubset,
  onCopied,
}: {
  category: MergedCategory;
  query: string;
  hideEmpty: boolean;
  iModels: Record<string, IModelSource>;
  isCrossIModel: boolean;
  onNavigateTarget: (targetElementId: string, viaLabel: string) => void;
  onInspectElement: (elementId: string) => void;
  onScopeToIModel: (imodelId: string) => void;
  onSelectSubset: (elementIds: string[], filterLabel: string) => void;
  onCopied: (message: string) => void;
}): React.ReactElement {
  const [showEmptyDisclosure, setShowEmptyDisclosure] = React.useState(false);

  const hasQuery = query.trim().length > 0;
  const populated = React.useMemo(
    () => (hasQuery ? category.properties : category.properties.filter((p) => !p.allEmpty)),
    [category.properties, hasQuery],
  );
  const emptyProps = React.useMemo(
    () => (hasQuery || hideEmpty ? [] : category.properties.filter((p) => p.allEmpty)),
    [category.properties, hasQuery, hideEmpty],
  );

  return (
    <div>
      {populated.length > 0 ? (
        <div className="pi5-rows">
          {populated.map((prop) => (
            <ProvenancePropertyRow
              key={prop.key}
              prop={prop}
              query={query}
              hideEmpty={hideEmpty}
              iModels={iModels}
              isCrossIModel={isCrossIModel}
              onNavigateTarget={onNavigateTarget}
              onInspectElement={onInspectElement}
              onScopeToIModel={onScopeToIModel}
              onSelectSubset={onSelectSubset}
              onCopied={onCopied}
            />
          ))}
        </div>
      ) : null}

      {emptyProps.length > 0 ? (
        <div className="pi5-empty-disclosure">
          <button
            type="button"
            className="pi5-empty-toggle"
            aria-expanded={showEmptyDisclosure}
            onClick={() => setShowEmptyDisclosure((prev) => !prev)}
          >
            <Icon href={showEmptyDisclosure ? industryIcons.chevronDown : industryIcons.chevronRight} />
            <Typography variant="body-sm" render={<span />}>
              {showEmptyDisclosure
                ? `Hide ${emptyProps.length} empty`
                : `Show ${emptyProps.length} empty ${emptyProps.length === 1 ? "property" : "properties"}`}
            </Typography>
          </button>
          {showEmptyDisclosure ? (
            <div className="pi5-rows">
              {emptyProps.map((prop) => (
                <ProvenancePropertyRow
                  key={prop.key}
                  prop={prop}
                  query={query}
                  hideEmpty={hideEmpty}
                  iModels={iModels}
                  isCrossIModel={isCrossIModel}
                  onNavigateTarget={onNavigateTarget}
                  onInspectElement={onInspectElement}
                  onScopeToIModel={onScopeToIModel}
                  onSelectSubset={onSelectSubset}
                  onCopied={onCopied}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {category.subcategories.map((sub) => (
        <div key={sub.id} className="pi5-subcategory">
          <Typography variant="body-sm" className="pi5-subcategory-title" render={<h4 />}>
            <HighlightText text={sub.label} query={query} />
          </Typography>
          <ProvenanceCategoryContent
            category={sub}
            query={query}
            hideEmpty={hideEmpty}
            iModels={iModels}
            isCrossIModel={isCrossIModel}
            onNavigateTarget={onNavigateTarget}
            onInspectElement={onInspectElement}
            onScopeToIModel={onScopeToIModel}
            onSelectSubset={onSelectSubset}
            onCopied={onCopied}
          />
        </div>
      ))}
    </div>
  );
}
