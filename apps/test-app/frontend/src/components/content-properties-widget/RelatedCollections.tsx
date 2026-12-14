/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { IModelApp } from "@itwin/core-frontend";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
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
import { BisCoreInstanceIcon, getInstanceClassLabel, InstanceTooltipContent } from "./BisCoreIcons";
import { getRelationshipLabel } from "./RelationshipLabels";

import type { IModelConnection } from "@itwin/core-frontend";
import type {
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";

const LINKS_DIALOG_PAGE_SIZE = 20;
const GROUP_PAGE_SIZE = 10;
const AUTO_EXPAND_MAX_GROUPS = 4;
const TOOLBAR_MIN_GROUPS = 6;
const SEARCH_ELEMENT_LIMIT = 25;
const labelFormatter = createDefaultValueFormatter();

interface RelatedItemData {
  key: InstanceKey;
  label: string;
  url: string;
}

interface CollectionPage {
  items: RelatedItemData[];
  hasMore: boolean;
}

interface LinksCollection {
  label: string;
  count: number;
  target: InstanceKey;
  imodelAccess: ECSqlQueryExecutor;
  labelFactory: IInstanceLabelSelectClauseFactory;
  preview: CollectionPage;
}

export interface DirectNavigationLink {
  key: InstanceKey;
  displayValue: string;
  roleLabel: string;
}

export interface RelatedElementItem {
  key: InstanceKey;
  label: string;
  classLabel: string;
}

export interface RelatedGroup {
  key: string;
  roleLabel: string;
  targetClassLabel: string;
  targetClassName: string;
  count: number;
  directItems: RelatedElementItem[];
  sources: RelatedSource[];
}

export interface RelatedSearchHit {
  key: InstanceKey;
  label: string;
  roleLabel: string;
  targetClassLabel: string;
}

export interface RelatedData {
  target: InstanceKey;
  groups: RelatedGroup[];
  linksCollection?: LinksCollection;
  totalCount: number;
  loadGroupPage: (group: RelatedGroup, offset: number, limit: number) => Promise<RelatedElementItem[]>;
  searchElements: (
    query: string,
    scopedGroup?: RelatedGroup,
  ) => Promise<{ items: RelatedSearchHit[]; hasMore: boolean; linkItems: RelatedItemData[]; linksHasMore: boolean }>;
}

/** Counts relationships without eagerly querying their target elements, returning groups and lazy query helpers. */
export async function loadRelatedData(props: {
  target: InstanceKey;
  imodel: IModelConnection;
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };
  linksLabel: string;
  labelFactory?: IInstanceLabelSelectClauseFactory;
  directLinks?: DirectNavigationLink[];
}): Promise<RelatedData> {
  const { target, imodel, imodelAccess, linksLabel, directLinks = [] } = props;
  const labelFactory = props.labelFactory ?? createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const emptyResult: RelatedData = {
    target,
    groups: [],
    totalCount: 0,
    loadGroupPage: async () => [],
    searchElements: async () => ({ items: [], hasMore: false, linkItems: [], linksHasMore: false }),
  };

  const [isElement, isModel] = await Promise.all([
    imodelAccess.classDerivesFrom(target.className, "BisCore.Element"),
    imodelAccess.classDerivesFrom(target.className, "BisCore.Model"),
  ]);
  if (!isElement && !isModel && directLinks.length === 0) {
    return emptyResult;
  }

  const schema = await imodel.getSchemaView();
  const applicableNavSpecs = (
    await Promise.all(
      REVERSE_NAV_SPECS.map(async (spec) =>
        schema.findClass(spec.ownerClassName) &&
        (await imodelAccess.classDerivesFrom(target.className, spec.targetClassName))
          ? spec
          : undefined,
      ),
    )
  ).filter((spec): spec is ReverseNavSpec => spec !== undefined);

  const [forward, backward, ...navSourceGroups] = await Promise.all([
    isElement ? countReferences(imodelAccess, target.id, true) : Promise.resolve([]),
    isElement ? countReferences(imodelAccess, target.id, false) : Promise.resolve([]),
    ...applicableNavSpecs.map(async (spec) => countReverseNavigations(imodelAccess, target.id, spec)),
  ]);

  const groupsMap = new Map<string, RelatedGroup>();
  const seenDirectLinks = new Set<string>();
  for (const link of directLinks) {
    const normalizedClass = normalizeFullClassName(link.key.className);
    const dedupeKey = `${link.roleLabel}\0${normalizedClass}\0${link.key.id}`;
    if (seenDirectLinks.has(dedupeKey)) {
      continue;
    }
    seenDirectLinks.add(dedupeKey);
    const targetClassLabel = await getInstanceClassLabel(imodelAccess, normalizedClass);
    const key = `${link.roleLabel}\0${targetClassLabel}`;
    const group = groupsMap.get(key) ?? {
      key,
      roleLabel: link.roleLabel,
      targetClassLabel,
      targetClassName: normalizedClass,
      count: 0,
      directItems: [],
      sources: [],
    };
    group.directItems.push({
      key: { id: link.key.id, className: normalizedClass },
      label: link.displayValue,
      classLabel: targetClassLabel,
    });
    group.count += 1;
    groupsMap.set(key, group);
  }

  let linkCount = 0;
  for (const source of [...forward, ...backward, ...navSourceGroups.flat()]) {
    if (source.kind === "reference" && source.isUrlLink) {
      linkCount += source.count;
      continue;
    }
    const relationship = schema.findClass(source.className);
    const forwardDirection = source.kind === "reference" ? source.forward : source.spec.forward;
    const roleLabel = getRelationshipLabel(relationship, forwardDirection, relationship?.label || source.className);
    const normalizedTargetClass = normalizeFullClassName(source.targetClassName);
    const targetClassLabel = await getInstanceClassLabel(imodelAccess, normalizedTargetClass);
    const key = `${roleLabel}\0${targetClassLabel}`;
    const group = groupsMap.get(key) ?? {
      key,
      roleLabel,
      targetClassLabel,
      targetClassName: normalizedTargetClass,
      count: 0,
      directItems: [],
      sources: [],
    };
    group.sources.push(source);
    group.count += source.count;
    groupsMap.set(key, group);
  }

  const labelClauses = new Map<string, Promise<string>>();
  const getLabelClause = async (baseClass: "BisCore.Element" | "BisCore.Model") => {
    let clause = labelClauses.get(baseClass);
    if (!clause) {
      clause = labelFactory.createSelectClause({ classAlias: "related", className: baseClass });
      labelClauses.set(baseClass, clause);
    }
    return clause;
  };

  const groups = [...groupsMap.values()].sort((lhs, rhs) =>
    `${lhs.roleLabel} › ${lhs.targetClassLabel}`.localeCompare(`${rhs.roleLabel} › ${rhs.targetClassLabel}`),
  );

  let totalCount = linkCount;
  for (const group of groups) {
    totalCount += group.count;
  }

  let linksCollection: LinksCollection | undefined;
  if (linkCount > 0) {
    const preview = await queryLinksPage({ target, imodelAccess, labelFactory, pageSize: 1, total: linkCount });
    if (!preview.items.length) {
      throw new Error("The element's links changed while loading its properties. Reload to refresh them.");
    }
    linksCollection = { label: linksLabel, count: linkCount, target, imodelAccess, labelFactory, preview };
  }

  const loadGroupPage = async (group: RelatedGroup, offset: number, limit: number): Promise<RelatedElementItem[]> => {
    const directCount = group.directItems.length;
    const directSlice = offset < directCount ? group.directItems.slice(offset, offset + limit) : [];
    const remaining = limit - directSlice.length;
    if (remaining <= 0 || group.sources.length === 0) {
      return directSlice;
    }
    const queried = await queryRelatedPage({
      imodelAccess,
      target,
      sources: group.sources,
      targetClassLabel: group.targetClassLabel,
      getLabelClause,
      offset: Math.max(0, offset - directCount),
      limit: remaining,
    });
    return [...directSlice, ...queried];
  };

  const searchElements = async (query: string, scopedGroup?: RelatedGroup) => {
    const [elementMatches, linkMatches] = await Promise.all([
      searchRelatedElements({
        imodelAccess,
        schema,
        target,
        groups: scopedGroup ? [scopedGroup] : groups,
        scoped: !!scopedGroup,
        getLabelClause,
        query,
        limit: SEARCH_ELEMENT_LIMIT,
      }),
      !scopedGroup && linksCollection
        ? queryLinksPage({ target, imodelAccess, labelFactory, pageSize: SEARCH_ELEMENT_LIMIT, search: query })
        : Promise.resolve({ items: [], hasMore: false }),
    ]);
    return {
      items: elementMatches.items,
      hasMore: elementMatches.hasMore,
      linkItems: linkMatches.items,
      linksHasMore: linkMatches.hasMore,
    };
  };

  return { target, groups, linksCollection, totalCount, loadGroupPage, searchElements };
}

