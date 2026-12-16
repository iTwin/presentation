/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Typography from "@mui/material/Typography";
import {
  aggregateElements,
  buildDefaultExpansionMap,
  collectCategoryIds,
  filterDisplayCategories,
} from "../model/aggregate";
import { CategorySection } from "./CategorySection";
import { InspectorHeaderV10 } from "./InspectorHeaderV10";
import { EmptySelectionState, ErrorState, LoadingState, NoSearchMatchesState, OverLimitState } from "./StateViews";

import type { ElementRecord } from "../model/types";
import type { ActiveScope, IModelSelectionGroup, ReturnContext } from "./InspectorHeaderV10";

export interface PropertyInspectorV10Props {
  readonly imodelGroups: readonly IModelSelectionGroup[];
  readonly activeScope?: ActiveScope;
  readonly elementsById: ReadonlyMap<string, ElementRecord>;
  readonly scenarioKey: string;
  readonly onSelectIModelAll: (imodelId: string) => void;
  readonly onSelectElement: (imodelId: string, elementId: string) => void;
  readonly onRetry?: (imodelId: string) => void;
  readonly onInspectSample?: (imodelId: string) => void;
  readonly onRequestElement?: (targetId: string) => Promise<ElementRecord | undefined>;
}

type DrillOverride =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "element"; readonly elementId: string };

interface NavigationFrame {
  readonly label: string;
  readonly target: { readonly kind: "scope" } | { readonly kind: "element"; readonly elementId: string };
}

const EMPTY_ELEMENTS: readonly ElementRecord[] = [];
const EMPTY_FRAMES: readonly NavigationFrame[] = [];
const EMPTY_OVERRIDE: DrillOverride = { kind: "none" };
const EMPTY_EXPANSION: Record<string, boolean> = {};
const HIDE_EMPTY_STORAGE_KEY = "test-app:v18:hide-empty";

