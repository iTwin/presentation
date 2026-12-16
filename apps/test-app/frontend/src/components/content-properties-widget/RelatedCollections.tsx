/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { HighlightedText } from "@itwin/components-react";
import { IModelApp } from "@itwin/core-frontend";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Badge,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Link,
  List,
  ListItem,
  ListItemButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { svgDismiss } from "@stratakit/icons/dismiss";
import { svgSearch } from "@stratakit/icons/search";
import { svgWindowPopout } from "@stratakit/icons/window-popout";
import { Icon } from "@stratakit/mui";
import { BisCoreInstanceIcon, InstanceTooltipContent } from "./BisCoreIcons";

import type {
  RelatedElementGroup,
  RelatedElementItem,
  RelatedElementsData,
  RelatedElementSearchHit,
  RelatedLinkItem,
  RelatedLinksCollection,
  RelatedLinksPage,
} from "@itwin/presentation-content";
import type { InstanceKey } from "@itwin/presentation-shared";

const LINKS_DIALOG_PAGE_SIZE = 20;
const GROUP_PAGE_SIZE = 10;
const AUTO_EXPAND_MAX_GROUPS = 4;
const TOOLBAR_MIN_GROUPS = 6;
const SEARCH_ELEMENT_LIMIT = 25;

interface GroupLoadState {
  items: RelatedElementItem[];
  loading: boolean;
  error?: unknown;
}