interface GroupLoadState {
  items: RelatedElementItem[];
  loading: boolean;
  error?: unknown;
}

/** Searchable, collapsible directory of related element groups using native StrataKit MUI controls. */
export function RelationshipsPanel(props: {
  data: RelatedData;
  onNavigate: (key: InstanceKey, roleLabel: string) => void;
}) {
  const { data, onNavigate } = props;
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
    items: RelatedSearchHit[];
    hasMore: boolean;
    linkItems: RelatedItemData[];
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
    async (group: RelatedGroup, currentItems: RelatedElementItem[]) => {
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

  const renderLinksAccordion = () =>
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
                {linksCollection.label}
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

  const renderGroupAccordion = (group: RelatedGroup, index: number) => {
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
        onToggle={toggleGroup}
        onNavigate={onNavigate}
        onLoadMore={() => void loadMoreForGroup(group, items)}
        onScopeGroup={!scopedGroup && group.count > GROUP_PAGE_SIZE ? scopeToGroup : undefined}
      />
    );
  };

  return (
    <div className="ContentPropertiesWidget-related-panel">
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
                {matchingGroups.map((group, index) => renderGroupAccordion(group, index))}
                {linksGroupMatches ? renderLinksAccordion() : null}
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
                                  {hit.label}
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
                      <LinkItem item={item} />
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
  group: RelatedGroup;
  expanded: boolean;
  items: RelatedElementItem[];
  loading: boolean;
  error?: unknown;
  loadingLabel: string;
  clickToViewHint: string;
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
              {group.roleLabel}
              {" › "}
            </Typography>
            <Typography variant="subtitle-sm" render={<span />}>
              {group.targetClassLabel}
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

interface ReverseNavSpec {
  targetClassName: `${string}.${string}`;
  ownerClassName: `${string}.${string}`;
  relatedBaseClass: "BisCore.Element" | "BisCore.Model";
  propertyName: string;
  relationshipName: `${string}.${string}`;
  /** Direction traversed from the displayed instance to the owning instance (`true` when displayed instance is Source). */
  forward: boolean;
  excludeSelf?: boolean;
}

const REVERSE_NAV_SPECS: readonly ReverseNavSpec[] = [
  {
    targetClassName: "BisCore.ISubModeledElement",
    ownerClassName: "BisCore.Model",
    relatedBaseClass: "BisCore.Model",
    propertyName: "ModeledElement",
    relationshipName: "BisCore.ModelModelsElement",
    forward: false,
  },
  {
    targetClassName: "BisCore.Element",
    ownerClassName: "BisCore.Element",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Parent",
    relationshipName: "BisCore.ElementOwnsChildElements",
    forward: true,
    excludeSelf: true,
  },
  {
    targetClassName: "BisCore.TypeDefinitionElement",
    ownerClassName: "BisCore.GeometricElement3d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "TypeDefinition",
    relationshipName: "BisCore.GeometricElement3dHasTypeDefinition",
    forward: false,
  },
  {
    targetClassName: "BisCore.TypeDefinitionElement",
    ownerClassName: "BisCore.GeometricElement2d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "TypeDefinition",
    relationshipName: "BisCore.GeometricElement2dHasTypeDefinition",
    forward: false,
  },
  {
    targetClassName: "BisCore.PhysicalMaterial",
    ownerClassName: "BisCore.PhysicalElement",
    relatedBaseClass: "BisCore.Element",
    propertyName: "PhysicalMaterial",
    relationshipName: "BisCore.PhysicalElementIsOfPhysicalMaterial",
    forward: false,
  },
  {
    targetClassName: "BisCore.PhysicalMaterial",
    ownerClassName: "BisCore.PhysicalType",
    relatedBaseClass: "BisCore.Element",
    propertyName: "PhysicalMaterial",
    relationshipName: "BisCore.PhysicalTypeIsOfPhysicalMaterial",
    forward: false,
  },
  {
    targetClassName: "BisCore.SpatialCategory",
    ownerClassName: "BisCore.GeometricElement3d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Category",
    relationshipName: "BisCore.GeometricElement3dIsInCategory",
    forward: false,
  },
  {
    targetClassName: "BisCore.DrawingCategory",
    ownerClassName: "BisCore.GeometricElement2d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Category",
    relationshipName: "BisCore.GeometricElement2dIsInCategory",
    forward: false,
  },
  {
    targetClassName: "BisCore.Model",
    ownerClassName: "BisCore.Element",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Model",
    relationshipName: "BisCore.ModelContainsElements",
    forward: true,
  },
];

type RelatedSource =
  | {
      kind: "reference";
      forward: boolean;
      classId: string;
      className: string;
      targetClassId: string;
      targetClassName: string;
      isUrlLink: boolean;
      count: number;
    }
  | {
      kind: "navigation";
      spec: ReverseNavSpec;
      classId: string | undefined;
      className: string;
      targetClassId: string;
      targetClassName: string;
      count: number;
    };

const urlLinkFilter = `[r].[ECClassId] IS (BisCore.ElementHasLinks) AND EXISTS (
  SELECT 1 FROM BisCore.UrlLink [u] WHERE [u].[ECInstanceId] = [r].[TargetECInstanceId] AND [u].[Url] <> ''
)`;

function referenceSource(forward: boolean) {
  const ownerColumn = forward ? "SourceECInstanceId" : "TargetECInstanceId";
  const relatedColumn = forward ? "TargetECInstanceId" : "SourceECInstanceId";
  return `FROM BisCore.ElementRefersToElements [r]
    JOIN BisCore.Element [t] ON [t].[ECInstanceId] = [r].[${relatedColumn}]
    WHERE [r].[${ownerColumn}] = ?`;
}

async function countReferences(imodelAccess: ECSqlQueryExecutor, targetId: string, forward: boolean) {
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT [r].[ECClassId], ec_classname([r].[ECClassId], 's.c'), [t].[ECClassId], ec_classname([t].[ECClassId], 's.c'), ${forward ? `CASE WHEN ${urlLinkFilter} THEN 1 ELSE 0 END` : "0"} AS [isUrl], COUNT(*)
      ${referenceSource(forward)} GROUP BY [r].[ECClassId], [t].[ECClassId], [isUrl] ORDER BY [r].[ECClassId], [t].[ECClassId]`,
      bindings: [{ type: "id", value: targetId }],
    },
    { rowFormat: "Indexes" },
  );
  const sources: RelatedSource[] = [];
  for await (const row of reader) {
    sources.push({
      kind: "reference",
      forward,
      classId: row[0] as string,
      className: row[1] as string,
      targetClassId: row[2] as string,
      targetClassName: row[3] as string,
      isUrlLink: !!row[4],
      count: row[5] as number,
    });
  }
  return sources;
}

async function countReverseNavigations(imodelAccess: ECSqlQueryExecutor, targetId: string, spec: ReverseNavSpec) {
  const { ownerClassName, propertyName, relationshipName, excludeSelf } = spec;
  const bindings: ECSqlBinding[] = [{ type: "id", value: targetId }];
  if (excludeSelf) {
    bindings.push({ type: "id", value: targetId });
  }
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT [t].[${propertyName}].[RelECClassId], ec_classname([t].[${propertyName}].[RelECClassId], 's.c'), [t].[ECClassId], ec_classname([t].[ECClassId], 's.c'), COUNT(*)
      FROM ${ownerClassName} [t]
      WHERE [t].[${propertyName}].[Id] = ?${excludeSelf ? " AND [t].[ECInstanceId] <> ?" : ""}
      GROUP BY [t].[${propertyName}].[RelECClassId], [t].[ECClassId]
      ORDER BY [t].[${propertyName}].[RelECClassId], [t].[ECClassId]`,
      bindings,
    },
    { rowFormat: "Indexes" },
  );
  const sources: RelatedSource[] = [];
  for await (const row of reader) {
    const relClassId = (row[0] as string | undefined) ?? undefined;
    sources.push({
      kind: "navigation",
      spec,
      classId: relClassId,
      className: (row[1] as string | undefined) || relationshipName,
      targetClassId: row[2] as string,
      targetClassName: row[3] as string,
      count: row[4] as number,
    });
  }
  return sources;
}