function readHideEmpty(): boolean {
  try {
    return window.localStorage.getItem(HIDE_EMPTY_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeHideEmpty(next: boolean): void {
  try {
    window.localStorage.setItem(HIDE_EMPTY_STORAGE_KEY, String(next));
  } catch {
    // Ignore storage errors.
  }
}

export function PropertyInspectorV10({
  imodelGroups,
  activeScope,
  elementsById,
  scenarioKey,
  onSelectIModelAll,
  onSelectElement,
  onRetry,
  onInspectSample,
  onRequestElement,
}: PropertyInspectorV10Props) {
  const [navState, setNavState] = useState<{
    signature: string;
    override: DrillOverride;
    navStack: readonly NavigationFrame[];
    searchExpansionOverrides: Record<string, boolean>;
  }>({
    signature: scenarioKey,
    override: EMPTY_OVERRIDE,
    navStack: EMPTY_FRAMES,
    searchExpansionOverrides: EMPTY_EXPANSION,
  });

  const isCurrentSig = navState.signature === scenarioKey;
  const override: DrillOverride = isCurrentSig ? navState.override : EMPTY_OVERRIDE;
  const navStack = isCurrentSig ? navState.navStack : EMPTY_FRAMES;
  const searchExpansionOverrides = isCurrentSig ? navState.searchExpansionOverrides : EMPTY_EXPANSION;

  const [searchQuery, setSearchQuery] = useState("");
  const [hideEmpty, setHideEmpty] = useState(readHideEmpty);
  const [manualExpansion, setManualExpansion] = useState<Record<string, boolean>>({});
  const [announcement, setAnnouncement] = useState("");
  const announceTimerRef = useRef<number | null>(null);

  const handleToggleHideEmpty = useCallback(() => {
    setHideEmpty((prev) => {
      const next = !prev;
      writeHideEmpty(next);
      return next;
    });
  }, []);

  const announce = useCallback((message: string) => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    setAnnouncement("");
    announceTimerRef.current = window.setTimeout(() => {
      announceTimerRef.current = null;
      setAnnouncement(message);
    }, 0);
  }, []);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  const updateNavState = useCallback(
    (
      updater: (prev: {
        override: DrillOverride;
        navStack: readonly NavigationFrame[];
        searchExpansionOverrides: Record<string, boolean>;
      }) => {
        override: DrillOverride;
        navStack: readonly NavigationFrame[];
        searchExpansionOverrides: Record<string, boolean>;
      },
    ) => {
      setNavState((prev) => {
        const base =
          prev.signature === scenarioKey
            ? {
                override: prev.override,
                navStack: prev.navStack,
                searchExpansionOverrides: prev.searchExpansionOverrides,
              }
            : { override: { kind: "none" } as DrillOverride, navStack: EMPTY_FRAMES, searchExpansionOverrides: {} };
        return { signature: scenarioKey, ...updater(base) };
      });
    },
    [scenarioKey],
  );

  const activeGroup = useMemo(() => {
    if (!activeScope) {
      return imodelGroups.at(0);
    }
    return imodelGroups.find((g) => g.iModel.id === activeScope.imodelId) ?? imodelGroups.at(0);
  }, [imodelGroups, activeScope]);

  // Elements resolved from the active single-iModel scope (before any nav-link drill override)
  const scopedElements: readonly ElementRecord[] = useMemo(() => {
    if (!activeGroup) {
      return EMPTY_ELEMENTS;
    }
    if (activeScope?.kind === "element") {
      const found = activeGroup.elements.find((e) => e.id === activeScope.elementId);
      if (found) {
        return [found];
      }
    }
    return activeGroup.elements;
  }, [activeGroup, activeScope]);

  const drilledElement = useMemo(() => {
    if (override.kind !== "element") {
      return undefined;
    }
    return elementsById.get(override.elementId);
  }, [override, elementsById]);

  const activeElements: readonly ElementRecord[] = useMemo(() => {
    if (drilledElement) {
      return [drilledElement];
    }
    return scopedElements;
  }, [drilledElement, scopedElements]);

  const activeSingleElement = activeElements.length === 1 ? activeElements[0] : undefined;
  const activeIModel = drilledElement?.iModel ?? activeGroup?.iModel;
  const selectionKey = useMemo(() => activeElements.map((el) => el.id).join(","), [activeElements]);

  const allCategories = useMemo(() => aggregateElements(activeElements), [activeElements]);

  const filterResult = useMemo(
    () => filterDisplayCategories(allCategories, { query: searchQuery, hideEmpty }),
    [allCategories, searchQuery, hideEmpty],
  );

  const hasSearch = searchQuery.trim().length > 0;

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (filterResult.visibleCount === 0) {
        announce(`No properties match "${trimmed}"`);
      } else {
        announce(
          `${filterResult.visibleCount} of ${filterResult.totalCount} ${filterResult.totalCount === 1 ? "property matches" : "properties match"} "${trimmed}"`,
        );
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchQuery, filterResult.visibleCount, filterResult.totalCount, announce]);

  const isCategoryExpanded = useCallback(
    (categoryId: string, defaultOpen: boolean): boolean => {
      if (hasSearch) {
        return categoryId in searchExpansionOverrides ? searchExpansionOverrides[categoryId] : true;
      }
      return categoryId in manualExpansion ? manualExpansion[categoryId] : defaultOpen;
    },
    [hasSearch, manualExpansion, searchExpansionOverrides],
  );

  const handleToggleCategory = useCallback(
    (categoryId: string, currentlyOpen: boolean) => {
      if (hasSearch) {
        updateNavState((prev) => ({
          ...prev,
          searchExpansionOverrides: { ...prev.searchExpansionOverrides, [categoryId]: !currentlyOpen },
        }));
      } else {
        setManualExpansion((prev) => ({ ...prev, [categoryId]: !currentlyOpen }));
      }
    },
    [hasSearch, updateNavState],
  );

  const handleSearchChange = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery);
      updateNavState((prev) => ({ ...prev, searchExpansionOverrides: {} }));
    },
    [updateNavState],
  );

  const handleExpandAll = useCallback(() => {
    const ids = collectCategoryIds(allCategories);
    const next: Record<string, boolean> = {};
    for (const id of ids) {
      next[id] = true;
    }
    if (hasSearch) {
      updateNavState((prev) => ({ ...prev, searchExpansionOverrides: next }));
    } else {
      setManualExpansion(next);
    }
    announce("Expanded all categories");
  }, [allCategories, hasSearch, updateNavState, announce]);

  const handleCollapseAll = useCallback(() => {
    const ids = collectCategoryIds(allCategories);
    const next: Record<string, boolean> = {};
    for (const id of ids) {
      next[id] = false;
    }
    if (hasSearch) {
      updateNavState((prev) => ({ ...prev, searchExpansionOverrides: next }));
    } else {
      setManualExpansion(next);
    }
    announce("Collapsed all categories");
  }, [allCategories, hasSearch, updateNavState, announce]);

  const navigateToReferencedTarget = useCallback(
    (target: ElementRecord) => {
      const returnLabel =
        activeElements.length > 1
          ? `Back to ${activeElements.length} selected`
          : activeSingleElement
            ? `Back to ${activeSingleElement.label}`
            : "Back";
      const frameTarget =
        override.kind === "element"
          ? ({ kind: "element", elementId: override.elementId } as const)
          : ({ kind: "scope" } as const);

      updateNavState((prev) => ({
        ...prev,
        navStack: [...prev.navStack, { label: returnLabel, target: frameTarget }],
        override: { kind: "element", elementId: target.id },
      }));
      setManualExpansion(buildDefaultExpansionMap(aggregateElements([target])));
      announce(`Inspecting ${target.label}`);
    },
    [activeElements.length, activeSingleElement, override, updateNavState, announce],
  );

  // Clicking an element inside a varying-value list or a navigation-property link
  const handleInspectElement = useCallback(
    (targetId: string) => {
      // If clicking one of the active iModel's currently selected elements from a multi-element view,
      // switch the active scope to that single element so the elements dropdown stays in sync.
      if (
        override.kind === "none" &&
        activeGroup &&
        activeGroup.elements.length > 1 &&
        activeGroup.elements.some((el) => el.id === targetId)
      ) {
        onSelectElement(activeGroup.iModel.id, targetId);
        const selectedTarget = activeGroup.elements.find((el) => el.id === targetId);
        if (selectedTarget) {
          announce(`Inspecting ${selectedTarget.label}`);
        }
        return;
      }

      const target = elementsById.get(targetId);
      if (target) {
        navigateToReferencedTarget(target);
        return;
      }
      if (!onRequestElement) {
        return;
      }
      const prevOverride = override;
      updateNavState((prev) => ({ ...prev, override: { kind: "loading" } }));
      void onRequestElement(targetId).then((loaded) => {
        if (loaded) {
          navigateToReferencedTarget(loaded);
        } else {
          updateNavState((prev) => ({ ...prev, override: prevOverride }));
        }
      });
    },
    [
      override,
      activeGroup,
      onSelectElement,
      elementsById,
      navigateToReferencedTarget,
      onRequestElement,
      updateNavState,
      announce,
    ],
  );

  const handleSelectIModelAllWithReset = useCallback(
    (imodelId: string) => {
      updateNavState((prev) => ({ ...prev, override: { kind: "none" }, navStack: EMPTY_FRAMES }));
      onSelectIModelAll(imodelId);
      const grp = imodelGroups.find((g) => g.iModel.id === imodelId);
      if (grp) {
        announce(`Showing all ${grp.totalCount} elements from ${grp.iModel.name}`);
      }
    },
    [updateNavState, onSelectIModelAll, imodelGroups, announce],
  );

  const handleSelectElementFromDropdown = useCallback(
    (imodelId: string, elementId: string) => {
      updateNavState((prev) => ({ ...prev, override: { kind: "none" }, navStack: EMPTY_FRAMES }));
      onSelectElement(imodelId, elementId);
      const grp = imodelGroups.find((g) => g.iModel.id === imodelId);
      const el = grp?.elements.find((e) => e.id === elementId);
      if (el && grp) {
        announce(`Inspecting ${el.label} from ${grp.iModel.name}`);
      }
    },
    [updateNavState, onSelectElement, imodelGroups, announce],
  );

  const returnContext: ReturnContext | undefined = useMemo(() => {
    const lastFrame = navStack.at(-1);
    if (lastFrame) {
      return {
        label: lastFrame.label,
        onReturn: () => {
          updateNavState((prev) => ({
            ...prev,
            navStack: prev.navStack.slice(0, -1),
            override:
              lastFrame.target.kind === "element"
                ? { kind: "element", elementId: lastFrame.target.elementId }
                : { kind: "none" },
          }));
          announce(`Returned to ${lastFrame.label}`);
        },
      };
    }

    // When narrowed to a single element inside a multi-element iModel selection, offer a quick return to all elements
    if (activeScope?.kind === "element" && activeGroup && activeGroup.elements.length > 1) {
      return {
        label: `All ${activeGroup.elements.length} in ${activeGroup.iModel.name}`,
        onReturn: () => handleSelectIModelAllWithReset(activeGroup.iModel.id),
      };
    }

    return undefined;
  }, [navStack, updateNavState, announce, activeScope, activeGroup, handleSelectIModelAllWithReset]);

  if (imodelGroups.length === 0 || !activeGroup || !activeIModel) {
    return (
      <section className="pi2-root pi10-root" aria-label="Properties panel">
        <EmptySelectionState />
      </section>
    );
  }

  const resolvedScope: ActiveScope = activeScope ?? { kind: "imodel", imodelId: activeGroup.iModel.id };

  if (override.kind === "loading" || (activeGroup.isLoading && activeElements.length === 0)) {
    return (
      <section className="pi2-root pi10-root" aria-label="Properties panel">
        <LoadingState />
      </section>
    );
  }

  // Keep header (with Elements Dropdown) visible even if the active iModel is over-limit or errored,
  // so the user can switch to another selected iModel directly.
  if (activeGroup.isOverLimit && override.kind === "none") {
    return (
      <section className="pi2-root pi10-root" aria-label="Properties panel">
        <InspectorHeaderV10
          elements={EMPTY_ELEMENTS}
          activeIModel={activeIModel}
          imodelGroups={imodelGroups}
          activeScope={resolvedScope}
          isDrilledOutsideSelection={false}
          searchQuery={searchQuery}
          onSearchChange={handleSearchChange}
          hideEmpty={hideEmpty}
          onToggleHideEmpty={handleToggleHideEmpty}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          onSelectIModelAll={handleSelectIModelAllWithReset}
          onSelectElementFromDropdown={handleSelectElementFromDropdown}
          hideSearchRow
        />
        <OverLimitState
          count={activeGroup.totalCount}
          limit={100}
          onInspectSample={() => onInspectSample?.(activeGroup.iModel.id)}
        />
      </section>
    );
  }

  if (activeGroup.error && activeElements.length === 0 && override.kind === "none") {
    return (
      <section className="pi2-root pi10-root" aria-label="Properties panel">
        <InspectorHeaderV10
          elements={EMPTY_ELEMENTS}
          activeIModel={activeIModel}
          imodelGroups={imodelGroups}
          activeScope={resolvedScope}
          isDrilledOutsideSelection={false}
          searchQuery={searchQuery}
          onSearchChange={handleSearchChange}
          hideEmpty={hideEmpty}
          onToggleHideEmpty={handleToggleHideEmpty}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          onSelectIModelAll={handleSelectIModelAllWithReset}
          onSelectElementFromDropdown={handleSelectElementFromDropdown}
          hideSearchRow
        />
        <ErrorState
          message={activeGroup.error.message}
          detail={activeGroup.error.detail}
          onRetry={() => {
            onRetry?.(activeGroup.iModel.id);
            announce("Retrying property load");
          }}
        />
      </section>
    );
  }

  const showFilterStrip = hasSearch || (hideEmpty && filterResult.hiddenEmptyCount > 0);

  return (
    <section className="pi2-root pi10-root" aria-label="Properties panel">
      <InspectorHeaderV10
        elements={activeElements}
        activeIModel={activeIModel}
        imodelGroups={imodelGroups}
        activeScope={resolvedScope}
        isDrilledOutsideSelection={override.kind === "element"}
        returnContext={returnContext}
        searchQuery={searchQuery}
        onSearchChange={handleSearchChange}
        hideEmpty={hideEmpty}
        onToggleHideEmpty={() => {
          handleToggleHideEmpty();
          announce(hideEmpty ? "Showing empty properties" : "Hiding empty properties");
        }}
        onExpandAll={handleExpandAll}
        onCollapseAll={handleCollapseAll}
        onSelectIModelAll={handleSelectIModelAllWithReset}
        onSelectElementFromDropdown={handleSelectElementFromDropdown}
      />

      {showFilterStrip ? (
        <div className="pi2-filter-summary">
          <Typography variant="caption-md" color="textSecondary" className="pi2-value-tabular">
            {hasSearch
              ? `${filterResult.visibleCount} of ${filterResult.totalCount} properties`
              : `${filterResult.hiddenEmptyCount} empty hidden`}
          </Typography>
          {hasSearch ? (
            <button
              type="button"
              className="pi2-quiet-link-btn"
              style={{ marginTop: 0 }}
              onClick={() => handleSearchChange("")}
            >
              Clear
            </button>
          ) : (
            <button
              type="button"
              className="pi2-quiet-link-btn"
              style={{ marginTop: 0 }}
              onClick={() => setHideEmpty(false)}
            >
              Show all
            </button>
          )}
        </div>
      ) : null}

      <div className="pi2-body">
        {filterResult.categories.length === 0 ? (
          <NoSearchMatchesState
            query={searchQuery}
            hideEmpty={hideEmpty}
            onReset={() => {
              if (hasSearch) {
                handleSearchChange("");
              } else {
                setHideEmpty(false);
              }
            }}
          />
        ) : (
          filterResult.categories.map((category) => (
            <CategorySection
              key={`${selectionKey}:${category.id}`}
              category={category}
              depth={0}
              isExpanded={isCategoryExpanded}
              onToggleCategory={handleToggleCategory}
              isMultiIModel={false}
              searchQuery={searchQuery}
              onInspectElement={handleInspectElement}
              onAnnounce={announce}
            />
          ))
        )}
      </div>

      <div className="pi2-sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </section>
  );
}
