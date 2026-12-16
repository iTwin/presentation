/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import "../styles/inspector.css";
import "../styles/native-panel.css";
import "../styles/per-imodel-panel.css";
import "../styles/provenance-panel.css";

import * as React from "react";
import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Badge from "@mui/material/Badge";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Skeleton from "@mui/material/Skeleton";
import TextField from "@mui/material/TextField";
import ToggleButton from "@mui/material/ToggleButton";
import Typography from "@mui/material/Typography";
import { svgArrowLeft } from "@stratakit/icons/arrow-left";
import { svgCategory } from "@stratakit/icons/category";
import { svgChevronDown } from "@stratakit/icons/chevron-down";
import { svgChevronUp } from "@stratakit/icons/chevron-up";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgIModel } from "@stratakit/icons/imodel";
import { svgMoreHorizontal } from "@stratakit/icons/more-horizontal";
import { svgObjectZoomTo } from "@stratakit/icons/object-zoom-to";
import { svgRowsCollapseAll } from "@stratakit/icons/rows-collapse-all";
import { svgRowsExpandAll } from "@stratakit/icons/rows-expand-all";
import { svgSearch } from "@stratakit/icons/search";
import { svgVisibilityHide } from "@stratakit/icons/visibility-hide";
import { svgVisibilityShow } from "@stratakit/icons/visibility-show";
import { Icon } from "@stratakit/mui";
import { DropdownMenu, unstable_Popover as Popover, Tree } from "@stratakit/structures";
import { countCategoryProperties, filterMergedCategories, mergeElementCategories } from "../model/utils";
import { CopyButton } from "./CopyButton";
import { HighlightText } from "./HighlightText";
import { IModelContextSwitcher, IModelRoleBadge } from "./IModelContextSwitcher";
import { ProvenanceCategoryContent } from "./ProvenancePropertyRows";

import type { ElementRecord, IModelSource, StackEntry } from "../model/types";
import type { SwitcherIModelOption } from "./IModelContextSwitcher";

export interface SubsetBannerContext {
  readonly label: string;
  readonly reason: string;
  readonly onClear: () => void;
}

export interface PerIModelPropertiesPanelProps {
  /** All iModels that currently have selected elements (used to render the top switcher). */
  readonly imodelOptions: readonly SwitcherIModelOption[];
  /** Currently active iModel being displayed (properties are NEVER merged across iModels). */
  readonly activeIModel?: IModelSource;
  readonly onSelectIModel: (imodelKey: string) => void;
  /** Selected elements belonging strictly to `activeIModel`. */
  readonly selectedElements: ElementRecord[];
  readonly subsetBanner?: SubsetBannerContext;
  readonly resolveElement: (elementId: string) => ElementRecord | undefined;
  readonly onRequestElement?: (elementId: string) => Promise<ElementRecord | undefined>;
  readonly onSelectSubset: (elementIds: string[], filterLabel: string) => void;
  readonly onLocateElement?: (elementId: string) => void;
  readonly loading?: boolean;
  readonly error?: { message: string; detail?: string; onRetry?: () => void };
  readonly overLimit?: { count: number; limit: number; onInspectSample?: () => void };
}

function ActiveIModelProvenance({ iModel }: { readonly iModel: IModelSource }): React.ReactElement {
  const isLinked = iModel.role === "linked";
  const tooltip = `${isLinked ? "Linked" : "Primary"} iModel: ${iModel.name}`;
  return (
    <div className="pi7-imodel-provenance" title={tooltip}>
      <span className="pi7-switcher-icon" aria-hidden="true">
        <Icon href={svgIModel} />
      </span>
      <Typography variant="body-sm" color="textSecondary" className="pi5-truncate" render={<span />}>
        {iModel.name}
      </Typography>
      <IModelRoleBadge isLinked={isLinked} />
    </div>
  );
}

/**
 * Variant 15 — StrataKit Native (Per-iModel):
 * Never merges element properties from different iModels into one view.
 * When multiple iModels have selections, a collapsible vertical iModel Context Switcher
 * (auto-collapsing to NativeSelect at 5+) frames the active iModel, and the StrataKit
 * PropertiesPanel below stays completely focused on that single iModel's elements and schema.
 */