async function queryRelatedPage(props: {
  imodelAccess: ECSqlQueryExecutor;
  target: InstanceKey;
  sources: RelatedSource[];
  targetClassLabel: string;
  getLabelClause: (baseClass: "BisCore.Element" | "BisCore.Model") => Promise<string>;
  offset: number;
  limit: number;
}): Promise<RelatedElementItem[]> {
  const { imodelAccess, target, sources, targetClassLabel, getLabelClause, limit } = props;
  let skip = props.offset;
  const items: RelatedElementItem[] = [];
  for (const source of sources) {
    if (skip >= source.count) {
      skip -= source.count;
      continue;
    }
    let reader: AsyncIterableIterator<ECSqlQueryRow>;
    if (source.kind === "reference") {
      const labelClause = await getLabelClause("BisCore.Element");
      reader = imodelAccess.createQueryReader(
        {
          ecsql: `SELECT [related].[ECInstanceId], ec_classname([related].[ECClassId], 's.c'), (${labelClause})
          FROM (SELECT [t].[ECInstanceId] AS [relatedId], [r].[ECInstanceId] AS [relId]
            ${referenceSource(source.forward)} AND [r].[ECClassId] = ? AND [t].[ECClassId] = ? ${source.forward ? `AND NOT (${urlLinkFilter})` : ""}
            ORDER BY [r].[ECInstanceId] LIMIT ? OFFSET ?) [p]
          JOIN BisCore.Element [related] ON [related].[ECInstanceId] = [p].[relatedId] ORDER BY [p].[relId]`,
          bindings: [
            { type: "id", value: target.id },
            { type: "id", value: source.classId },
            { type: "id", value: source.targetClassId },
            { type: "int", value: limit - items.length },
            { type: "int", value: skip },
          ],
        },
        { rowFormat: "Indexes" },
      );
    } else {
      const { ownerClassName, propertyName, relatedBaseClass, excludeSelf } = source.spec;
      const labelClause = await getLabelClause(relatedBaseClass);
      const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
      if (excludeSelf) {
        bindings.push({ type: "id", value: target.id });
      }
      bindings.push({ type: "id", value: source.targetClassId });
      if (source.classId !== undefined) {
        bindings.push({ type: "id", value: source.classId });
      }
      bindings.push({ type: "int", value: limit - items.length }, { type: "int", value: skip });
      reader = imodelAccess.createQueryReader(
        {
          ecsql: `SELECT [related].[ECInstanceId], ec_classname([related].[ECClassId], 's.c'), (${labelClause})
          FROM (SELECT [t].[ECInstanceId] AS [relatedId]
            FROM ${ownerClassName} [t]
            WHERE [t].[${propertyName}].[Id] = ?${excludeSelf ? " AND [t].[ECInstanceId] <> ?" : ""}
              AND [t].[ECClassId] = ?
              AND [t].[${propertyName}].[RelECClassId] ${source.classId !== undefined ? "= ?" : "IS NULL"}
            ORDER BY [t].[ECInstanceId] LIMIT ? OFFSET ?) [p]
          JOIN ${relatedBaseClass} [related] ON [related].[ECInstanceId] = [p].[relatedId] ORDER BY [p].[relatedId]`,
          bindings,
        },
        { rowFormat: "Indexes" },
      );
    }
    for await (const row of reader) {
      items.push({
        key: { id: row[0] as string, className: normalizeFullClassName(row[1] as string) },
        label: await formatConcatenatedValue({
          value: parseInstanceLabel(row[2] as string | undefined),
          valueFormatter: labelFormatter,
        }),
        classLabel: targetClassLabel,
      });
    }
    if (items.length === limit) {
      return items;
    }
    skip = 0;
  }
  throw new Error("Related elements changed while loading this page. Reload the properties to refresh them.");
}