/** Searchable, collapsible directory of related element groups using native StrataKit MUI controls. */
export function RelationshipsPanel(props: {
  data: RelatedElementsData;
  onNavigate: (key: InstanceKey, roleLabel: string) => void;
  /** Renders the search input inside a `.StrataKitPropertiesWidget-toolbar` matching the Properties tab. */
  toolbarSearch?: boolean;
  /** External signal from a parent toolbar to expand or collapse all relationship groups. */
  expandCollapseSignal?: { action: "expand" | "collapse"; version: number };
}) {
  const { data, onNavigate, toolbarSearch, expandCollapseSignal } = props;
  const { groups, linksCollection, loadGroupPage, searchElements } = data;
  const panelId = useId();
  const totalGroups = groups.length + (linksCollection ? 1 : 0);
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [scopedGroupKey, setScopedGroupKey] = useState<string>();
  const [sortBy, setSortBy] = useState<"name" | "count">("name");
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() =>
    totalGroups <= AUTO_EXPAND_MAX_GROUPS ? new Set(groups.map((g) => g.key)) : new Set(),
  );
  const [linksExpanded, setLinksExpanded] = useState(totalGroups <= AUTO_EXPAND_MAX_GROUPS);
  const [groupStates, setGroupStates] = useState<Readonly<Record<string, GroupLoadState | undefined>>>({});
  const [searchResult, setSearchResult] = useState<{
    query: string;
    scopedKey?: string;
    items: RelatedElementSearchHit[];
    hasMore: boolean;
    linkItems: RelatedLinkItem[];
    linksHasMore: boolean;
    error?: unknown;
  }>();
  const [searchRetryToken, setSearchRetryToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const inFlightGroupsRef = useRef(new Set<string>());
  const searchRequestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lastSignalVersionRef = useRef<number>(expandCollapseSignal?.version ?? 0);
  useEffect(() => {
    if (!expandCollapseSignal || expandCollapseSignal.version === lastSignalVersionRef.current) {
      return;
    }
    lastSignalVersionRef.current = expandCollapseSignal.version;
    if (expandCollapseSignal.action === "expand") {
      // oxlint-disable-next-line react/set-state-in-effect
      setExpandedKeys(new Set(groups.map((g) => g.key)));
      setLinksExpanded(true);
    } else {
      setExpandedKeys(new Set());
      setLinksExpanded(false);
    }
  }, [expandCollapseSignal, groups]);

  useEffect(() => {
    const trimmed = searchText.trim();
    if (!trimmed) {
      // oxlint-disable-next-line react/set-state-in-effect
      setDebouncedSearch("");
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 250);
    return () => clearTimeout(timer);
  }, [searchText]);

  const scopedGroup = useMemo(
    () => (scopedGroupKey ? groups.find((g) => g.key === scopedGroupKey) : undefined),
    [groups, scopedGroupKey],
  );

  const loadMoreForGroup = useCallback(
    async (group: RelatedElementGroup, currentItems: RelatedElementItem[]) => {
      if (inFlightGroupsRef.current.has(group.key)) {
        return;
      }
      inFlightGroupsRef.current.add(group.key);
      setGroupStates((prev) => ({ ...prev, [group.key]: { items: currentItems, loading: true, error: undefined } }));
      try {
        const page = await loadGroupPage(
          group,
          currentItems.length,
          Math.min(GROUP_PAGE_SIZE, group.count - currentItems.length),
        );
        if (!mountedRef.current) {
          return;
        }
        setGroupStates((prev) => ({
          ...prev,
          [group.key]: { items: [...currentItems, ...page], loading: false, error: undefined },
        }));
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        setGroupStates((prev) => ({ ...prev, [group.key]: { items: currentItems, loading: false, error } }));
      } finally {
        inFlightGroupsRef.current.delete(group.key);
      }
    },
    [loadGroupPage],
  );

  // Lazily fetch page 1 for any group that is expanded and not yet loaded.
  useEffect(() => {
    for (const group of groups) {
      if (!expandedKeys.has(group.key)) {
        continue;
      }
      const state = groupStates[group.key];
      if (!state && !inFlightGroupsRef.current.has(group.key)) {
        if (group.directItems.length === group.count) {
          // oxlint-disable-next-line react/set-state-in-effect
          setGroupStates((prev) => ({ ...prev, [group.key]: { items: group.directItems, loading: false } }));
        } else {
          void loadMoreForGroup(group, []);
        }
      }
    }
  }, [expandedKeys, groupStates, groups, loadMoreForGroup]);

  // Run consolidated debounced element search when a query is entered.
  useEffect(() => {
    if (!debouncedSearch) {
      return undefined;
    }
    let cancelled = false;
    const request = ++searchRequestRef.current;
    void searchElements(debouncedSearch, scopedGroup).then(
      (result) => {
        if (!cancelled && request === searchRequestRef.current) {
          setSearchResult({
            query: debouncedSearch,
            scopedKey: scopedGroup?.key,
            items: result.items,
            hasMore: result.hasMore,
            linkItems: result.linkItems,
            linksHasMore: result.linksHasMore,
          });
        }
      },
      (error: unknown) => {
        if (!cancelled && request === searchRequestRef.current) {
          setSearchResult({
            query: debouncedSearch,
            scopedKey: scopedGroup?.key,
            items: [],
            hasMore: false,
            linkItems: [],
            linksHasMore: false,
            error,
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, scopedGroup, searchElements, searchRetryToken]);

  const toggleGroup = useCallback((key: string, expanded: boolean) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (expanded) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }, []);

  const scopeToGroup = useCallback((key: string) => {
    setScopedGroupKey(key);
    setExpandedKeys((prev) => new Set(prev).add(key));
    searchInputRef.current?.focus();
  }, []);

  const sortedGroups = useMemo(() => {
    if (sortBy === "count") {
      return [...groups].sort(
        (lhs, rhs) =>
          rhs.count - lhs.count ||
          `${lhs.roleLabel} › ${lhs.targetClassLabel}`.localeCompare(`${rhs.roleLabel} › ${rhs.targetClassLabel}`),
      );
    }
    return groups;
  }, [groups, sortBy]);

  const trimmedSearch = searchText.trim();
  const matchingGroups = useMemo(() => {
    if (!trimmedSearch || scopedGroup) {
      return [];
    }
    const lower = trimmedSearch.toLowerCase();
    return sortedGroups.filter(
      (g) =>
        g.roleLabel.toLowerCase().includes(lower) ||
        g.targetClassLabel.toLowerCase().includes(lower) ||
        g.targetClassName.toLowerCase().includes(lower),
    );
  }, [scopedGroup, sortedGroups, trimmedSearch]);

  const isCurrentSearchResult =
    !!trimmedSearch && searchResult?.query === trimmedSearch && searchResult.scopedKey === scopedGroup?.key;
  const isSearchLoading = !!trimmedSearch && !isCurrentSearchResult;
  const elementHits = isCurrentSearchResult ? searchResult.items : [];
  const elementHasMore = isCurrentSearchResult ? searchResult.hasMore : false;
  const linkHits = isCurrentSearchResult ? searchResult.linkItems : [];
  const linksHasMore = isCurrentSearchResult ? searchResult.linksHasMore : false;
  const elementSearchError = isCurrentSearchResult ? searchResult.error : undefined;
  const linksGroupMatches =
    !!trimmedSearch &&
    !scopedGroup &&
    !!linksCollection &&
    linksCollection.label.toLowerCase().includes(trimmedSearch.toLowerCase());
  const matchingGroupCount = matchingGroups.length + (linksGroupMatches ? 1 : 0);
  const hasExpandedGroups = expandedKeys.size > 0 || (!!linksCollection && linksExpanded);

  const loadingLabel = IModelApp.localization.getLocalizedString("Sample:controls.notifications.loading", {
    defaultValue: "Loading...",
  });
  const clickToViewHint = IModelApp.localization.getLocalizedString("Sample:property-grid.click-to-view-properties", {
    defaultValue: "Click to view properties",
  });
  const searchPlaceholder = scopedGroup
    ? `Search in ${scopedGroup.roleLabel} › ${scopedGroup.targetClassLabel}...`
    : "Search classes, relationships, or elements...";

  const clearSearch = () => {
    setSearchText("");
    setDebouncedSearch("");
    setSearchResult(undefined);
    searchInputRef.current?.focus();
  };

  const renderLinksAccordion = (highlightQuery?: string) =>
    linksCollection ? (
      <Accordion
        expanded={linksExpanded}
        onChange={(_, expanded) => setLinksExpanded(expanded)}
        slotProps={{ transition: { unmountOnExit: true } }}
      >
        <AccordionSummary
          id={`${panelId}-links-summary`}
          aria-controls={`${panelId}-links-details`}
          markerPlacement="start"
        >
          <div className="ContentPropertiesWidget-related-summary">
            <BisCoreInstanceIcon instanceKey={{ className: "BisCore.UrlLink", id: "" }} />
            <span className="ContentPropertiesWidget-related-summary-text" title={linksCollection.label}>
              <Typography variant="subtitle-sm" render={<span />}>
                {renderHighlighted(linksCollection.label, highlightQuery)}
              </Typography>
            </span>
            <Badge
              variant="inline"
              size="small"
              type="muted"
              color="secondary"
              max={Number.MAX_SAFE_INTEGER}
              badgeContent={linksCollection.count.toLocaleString()}
              className="ContentPropertiesWidget-related-count"
            />
          </div>
        </AccordionSummary>
        <AccordionDetails>
          <LinksValue {...linksCollection} />
        </AccordionDetails>
      </Accordion>
    ) : null;

  const renderGroupAccordion = (group: RelatedElementGroup, index: number, highlightQuery?: string) => {
    const isExpanded = expandedKeys.has(group.key);
    const state = groupStates[group.key];
    const items = state?.items ?? [];
    const loading = state?.loading ?? (isExpanded && items.length === 0);
    return (
      <RelatedGroupAccordion
        key={group.key}
        idPrefix={`${panelId}-group-${index}`}
        group={group}
        expanded={isExpanded}
        items={items}
        loading={loading}
        error={state?.error}
        loadingLabel={loadingLabel}
        clickToViewHint={clickToViewHint}
        highlightQuery={highlightQuery}
        onToggle={toggleGroup}
        onNavigate={onNavigate}
        onLoadMore={() => void loadMoreForGroup(group, items)}
        onScopeGroup={!scopedGroup && group.count > GROUP_PAGE_SIZE ? scopeToGroup : undefined}
      />
    );
  };

  return (
    <div className="ContentPropertiesWidget-related-panel">
      {toolbarSearch ? (
        <div className="StrataKitPropertiesWidget-toolbar">
          <TextField
            type="search"
            size="small"
            className="StrataKitPropertiesWidget-filter"
            inputRef={searchInputRef}
            placeholder={searchPlaceholder}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                if (searchText) {
                  event.stopPropagation();
                  clearSearch();
                } else if (scopedGroupKey) {
                  event.stopPropagation();
                  setScopedGroupKey(undefined);
                  searchInputRef.current?.focus();
                }
              }
            }}
            slotProps={{
              htmlInput: {
                "aria-label": scopedGroup ? `Search in ${scopedGroup.targetClassLabel}` : "Search relationships",
              },
              input: {
                endAdornment: searchText ? (
                  <InputAdornment position="end">
                    <IconButton size="small" label="Clear search" onClick={clearSearch}>
                      <Icon href={svgDismiss} />
                    </IconButton>
                  </InputAdornment>
                ) : undefined,
              },
            }}
          />
        </div>
      ) : (
        <TextField
          className="ContentPropertiesWidget-search"
          size="small"
          fullWidth
          inputRef={searchInputRef}
          placeholder={searchPlaceholder}
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              if (searchText) {
                event.stopPropagation();
                clearSearch();
              } else if (scopedGroupKey) {
                event.stopPropagation();
                setScopedGroupKey(undefined);
                searchInputRef.current?.focus();
              }
            }
          }}
          slotProps={{
            htmlInput: {
              "aria-label": scopedGroup ? `Search in ${scopedGroup.targetClassLabel}` : "Search relationships",
            },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <Icon href={svgSearch} />
                </InputAdornment>
              ),
              endAdornment: searchText ? (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    className="ContentPropertiesWidget-search-action"
                    label="Clear search"
                    onClick={clearSearch}
                  >
                    <Icon href={svgDismiss} />
                  </IconButton>
                </InputAdornment>
              ) : undefined,
            },
          }}
        />
      )}
      {scopedGroup ? (
        <div className="ContentPropertiesWidget-related-scope">
          <Chip
            size="small"
            label={`${scopedGroup.roleLabel} › ${scopedGroup.targetClassLabel}`}
            deleteLabel="Clear group filter"
            onDelete={() => {
              setScopedGroupKey(undefined);
              searchInputRef.current?.focus();
            }}
          />
        </div>
      ) : null}
      {!trimmedSearch && !scopedGroup && totalGroups >= TOOLBAR_MIN_GROUPS ? (
        <div className="ContentPropertiesWidget-related-toolbar">
          <Typography variant="caption-md" color="textSecondary" render={<span />}>
            {`${totalGroups} groups`}
          </Typography>
          <div className="ContentPropertiesWidget-related-toolbar-actions">
            {hasExpandedGroups ? (
              <Button
                size="small"
                variant="text"
                onClick={() => {
                  setExpandedKeys(new Set());
                  setLinksExpanded(false);
                }}
              >
                Collapse all
              </Button>
            ) : null}
            <Button
              size="small"
              variant="text"
              aria-label={
                sortBy === "name" ? "Sort: A–Z, switch to sort by count" : "Sort: Count, switch to sort alphabetically"
              }
              onClick={() => setSortBy((current) => (current === "name" ? "count" : "name"))}
            >
              {sortBy === "name" ? "Sort: A–Z" : "Sort: Count"}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="ContentPropertiesWidget-related-scroll">
        {trimmedSearch ? (
          <>
            {!scopedGroup && matchingGroupCount > 0 ? (
              <div className="ContentPropertiesWidget-related-section">
                <Typography
                  variant="caption-lg"
                  color="textSecondary"
                  className="ContentPropertiesWidget-related-section-title"
                >
                  {`Matching groups (${matchingGroupCount})`}
                </Typography>
                {matchingGroups.map((group, index) => renderGroupAccordion(group, index, trimmedSearch))}
                {linksGroupMatches ? renderLinksAccordion(trimmedSearch) : null}
              </div>
            ) : null}
            {groups.length > 0 ||
            isSearchLoading ||
            elementSearchError !== undefined ||
            (matchingGroupCount === 0 && linkHits.length === 0) ? (
              <div className="ContentPropertiesWidget-related-section">
                {groups.length > 0 || isSearchLoading || elementSearchError !== undefined ? (
                  <Typography
                    variant="caption-lg"
                    color="textSecondary"
                    role="status"
                    aria-live="polite"
                    className="ContentPropertiesWidget-related-section-title"
                  >
                    {isSearchLoading || elementSearchError !== undefined
                      ? groups.length > 0
                        ? "Matching elements"
                        : "Matching links"
                      : `Matching elements (${elementHasMore ? `${elementHits.length}+` : elementHits.length})`}
                  </Typography>
                ) : null}
                {isSearchLoading ? (
                  <div className="ContentPropertiesWidget-related-status">
                    <CircularProgress size={16} aria-label="Searching related elements" />
                    <Typography variant="caption-md" color="textSecondary" render={<span />}>
                      Searching...
                    </Typography>
                  </div>
                ) : elementSearchError !== undefined ? (
                  <div className="ContentPropertiesWidget-related-status">
                    <Typography variant="body-sm" role="alert" color="error">
                      {getErrorMessage(elementSearchError)}
                    </Typography>
                    <Button
                      size="small"
                      onClick={() => {
                        setSearchResult(undefined);
                        setSearchRetryToken((t) => t + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                ) : elementHits.length > 0 ? (
                  <>
                    <List disablePadding className="ContentPropertiesWidget-related-items">
                      {elementHits.map((hit) => (
                        <ListItem disablePadding key={`${hit.roleLabel}:${hit.key.className}:${hit.key.id}`}>
                          <Tooltip
                            describeChild
                            title={
                              <InstanceTooltipContent
                                relationship={hit.roleLabel}
                                icon={<BisCoreInstanceIcon instanceKey={hit.key} />}
                                label={hit.label}
                                classLabel={hit.targetClassLabel}
                                hint={clickToViewHint}
                              />
                            }
                          >
                            <ListItemButton
                              className="ContentPropertiesWidget-related-item ContentPropertiesWidget-related-search-hit"
                              onClick={() => onNavigate(hit.key, hit.roleLabel)}
                            >
                              <BisCoreInstanceIcon instanceKey={hit.key} />
                              <span className="ContentPropertiesWidget-related-hit-text">
                                <Typography variant="body-sm" noWrap render={<span />}>
                                  {renderHighlighted(hit.label, trimmedSearch)}
                                </Typography>
                                <Typography variant="caption-md" color="textSecondary" noWrap render={<span />}>
                                  {`${hit.roleLabel} › ${hit.targetClassLabel}`}
                                </Typography>
                              </span>
                            </ListItemButton>
                          </Tooltip>
                        </ListItem>
                      ))}
                    </List>
                    {elementHasMore ? (
                      <Typography
                        variant="caption-md"
                        color="textSecondary"
                        className="ContentPropertiesWidget-related-truncated"
                      >
                        {`Showing first ${SEARCH_ELEMENT_LIMIT} matching elements. Refine search to narrow results.`}
                      </Typography>
                    ) : null}
                  </>
                ) : matchingGroupCount === 0 && linkHits.length === 0 ? (
                  <Stack className="ContentPropertiesWidget-related-empty">
                    <Typography variant="body-sm" color="textSecondary">
                      No relationships matching &ldquo;{trimmedSearch}&rdquo;
                    </Typography>
                    <Button size="small" onClick={clearSearch}>
                      Clear search
                    </Button>
                  </Stack>
                ) : groups.length > 0 ? (
                  <Typography
                    variant="caption-md"
                    color="textSecondary"
                    className="ContentPropertiesWidget-related-truncated"
                  >
                    No element names matching &ldquo;{trimmedSearch}&rdquo;
                  </Typography>
                ) : null}
              </div>
            ) : null}
            {!isSearchLoading && elementSearchError === undefined && linkHits.length > 0 ? (
              <div className="ContentPropertiesWidget-related-section">
                <Typography
                  variant="caption-lg"
                  color="textSecondary"
                  className="ContentPropertiesWidget-related-section-title"
                >
                  {`Matching links (${linksHasMore ? `${linkHits.length}+` : linkHits.length})`}
                </Typography>
                <ul className="ContentPropertiesWidget-related-list" aria-label={linksCollection?.label ?? "Links"}>
                  {linkHits.map((item) => (
                    <li key={item.key.id}>
                      <LinkItem item={item} highlightQuery={trimmedSearch} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : scopedGroup ? (
          renderGroupAccordion(scopedGroup, 0)
        ) : (
          <>
            {sortedGroups.map((group, index) => renderGroupAccordion(group, index))}
            {renderLinksAccordion()}
          </>
        )}
      </div>
    </div>
  );
}

function RelatedGroupAccordion(props: {
  idPrefix: string;
  group: RelatedElementGroup;
  expanded: boolean;
  items: RelatedElementItem[];
  loading: boolean;
  error?: unknown;
  loadingLabel: string;
  clickToViewHint: string;
  highlightQuery?: string;
  onToggle: (key: string, expanded: boolean) => void;
  onNavigate: (key: InstanceKey, roleLabel: string) => void;
  onLoadMore: () => void;
  onScopeGroup?: (key: string) => void;
}) {
  const {
    idPrefix,
    group,
    expanded,
    items,
    loading,
    error,
    loadingLabel,
    clickToViewHint,
    highlightQuery,
    onToggle,
    onNavigate,
    onLoadMore,
    onScopeGroup,
  } = props;
  const summaryId = `${idPrefix}-summary`;
  const detailsId = `${idPrefix}-details`;
  const hasMore = items.length < group.count;

  return (
    <Accordion
      expanded={expanded}
      onChange={(_, isExpanded) => onToggle(group.key, isExpanded)}
      slotProps={{ transition: { unmountOnExit: true } }}
    >
      <AccordionSummary id={summaryId} aria-controls={detailsId} markerPlacement="start">
        <div className="ContentPropertiesWidget-related-summary">
          <BisCoreInstanceIcon instanceKey={{ className: group.targetClassName, id: "" }} />
          <span
            className="ContentPropertiesWidget-related-summary-text"
            title={`${group.roleLabel} › ${group.targetClassLabel}`}
          >
            <Typography variant="body-sm" color="textSecondary" render={<span />}>
              {renderHighlighted(group.roleLabel, highlightQuery)}
              {" › "}
            </Typography>
            <Typography variant="subtitle-sm" render={<span />}>
              {renderHighlighted(group.targetClassLabel, highlightQuery)}
            </Typography>
          </span>
          <Badge
            variant="inline"
            size="small"
            type="muted"
            color="secondary"
            max={Number.MAX_SAFE_INTEGER}
            badgeContent={group.count.toLocaleString()}
            className="ContentPropertiesWidget-related-count"
          />
        </div>
      </AccordionSummary>
      <AccordionDetails className="ContentPropertiesWidget-related-details">
        {items.length > 0 ? (
          <List disablePadding className="ContentPropertiesWidget-related-items">
            {items.map((item) => (
              <ListItem disablePadding key={`${item.key.className}:${item.key.id}`}>
                <Tooltip
                  describeChild
                  title={
                    <InstanceTooltipContent
                      icon={<BisCoreInstanceIcon instanceKey={item.key} />}
                      label={item.label}
                      classLabel={item.classLabel}
                      hint={clickToViewHint}
                    />
                  }
                >
                  <ListItemButton
                    className="ContentPropertiesWidget-related-item"
                    onClick={() => onNavigate(item.key, group.roleLabel)}
                  >
                    <BisCoreInstanceIcon instanceKey={item.key} />
                    <Typography
                      variant="body-sm"
                      noWrap
                      className="ContentPropertiesWidget-related-item-label"
                      render={<span />}
                    >
                      {item.label}
                    </Typography>
                  </ListItemButton>
                </Tooltip>
              </ListItem>
            ))}
          </List>
        ) : null}
        {loading && items.length === 0 ? (
          <div className="ContentPropertiesWidget-related-status">
            <CircularProgress size={16} aria-label={loadingLabel} />
            <Typography variant="caption-md" color="textSecondary" render={<span />}>
              {loadingLabel}
            </Typography>
          </div>
        ) : null}
        {error !== undefined ? (
          <div className="ContentPropertiesWidget-related-status">
            <Typography variant="caption-md" role="alert" color="error" render={<span />}>
              {getErrorMessage(error)}
            </Typography>
            <Button size="small" onClick={onLoadMore}>
              Retry
            </Button>
          </div>
        ) : null}
        {hasMore && !(loading && items.length === 0) ? (
          <div className="ContentPropertiesWidget-related-footer">
            <Typography variant="caption-md" color="textSecondary" render={<span />}>
              {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-progress", {
                loaded: items.length,
                count: group.count,
                defaultValue: `${items.length} of ${group.count}`,
              })}
            </Typography>
            <div className="ContentPropertiesWidget-related-footer-actions">
              <Button size="small" variant="outlined" disabled={loading} onClick={onLoadMore}>
                {loading
                  ? loadingLabel
                  : IModelApp.localization.getLocalizedString("Sample:property-grid.collection-load-more", {
                      defaultValue: "Load more",
                    })}
              </Button>
              {onScopeGroup ? (
                <Button size="small" variant="text" onClick={() => onScopeGroup(group.key)}>
                  Search group
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </AccordionDetails>
    </Accordion>
  );
}

function LinksValue({ label, preview, loadPage }: RelatedLinksCollection) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState({ value: "" });
  const [page, setPage] = useState<RelatedLinksPage>();
  const [isPageLoading, setIsPageLoading] = useState(false);
  const [pageError, setPageError] = useState<unknown>();
  const [retryToken, setRetryToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pageRequest = useRef(0);

  const closeDialog = () => {
    setIsOpen(false);
    setSearch("");
    setDebouncedSearch({ value: "" });
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch({ value: search }), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    let cancelled = false;
    const request = ++pageRequest.current;
    // oxlint-disable-next-line react/set-state-in-effect
    setPage(undefined);
    // oxlint-disable-next-line react/set-state-in-effect
    setIsPageLoading(true);
    // oxlint-disable-next-line react/set-state-in-effect
    setPageError(undefined);
    void loadPage({ pageSize: LINKS_DIALOG_PAGE_SIZE, search: debouncedSearch.value }).then(
      (result) => {
        if (!cancelled && request === pageRequest.current) {
          setPage(result);
          setIsPageLoading(false);
        }
      },
      (reason: unknown) => {
        if (!cancelled && request === pageRequest.current) {
          setPageError(reason);
          setIsPageLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, isOpen, loadPage, retryToken]);

  const loadMore = async () => {
    if (!page?.hasMore || !page.items.length) {
      return;
    }
    const request = pageRequest.current;
    setIsPageLoading(true);
    setPageError(undefined);
    try {
      const result = await loadPage({
        pageSize: LINKS_DIALOG_PAGE_SIZE,
        search: debouncedSearch.value,
        afterId: page.items.at(-1)!.key.id,
      });
      if (request === pageRequest.current) {
        setPage((previous) =>
          previous ? { items: [...previous.items, ...result.items], hasMore: result.hasMore } : result,
        );
      }
    } catch (reason) {
      if (request === pageRequest.current) {
        setPageError(reason);
      }
    } finally {
      if (request === pageRequest.current) {
        setIsPageLoading(false);
      }
    }
  };

  const isSearchPending = search !== debouncedSearch.value;
  const pageItems = isSearchPending ? [] : (page?.items ?? []);
  const hasMore = !isSearchPending && page?.hasMore;
  const isDialogLoading = isPageLoading || isSearchPending;

  return (
    <Stack direction="row" className="ContentPropertiesWidget-related-value">
      <LinkItem item={preview.items[0]} />
      {preview.hasMore ? (
        <Link
          render={<button type="button" />}
          variant="body-sm"
          className="ContentPropertiesWidget-related-view-all"
          aria-haspopup="dialog"
          onClick={() => setIsOpen(true)}
        >
          {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-view-all", {
            defaultValue: "View all",
          })}
        </Link>
      ) : null}
      <Dialog open={isOpen} onClose={closeDialog} fullWidth maxWidth="sm" aria-labelledby="related-links-title">
        <DialogTitle id="related-links-title">{label}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            inputRef={searchInputRef}
            placeholder={`${IModelApp.localization.getLocalizedString("Sample:property-grid.collection-search", {
              defaultValue: "Search",
            })}...`}
            value={search}
            onChange={(event) => {
              ++pageRequest.current;
              setSearch(event.target.value);
              setPage(undefined);
              setPageError(undefined);
            }}
            slotProps={{
              htmlInput: {
                "aria-label": IModelApp.localization.getLocalizedString("Sample:property-grid.collection-search", {
                  defaultValue: "Search",
                }),
              },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <Icon href={svgSearch} />
                  </InputAdornment>
                ),
                endAdornment: search ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      label="Clear search"
                      onClick={() => {
                        ++pageRequest.current;
                        setSearch("");
                        setPage(undefined);
                        setPageError(undefined);
                        searchInputRef.current?.focus();
                      }}
                    >
                      <Icon href={svgDismiss} />
                    </IconButton>
                  </InputAdornment>
                ) : undefined,
              },
            }}
          />
          {pageError !== undefined ? (
            <Stack direction="row" sx={{ alignItems: "center", gap: "var(--stratakit-space-100)", mt: 1 }}>
              <Typography variant="body-sm" role="alert" color="error">
                {getErrorMessage(pageError)}
              </Typography>
              <Button size="small" onClick={() => setRetryToken((t) => t + 1)}>
                Retry
              </Button>
            </Stack>
          ) : null}
          {!isDialogLoading && !pageError && !pageItems.length ? (
            <Typography
              variant="body-sm"
              color="textSecondary"
              role="status"
              className="ContentPropertiesWidget-related-results"
            >
              {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-no-results", {
                defaultValue: "No items found",
              })}
            </Typography>
          ) : null}
          {pageItems.length > 0 ? (
            <ul
              className="ContentPropertiesWidget-related-list ContentPropertiesWidget-related-results"
              aria-label={label}
            >
              {pageItems.map((item) => (
                <li key={item.key.id}>
                  <LinkItem item={item} highlightQuery={debouncedSearch.value.trim()} />
                </li>
              ))}
            </ul>
          ) : null}
          {isDialogLoading ? (
            <CircularProgress
              size={24}
              aria-label={IModelApp.localization.getLocalizedString("Sample:controls.notifications.loading", {
                defaultValue: "Loading...",
              })}
            />
          ) : null}
          {hasMore && !isDialogLoading ? (
            <Button size="small" variant="outlined" onClick={() => void loadMore()}>
              {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-load-more", {
                defaultValue: "Load more",
              })}
            </Button>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>
            {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-close", {
              defaultValue: "Close",
            })}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function LinkItem({ item, highlightQuery }: { item: RelatedLinkItem; highlightQuery?: string }) {
  const url = URL.canParse(item.url) ? new URL(item.url) : undefined;
  const label = item.label || item.url;
  const renderedLabel = renderHighlighted(label, highlightQuery);
  if (url && ["http:", "https:", "mailto:", "pw:"].includes(url.protocol)) {
    return (
      <Tooltip describeChild title={item.url}>
        <Link
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="ContentPropertiesWidget-url-link"
          onClick={(event) => event.stopPropagation()}
        >
          <Icon className="ContentPropertiesWidget-url-link-icon" href={svgWindowPopout} />
          <span className="ContentPropertiesWidget-url-link-label">{renderedLabel}</span>
        </Link>
      </Tooltip>
    );
  }
  return (
    <Typography variant="body-sm" title={item.url}>
      {renderedLabel}
    </Typography>
  );
}

function renderHighlighted(text: string, query?: string) {
  return query ? <HighlightedText text={text} searchText={query} /> : text;
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