export function PerIModelPropertiesPanel({
  imodelOptions,
  activeIModel,
  onSelectIModel,
  selectedElements,
  subsetBanner,
  resolveElement,
  onRequestElement,
  onSelectSubset,
  onLocateElement,
  loading = false,
  error,
  overLimit,
}: PerIModelPropertiesPanelProps): React.ReactElement {
  const [stack, setStack] = React.useState<StackEntry[]>([]);
  const [searchQuery, setSearchQuery] = React.useState<string>("");
  const [hideEmpty, setHideEmpty] = React.useState<boolean>(false);
  const [rosterOpen, setRosterOpen] = React.useState<boolean>(false);
  const [expandedRosterClasses, setExpandedRosterClasses] = React.useState<Set<string>>(() => new Set());
  const [collapsedIds, setCollapsedIds] = React.useState<Set<string>>(() => new Set());
  const [loadingTarget, setLoadingTarget] = React.useState<boolean>(false);
  const [liveMessage, setLiveMessage] = React.useState<string>("");
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const navReqRef = React.useRef(0);

  // Reset per-iModel navigation state when the active iModel or its selection changes (keep searchQuery so users can compare the same property across iModels!)
  const selectionSignature = `${activeIModel?.id ?? ""}:${selectedElements.map((e) => e.id).join("|")}`;
  const [prevSig, setPrevSig] = React.useState(selectionSignature);
  if (prevSig !== selectionSignature) {
    setPrevSig(selectionSignature);
    setStack([]);
    setRosterOpen(false);
    setExpandedRosterClasses(new Set());
    setLoadingTarget(false);
  }

  const rosterClassGroups = React.useMemo(() => {
    const byClass = new Map<string, ElementRecord[]>();
    for (const el of selectedElements) {
      const list = byClass.get(el.className);
      if (list) {
        list.push(el);
      } else {
        byClass.set(el.className, [el]);
      }
    }
    return [...byClass.entries()]
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .map(([className, elements]) => ({ className, elements }));
  }, [selectedElements]);

  const setRosterClassExpanded = React.useCallback((className: string, expanded: boolean) => {
    setExpandedRosterClasses((prev) => {
      const next = new Set(prev);
      if (expanded) {
        next.add(className);
      } else {
        next.delete(className);
      }
      return next;
    });
  }, []);

  const iModelsRecord = React.useMemo<Record<string, IModelSource>>(
    () => (activeIModel ? { [activeIModel.id]: activeIModel } : {}),
    [activeIModel],
  );

  const currentEntry = stack.at(-1);
  const drilledElement = React.useMemo(() => {
    if (!currentEntry) {
      return undefined;
    }
    return selectedElements.find((e) => e.id === currentEntry.elementId) ?? resolveElement(currentEntry.elementId);
  }, [currentEntry, selectedElements, resolveElement]);

  const activeElements = React.useMemo(
    () => (drilledElement ? [drilledElement] : selectedElements),
    [drilledElement, selectedElements],
  );
  const singleElement = activeElements.length === 1 ? activeElements[0] : undefined;

  const allCategories = React.useMemo(
    () => mergeElementCategories(activeElements, iModelsRecord),
    [activeElements, iModelsRecord],
  );
  const filteredCategories = React.useMemo(
    () => filterMergedCategories(allCategories, searchQuery, hideEmpty),
    [allCategories, searchQuery, hideEmpty],
  );
  const totalMatches = React.useMemo(
    () => filteredCategories.reduce((sum, cat) => sum + countCategoryProperties(cat), 0),
    [filteredCategories],
  );

  const announce = React.useCallback((message: string) => {
    setLiveMessage("");
    window.requestAnimationFrame(() => setLiveMessage(message));
  }, []);

  const scrollBodyTop = React.useCallback(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, []);

  const pushOrFetch = React.useCallback(
    (elementId: string, entry: StackEntry, messageFn: (label: string) => string) => {
      const immediate = selectedElements.find((e) => e.id === elementId) ?? resolveElement(elementId);
      if (immediate) {
        navReqRef.current += 1;
        setLoadingTarget(false);
        setStack((prev) => [...prev, entry]);
        scrollBodyTop();
        announce(messageFn(immediate.label));
        return;
      }
      if (!onRequestElement) {
        return;
      }
      const reqId = ++navReqRef.current;
      setLoadingTarget(true);
      void (async () => {
        const fetched = await onRequestElement(elementId);
        if (navReqRef.current !== reqId) {
          return;
        }
        setLoadingTarget(false);
        if (!fetched) {
          return;
        }
        setStack((prev) => [...prev, entry]);
        scrollBodyTop();
        announce(messageFn(fetched.label));
      })();
    },
    [selectedElements, resolveElement, onRequestElement, scrollBodyTop, announce],
  );

  const handleNavigateTarget = React.useCallback(
    (targetElementId: string, viaLabel: string) => {
      pushOrFetch(
        targetElementId,
        { elementId: targetElementId, reason: "navigation", viaLabel },
        (label) => `Inspecting ${label} via ${viaLabel}`,
      );
    },
    [pushOrFetch],
  );

  const handleInspectSingle = React.useCallback(
    (elementId: string) => {
      setRosterOpen(false);
      if (selectedElements.length > 1) {
        onSelectSubset([elementId], "Single element");
      }
    },
    [selectedElements.length, onSelectSubset],
  );

  const previousFrameLabel = React.useMemo(() => {
    if (stack.length === 0) {
      return subsetBanner?.label;
    }
    if (stack.length === 1) {
      return selectedElements.length === 1 ? selectedElements[0].label : `${selectedElements.length} elements`;
    }
    const prevId = stack[stack.length - 2].elementId;
    const prevEl = selectedElements.find((e) => e.id === prevId) ?? resolveElement(prevId);
    return prevEl?.label ?? "Previous";
  }, [stack, subsetBanner?.label, selectedElements, resolveElement]);

  const reasonLabel = currentEntry
    ? currentEntry.reason === "ancestor"
      ? "Hierarchy"
      : currentEntry.viaLabel
        ? `via ${currentEntry.viaLabel}`
        : "Reference"
    : subsetBanner?.reason;

  const showReturnBar = stack.length > 0 || subsetBanner !== undefined;
  const hasSearch = searchQuery.trim().length > 0;
  const hasSwitcher = imodelOptions.length > 1;
  const showMultiHeader = selectedElements.length > 1 && stack.length === 0;

  return (
    <section className="pi5-root" aria-label="Properties panel">
      <span className="pi5-sr-only" role="status" aria-live="polite">
        {liveMessage}
      </span>

      {/* Top iModel Context Switcher (stays mounted across loading/error/over-limit so users can always switch iModels!) */}
      {activeIModel ? (
        <IModelContextSwitcher options={imodelOptions} activeKey={activeIModel.id} onSelectIModel={onSelectIModel} />
      ) : null}

      {imodelOptions.length === 0 ? (
        <div className="pi5-state">
          <Typography variant="body-sm" className="pi5-muted">
            Select something in the viewport to see its properties.
          </Typography>
        </div>
      ) : loading || loadingTarget ? (
        <div className="pi5-loading" role="status" aria-label="Loading element properties">
          <Skeleton variant="text" width="48%" height={20} />
          <Skeleton variant="text" width="70%" height={16} />
          <Skeleton variant="rounded" width="100%" height={32} />
          <Skeleton variant="text" width="100%" height={24} />
          <Skeleton variant="text" width="100%" height={24} />
          <Skeleton variant="text" width="100%" height={24} />
        </div>
      ) : overLimit ? (
        <div className="pi5-state">
          <Typography variant="body-md">{overLimit.count} elements selected in this iModel</Typography>
          <Typography variant="body-sm" className="pi5-muted">
            Showing properties for more than {overLimit.limit} elements is disabled.
          </Typography>
          {overLimit.onInspectSample ? (
            <Button variant="outlined" onClick={overLimit.onInspectSample}>
              Inspect first element
            </Button>
          ) : null}
        </div>
      ) : error ? (
        <div className="pi5-state">
          <Typography variant="body-md">{error.message}</Typography>
          {error.detail ? (
            <Typography variant="body-sm" className="pi5-muted">
              {error.detail}
            </Typography>
          ) : null}
          {error.onRetry ? (
            <Button variant="outlined" onClick={error.onRetry}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : selectedElements.length === 0 ? (
        <div className="pi5-state">
          <Typography variant="body-sm" className="pi5-muted">
            Select something in the viewport to see its properties.
          </Typography>
        </div>
      ) : (
        <>
          {showReturnBar ? (
            <div className="pi5-return-bar">
              <Button
                variant="text"
                color="primary"
                size="small"
                className="pi7-return-btn"
                startIcon={<Icon href={svgArrowLeft} />}
                onClick={() => {
                  navReqRef.current += 1;
                  setLoadingTarget(false);
                  if (stack.length > 0) {
                    setStack((prev) => prev.slice(0, -1));
                    scrollBodyTop();
                  } else {
                    subsetBanner?.onClear();
                  }
                }}
              >
                <span className="pi5-truncate">{previousFrameLabel ?? "Back"}</span>
              </Button>
              <div className="pi5-return-meta">
                {reasonLabel ? (
                  <Typography variant="caption-md" className="pi5-tertiary" render={<span />}>
                    {reasonLabel}
                  </Typography>
                ) : null}
                {stack.length >= 2 || (stack.length >= 1 && subsetBanner !== undefined) ? (
                  <Button
                    variant="text"
                    size="small"
                    onClick={() => {
                      navReqRef.current += 1;
                      setLoadingTarget(false);
                      setStack([]);
                      subsetBanner?.onClear();
                    }}
                  >
                    All
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          <header className="pi5-header">
            {showMultiHeader ? (
              <div className="pi7-active-imodel-bar">
                <Typography variant="subtitle-sm" render={<h2 />} className="pi5-sr-only">
                  {selectedElements.length} elements{activeIModel ? ` — ${activeIModel.name}` : ""}
                </Typography>
                <Popover
                  open={rosterOpen}
                  setOpen={setRosterOpen}
                  placement="bottom-start"
                  content={
                    <div className="pi7-roster-popover" aria-label="Selected elements in active iModel">
                      {activeIModel ? (
                        <div className="pi7-roster-head">
                          <span
                            className="pi7-roster-head-name"
                            title={`${activeIModel.role === "linked" ? "Linked" : "Primary"} iModel: ${activeIModel.name}`}
                          >
                            <span className="pi7-switcher-icon" aria-hidden="true">
                              <Icon href={svgIModel} />
                            </span>
                            <Typography variant="subtitle-sm" className="pi5-truncate" render={<span />}>
                              {activeIModel.name}
                            </Typography>
                          </span>
                          <IModelRoleBadge isLinked={activeIModel.role === "linked"} />
                        </div>
                      ) : null}

                      <div className="pi7-roster-tree-wrap">
                        <Tree.Root
                          className="pi7-roster-tree"
                          aria-label={
                            activeIModel
                              ? `Selected elements in ${activeIModel.name} grouped by class`
                              : "Selected elements grouped by class"
                          }
                        >
                          {rosterClassGroups.flatMap(({ className, elements }, clsIdx) => {
                            const isExpanded = expandedRosterClasses.has(className);
                            const nodes: React.ReactElement[] = [
                              <Tree.Item
                                key={className}
                                className="pi7-roster-tree-item"
                                aria-level={1}
                                aria-posinset={clsIdx + 1}
                                aria-setsize={rosterClassGroups.length}
                                icon={svgCategory}
                                expanded={isExpanded}
                                onExpandedChange={(next) => setRosterClassExpanded(className, next)}
                                label={
                                  <span className="pi7-roster-class-label" title={`${className} (${elements.length})`}>
                                    <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
                                      {className}
                                    </Typography>
                                    <Badge
                                      variant="inline"
                                      size="small"
                                      color="secondary"
                                      type="outlined"
                                      badgeContent={elements.length}
                                    />
                                  </span>
                                }
                              />,
                            ];

                            if (isExpanded) {
                              elements.forEach((el, elIdx) => {
                                nodes.push(
                                  <Tree.Item
                                    key={el.id}
                                    className="pi7-roster-tree-item"
                                    aria-level={2}
                                    aria-posinset={elIdx + 1}
                                    aria-setsize={elements.length}
                                    selected={false}
                                    onSelectedChange={() => handleInspectSingle(el.id)}
                                    label={
                                      <span
                                        className="pi7-roster-element-label"
                                        title={`Inspect ${el.label} (${el.className})`}
                                      >
                                        <Typography variant="body-sm" className="pi5-truncate" render={<span />}>
                                          {el.label}
                                        </Typography>
                                      </span>
                                    }
                                  />,
                                );
                              });
                            }

                            return nodes;
                          })}
                        </Tree.Root>
                      </div>
                    </div>
                  }
                >
                  <Button
                    variant="outlined"
                    size="small"
                    className="pi7-roster-trigger-btn"
                    endIcon={<Icon href={rosterOpen ? svgChevronUp : svgChevronDown} />}
                    aria-expanded={rosterOpen}
                    aria-haspopup="dialog"
                    aria-label={
                      activeIModel
                        ? `${selectedElements.length} elements in ${activeIModel.name} (${activeIModel.role === "linked" ? "Linked" : "Primary"} iModel) — view elements`
                        : `${selectedElements.length} elements — view elements`
                    }
                    title="View and jump to individual selected elements in this iModel"
                  >
                    <Typography variant="subtitle-sm" className="pi5-truncate" render={<span />}>
                      {selectedElements.length} elements
                    </Typography>
                  </Button>
                </Popover>

                {/* Show iModel provenance strip here when switcher isn't displayed (1 iModel selected) */}
                {!hasSwitcher && activeIModel ? <ActiveIModelProvenance iModel={activeIModel} /> : null}
              </div>
            ) : singleElement ? (
              <div className="pi5-identity-top">
                <div className="pi5-identity-title-group">
                  <Typography
                    variant="subtitle-sm"
                    className="pi5-title pi5-truncate"
                    render={<h2 />}
                    title={singleElement.label}
                  >
                    {singleElement.label}
                  </Typography>
                  <div className="pi5-identity-sub">
                    <Typography variant="caption-md" color="textSecondary" render={<span />}>
                      {singleElement.className}
                    </Typography>
                    {!hasSwitcher && activeIModel ? <ActiveIModelProvenance iModel={activeIModel} /> : null}
                  </div>
                </div>
                <div className="pi5-header-actions">
                  <CopyButton
                    value={singleElement.code}
                    label="element identifier"
                    onCopied={announce}
                    className="pi3-copy-btn--always-subtle"
                  />
                  {onLocateElement ? (
                    <IconButton
                      size="small"
                      variant="icon"
                      label={`Locate ${singleElement.label} in viewport`}
                      onClick={() => onLocateElement(singleElement.id)}
                    >
                      <Icon href={svgObjectZoomTo} />
                    </IconButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </header>

          <div className="pi5-utility-bar">
            <TextField
              size="small"
              className="pi5-search-input"
              placeholder="Search properties…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              slotProps={{
                htmlInput: { "aria-label": "Search properties" },
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      <Icon href={svgSearch} />
                    </InputAdornment>
                  ),
                  endAdornment: searchQuery ? (
                    <InputAdornment position="end">
                      <Typography variant="caption-md" className="pi5-search-count" render={<span />}>
                        {totalMatches}
                      </Typography>
                      <IconButton size="small" variant="icon" label="Clear search" onClick={() => setSearchQuery("")}>
                        <Icon href={svgDismiss} />
                      </IconButton>
                    </InputAdornment>
                  ) : undefined,
                },
              }}
            />

            <ToggleButton
              size="small"
              value="hide-empty"
              selected={hideEmpty}
              onChange={() => setHideEmpty((prev) => !prev)}
              label="Hide empty properties"
            >
              <Icon href={hideEmpty ? svgVisibilityHide : svgVisibilityShow} />
            </ToggleButton>

            <DropdownMenu.Provider placement="bottom-end">
              <DropdownMenu.Button
                render={
                  <IconButton size="small" variant="icon" label="More options">
                    <Icon href={svgMoreHorizontal} />
                  </IconButton>
                }
              />
              <DropdownMenu.Content>
                <DropdownMenu.Item
                  label="Expand all categories"
                  icon={svgRowsExpandAll}
                  onClick={() => setCollapsedIds(new Set())}
                />
                <DropdownMenu.Item
                  label="Collapse all categories"
                  icon={svgRowsCollapseAll}
                  onClick={() => setCollapsedIds(new Set(filteredCategories.map((c) => c.id)))}
                />
              </DropdownMenu.Content>
            </DropdownMenu.Provider>
          </div>

          <div className="pi5-body" ref={bodyRef}>
            {filteredCategories.length === 0 ? (
              <div className="pi5-state">
                <Typography variant="body-sm" className="pi5-muted">
                  {hasSearch ? `No properties match "${searchQuery.trim()}".` : "All properties are empty."}
                </Typography>
                {hasSearch ? (
                  <Button variant="outlined" onClick={() => setSearchQuery("")}>
                    Clear search
                  </Button>
                ) : null}
              </div>
            ) : (
              filteredCategories.map((cat) => {
                const expanded = hasSearch || !collapsedIds.has(cat.id);
                return (
                  <Accordion
                    key={cat.id}
                    expanded={expanded}
                    onChange={(_e, isExpanded) => {
                      setCollapsedIds((prev) => {
                        const next = new Set(prev);
                        if (isExpanded) {
                          next.delete(cat.id);
                        } else {
                          next.add(cat.id);
                        }
                        return next;
                      });
                    }}
                    className="pi5-accordion"
                  >
                    <AccordionSummary markerPlacement="end" className="pi5-accordion-summary">
                      <Typography variant="body-md" className="pi5-accordion-title pi5-truncate">
                        <HighlightText text={cat.label} query={searchQuery} />
                      </Typography>
                    </AccordionSummary>
                    <AccordionDetails className="pi5-accordion-details">
                      <ProvenanceCategoryContent
                        category={cat}
                        query={searchQuery}
                        hideEmpty={hideEmpty}
                        iModels={iModelsRecord}
                        isCrossIModel={false}
                        onNavigateTarget={handleNavigateTarget}
                        onInspectElement={handleInspectSingle}
                        onScopeToIModel={onSelectIModel}
                        onSelectSubset={onSelectSubset}
                        onCopied={announce}
                      />
                    </AccordionDetails>
                  </Accordion>
                );
              })
            )}
          </div>
        </>
      )}
    </section>
  );
}