function escapeLikePattern(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

async function searchRelatedElements(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  schema: Awaited<ReturnType<IModelConnection["getSchemaView"]>>;
  target: InstanceKey;
  groups: RelatedGroup[];
  scoped: boolean;
  getLabelClause: (baseClass: "BisCore.Element" | "BisCore.Model") => Promise<string>;
  query: string;
  limit: number;
}): Promise<{ items: RelatedSearchHit[]; hasMore: boolean }> {
  const { imodelAccess, schema, target, groups, scoped, getLabelClause, query, limit } = props;
  const lower = query.toLowerCase();
  const likePattern = `%${escapeLikePattern(query)}%`;
  const hits: RelatedSearchHit[] = [];
  const seen = new Set<string>();

  const pushHit = (hit: RelatedSearchHit): boolean => {
    const dedupeKey = `${hit.roleLabel}\0${hit.key.className}\0${hit.key.id}`;
    if (seen.has(dedupeKey)) {
      return false;
    }
    seen.add(dedupeKey);
    hits.push(hit);
    return hits.length > limit;
  };

  for (const group of groups) {
    for (const item of group.directItems) {
      if (item.label.toLowerCase().includes(lower)) {
        if (
          pushHit({
            key: item.key,
            label: item.label,
            roleLabel: group.roleLabel,
            targetClassLabel: group.targetClassLabel,
          })
        ) {
          return { items: hits.slice(0, limit), hasMore: true };
        }
      }
    }
  }

  const allSources = groups.flatMap((g) => g.sources);
  for (const forward of [true, false]) {
    const refSources = allSources.filter(
      (s): s is Extract<RelatedSource, { kind: "reference" }> => s.kind === "reference" && s.forward === forward,
    );
    if (refSources.length === 0) {
      continue;
    }
    const labelClause = await getLabelClause("BisCore.Element");
    const ownerColumn = forward ? "SourceECInstanceId" : "TargetECInstanceId";
    const relatedColumn = forward ? "TargetECInstanceId" : "SourceECInstanceId";
    const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
    let scopeClause = "";
    if (scoped) {
      scopeClause = ` AND (${refSources.map(() => "([r].[ECClassId] = ? AND [related].[ECClassId] = ?)").join(" OR ")})`;
      for (const s of refSources) {
        bindings.push({ type: "id", value: s.classId }, { type: "id", value: s.targetClassId });
      }
    }
    bindings.push({ type: "string", value: likePattern }, { type: "int", value: limit + 1 - hits.length });
    const reader = imodelAccess.createQueryReader(
      {
        ecsql: `SELECT [id], [cls], [relCls], [lbl] FROM (
          SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c') AS [cls], ec_classname([r].[ECClassId], 's.c') AS [relCls], (${labelClause}) AS [lbl]
          FROM BisCore.ElementRefersToElements [r]
          JOIN BisCore.Element [related] ON [related].[ECInstanceId] = [r].[${relatedColumn}]
          WHERE [r].[${ownerColumn}] = ?${forward ? ` AND NOT (${urlLinkFilter})` : ""}${scopeClause}
        ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`,
        bindings,
      },
      { rowFormat: "Indexes" },
    );
    for await (const row of reader) {
      const label = await formatConcatenatedValue({
        value: parseInstanceLabel(row[3] as string | undefined),
        valueFormatter: labelFormatter,
      });
      if (!label.toLowerCase().includes(lower)) {
        continue;
      }
      const className = normalizeFullClassName(row[1] as string);
      const relClassName = row[2] as string;
      const relationship = schema.findClass(relClassName);
      const roleLabel = getRelationshipLabel(relationship, forward, relationship?.label || relClassName);
      const targetClassLabel = await getInstanceClassLabel(imodelAccess, className);
      if (pushHit({ key: { id: row[0] as string, className }, label, roleLabel, targetClassLabel })) {
        return { items: hits.slice(0, limit), hasMore: true };
      }
    }
  }

  const navBySpec = new Map<ReverseNavSpec, Array<Extract<RelatedSource, { kind: "navigation" }>>>();
  for (const s of allSources) {
    if (s.kind === "navigation") {
      const list = navBySpec.get(s.spec) ?? [];
      list.push(s);
      navBySpec.set(s.spec, list);
    }
  }
  for (const [spec, specSources] of navBySpec) {
    const labelClause = await getLabelClause(spec.relatedBaseClass);
    const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
    if (spec.excludeSelf) {
      bindings.push({ type: "id", value: target.id });
    }
    let scopeClause = "";
    if (scoped) {
      scopeClause = ` AND (${specSources
        .map(
          (s) =>
            `([related].[ECClassId] = ? AND [related].[${spec.propertyName}].[RelECClassId] ${s.classId !== undefined ? "= ?" : "IS NULL"})`,
        )
        .join(" OR ")})`;
      for (const s of specSources) {
        bindings.push({ type: "id", value: s.targetClassId });
        if (s.classId !== undefined) {
          bindings.push({ type: "id", value: s.classId });
        }
      }
    }
    bindings.push({ type: "string", value: likePattern }, { type: "int", value: limit + 1 - hits.length });
    const reader = imodelAccess.createQueryReader(
      {
        ecsql: `SELECT [id], [cls], [relCls], [lbl] FROM (
          SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c') AS [cls], ec_classname([related].[${spec.propertyName}].[RelECClassId], 's.c') AS [relCls], (${labelClause}) AS [lbl]
          FROM ${spec.ownerClassName} [related]
          WHERE [related].[${spec.propertyName}].[Id] = ?${spec.excludeSelf ? " AND [related].[ECInstanceId] <> ?" : ""}${scopeClause}
        ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`,
        bindings,
      },
      { rowFormat: "Indexes" },
    );
    for await (const row of reader) {
      const label = await formatConcatenatedValue({
        value: parseInstanceLabel(row[3] as string | undefined),
        valueFormatter: labelFormatter,
      });
      if (!label.toLowerCase().includes(lower)) {
        continue;
      }
      const className = normalizeFullClassName(row[1] as string);
      const relClassName = (row[2] as string | undefined) || spec.relationshipName;
      const relationship = schema.findClass(relClassName);
      const roleLabel = getRelationshipLabel(relationship, spec.forward, relationship?.label || relClassName);
      const targetClassLabel = await getInstanceClassLabel(imodelAccess, className);
      if (pushHit({ key: { id: row[0] as string, className }, label, roleLabel, targetClassLabel })) {
        return { items: hits.slice(0, limit), hasMore: true };
      }
    }
  }

  return { items: hits, hasMore: false };
}

function LinksValue({ label, target, imodelAccess, labelFactory, preview }: LinksCollection) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState({ value: "" });
  const [page, setPage] = useState<CollectionPage>();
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
    void queryLinksPage({
      target,
      imodelAccess,
      labelFactory,
      pageSize: LINKS_DIALOG_PAGE_SIZE,
      search: debouncedSearch.value,
    }).then(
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
  }, [debouncedSearch, imodelAccess, isOpen, labelFactory, retryToken, target]);

  const loadMore = async () => {
    if (!page?.hasMore || !page.items.length) {
      return;
    }
    const request = pageRequest.current;
    setIsPageLoading(true);
    setPageError(undefined);
    try {
      const result = await queryLinksPage({
        target,
        imodelAccess,
        labelFactory,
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
                  <LinkItem item={item} />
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

function LinkItem({ item }: { item: RelatedItemData }) {
  const url = URL.canParse(item.url) ? new URL(item.url) : undefined;
  const label = item.label || item.url;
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
          <span className="ContentPropertiesWidget-url-link-label">{label}</span>
        </Link>
      </Tooltip>
    );
  }
  return (
    <Typography variant="body-sm" title={item.url}>
      {label}
    </Typography>
  );
}

async function queryLinksPage(props: {
  target: InstanceKey;
  imodelAccess: ECSqlQueryExecutor;
  labelFactory: IInstanceLabelSelectClauseFactory;
  pageSize: number;
  total?: number;
  search?: string;
  afterId?: string;
}): Promise<CollectionPage> {
  const { target, imodelAccess, labelFactory, pageSize, search, afterId } = props;
  const labelClause = await labelFactory.createSelectClause({ classAlias: "related", className: "BisCore.UrlLink" });
  const filters = ["[relationship].[SourceECInstanceId] = ?", "[related].[Url] IS NOT NULL", "[related].[Url] <> ''"];
  const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
  if (afterId) {
    filters.push("[related].[ECInstanceId] > ?");
    bindings.push({ type: "id", value: afterId });
  }
  if (search) {
    bindings.push({ type: "string", value: `%${escapeLikePattern(search)}%` });
  }
  bindings.push({ type: "int", value: pageSize + (props.total === undefined ? 1 : 0) });
  // Instance-property expressions are supported in SELECT, not in WHERE.
  const query = `SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c'), (${labelClause}) AS [label], [related].[Url] FROM BisCore.ElementHasLinks [relationship] JOIN BisCore.UrlLink [related] ON [relationship].[TargetECInstanceId] = [related].[ECInstanceId] WHERE ${filters.join(" AND ")}`;
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT * FROM (${query})${search ? " WHERE [label] LIKE ? ESCAPE '\\'" : ""} ORDER BY [id] LIMIT ?`,
      bindings,
    },
    { rowFormat: "Indexes" },
  );
  const rows: ECSqlQueryRow[] = [];
  for await (const row of reader) {
    rows.push(row);
  }
  const items = await Promise.all(
    rows
      .slice(0, pageSize)
      .map(async (row) => ({
        key: { id: row[0] as string, className: normalizeFullClassName(row[1] as string) },
        label: await formatConcatenatedValue({
          value: parseInstanceLabel(row[2] as string | undefined),
          valueFormatter: labelFormatter,
        }),
        url: row[3] as string,
      })),
  );
  return { items, hasMore: (props.total ?? rows.length) > pageSize };
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
