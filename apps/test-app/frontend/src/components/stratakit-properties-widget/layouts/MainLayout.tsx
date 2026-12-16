/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useRef } from "react";
import { Typography } from "@mui/material";
import { BisCoreIconProvider } from "../../content-properties-widget/BisCoreIcons";
import { compactGroups } from "../CompactGroups";
import { findSavedItems, useEditSession, withEditableStructures, withSavedValues } from "../Editing";
import {
  collectVaryingPinIds,
  createClassTrees,
  createElementTrees,
  filterByPinIds,
  splitVaryingValues,
  useElementGroups,
} from "../ElementViews";
import { NavigationEditorContext } from "../NavigationPicker";
import { findPinnedRows } from "../PinnedProperties";
import { getCategoriesWithRelatedElements, TARGET_CATEGORY_ID } from "../PropertiesViewModel";
import { countProperties, filterCategories, PropertyList } from "../PropertyList";
import { FilterField, usePropertyListState } from "../PropertyListState";
import { translate } from "../Translate";
import { CompactRows, SummarySection } from "./MainSections";

import type { EditorValue } from "../Editing";
import type { ElementGroup, ElementsView } from "../ElementViews";
import type { PropertiesViewModel, PropertyCategoryModel } from "../PropertiesViewModel";
import type { PropertyListHandle } from "../PropertyList";
import type { Key } from "../UsePropertiesData";
import type { LayoutProps } from "./LayoutProps";

/** The properties shown in the list, with how elements are shown (see `ElementsView`). */
interface Scope {
  label: string;
  categories: PropertyCategoryModel[];
}

/**
 * The proposed design, refined from explorations of other layouts (tree, tabs, summary, drill-down, always open
 * fields), which were removed once this one took what worked in each:
 * - pinned properties, and related elements that aren't properties, on top, readable without any clicks; the top has
 *   nothing that's always there, so properties start right below the toolbar,
 * - all properties inline in one scrollable list, with all groups expanded, while structs and arrays are collapsed,
 *   showing what's inside; a group with nothing but one group in it is shown as one group, and a group or struct with
 *   a single property is shown as that property,
 * - links opening the linked element's properties in the panel, with a way back.
 *
 * Search shows matches only. For multiple elements, a switch shows only properties whose values differ, with their
 * distinct values expanded to tell which elements have which value.
 *
 * Rows have a star that pins the property to the top, for every element having it. Other ways of marking favorites
 * (pinning for a class only, bookmarks, named lists, watching while selecting) were explored and removed.
 *
 * The "Edit" switch turns all values into fields, in place: rows have the same height in both modes, and the row at
 * the top stays where it was, so switching doesn't move anything. Structs expand into fields of their members, and
 * arrays into fields of their items, which can be removed, with a row for adding items.
 * Changes apply right away, like in the AppUI property grid (see `EditSession`): there's nothing to save or discard.
 * Errors don't move anything either: an invalid value's message pops up over the rows below its field. Edit mode stays
 * on while selecting other elements.
 *
 * Multiple elements are shown merged, with "Varies" for values that differ, or separately, as a tree for each element
 * under a header that stands out from group headers.
 * While editing merged elements, a differing value is a field for all of them, which expands into a field for each
 * element. Changes made in either view are kept for each element, so they show in the other view too.
 */
export function MainLayout(props: LayoutProps) {
  const {
    pinned,
    hideEmptyValues,
    instanceLabels,
    isEditing,
    onEditingChange,
    elementsView,
    onlyDifferences,
    expandCollapseSignal,
  } = props;
  const listState = usePropertyListState();
  const session = useEditSession({ elementKeys: props.viewModel.instanceKeys, saved: props.savedChanges });
  const listRef = useRef<PropertyListHandle>(null);
  // A value to edit, once its field is shown (see `startEditing`).
  const pendingEditPinId = useRef<string>(undefined);
  useEffect(() => {
    if (isEditing && pendingEditPinId.current !== undefined) {
      listRef.current?.revealRow(pendingEditPinId.current);
      pendingEditPinId.current = undefined;
    }
  }, [isEditing]);
  const prevIsEditingRef = useRef(isEditing);
  useEffect(() => {
    if (prevIsEditingRef.current && !isEditing) {
      session.cancelAll();
    }
    prevIsEditingRef.current = isEditing;
  }, [isEditing, session]);
  const startEditing = (pinId: string) => {
    pendingEditPinId.current = pinId;
    onEditingChange(true);
  };
  // Saved values, and saved items of arrays, are shown like values loaded from the iModel.
  const viewModel = useMemo(
    () => ({
      ...props.viewModel,
      categories: withSavedChanges({
        categories: props.viewModel.categories,
        savedValues: session.savedValues,
        savedItems: session.savedItems,
        elementKeys: props.viewModel.instanceKeys,
      }),
    }),
    [props.viewModel, session.savedValues, session.savedItems],
  );
  const navigationEditorContext = useMemo(
    () => ({ imodelAccess: props.loader.imodelAccess, onShowProperties: props.onShowProperties }),
    [props.loader.imodelAccess, props.onShowProperties],
  );
  const isMultiSelection = viewModel.instanceKeys.length > 1;
  const elementGroups = useElementGroups({
    content: props.content,
    loader: props.loader,
    groupBy:
      !isMultiSelection || elementsView === "merged"
        ? undefined
        : elementsView === "separate"
          ? "element"
          : elementsView,
  });
  // Elements are shown merged until the properties of their groups are loaded.
  const shownView: ElementsView = elementGroups ? elementsView : "merged";
  const isSeparate = shownView === "separate";
  const varyingPinIds = useMemo(() => collectVaryingPinIds(viewModel.categories), [viewModel]);
  const { filter, deferredFilter } = listState;
  const activeOnlyDifferences = isMultiSelection && onlyDifferences;

  const getCount = (categories: PropertyCategoryModel[], countFilter: string, onlyVarying = false) =>
    filterCategories({
      // Separately shown elements don't have "Varies" values, so their differing properties are picked by pin ID.
      categories: isSeparate && onlyVarying ? filterByPinIds(categories, varyingPinIds) : categories,
      filter: countFilter,
      hideEmptyValues,
      instanceLabels,
      onlyVarying: !isSeparate && onlyVarying,
    }).reduce((count, category) => count + countProperties(category), 0);
  // While searching, related elements are listed too, so they can be found.
  const scope = useMemo(() => {
    const includeRelatedElements = !!deferredFilter;
    const saved = { savedValues: session.savedValues, savedItems: session.savedItems };
    return elementGroups && elementsView === "separate"
      ? createSeparateScope({
          elementViewModels: elementGroups.map((group) => group.viewModel),
          includeRelatedElements,
          instanceLabels,
          classLabels: props.classLabels,
          ...saved,
        })
      : elementGroups && elementsView === "class"
        ? createGroupedScope({
            groups: elementGroups,
            includeRelatedElements,
            classLabels: props.classLabels,
            ...saved,
          })
        : createAllScope({ viewModel, includeRelatedElements });
  }, [
    viewModel,
    elementGroups,
    elementsView,
    deferredFilter,
    instanceLabels,
    props.classLabels,
    session.savedValues,
    session.savedItems,
  ]);
  const total = getCount(scope.categories, "");
  const shownCount =
    deferredFilter || activeOnlyDifferences ? getCount(scope.categories, deferredFilter, activeOnlyDifferences) : total;

  const pinnedRows = useMemo(
    () =>
      findPinnedRows(
        filterCategories({ categories: viewModel.categories, filter: "", hideEmptyValues, instanceLabels }),
        pinned.ids,
      ),
    [viewModel, pinned.ids, hideEmptyValues, instanceLabels],
  );
  const showHeader = !filter && !activeOnlyDifferences;
  const header =
    showHeader && pinnedRows.length > 0 ? (
      <SummarySection title={translate("pinned-category")}>
        <CompactRows {...props} rows={pinnedRows} />
      </SummarySection>
    ) : undefined;

  // While editing merged elements, differing values expand into a field for each element. While editing, structs
  // without values expand into their members, and arrays into their items, with a row that adds an item.
  const shownCategories = isSeparate
    ? activeOnlyDifferences
      ? filterByPinIds(scope.categories, varyingPinIds)
      : scope.categories
    : isEditing
      ? splitVaryingValues(scope.categories, viewModel.instanceKeys)
      : scope.categories;
  const listCategories = compactGroups(
    isEditing
      ? withEditableStructures({ categories: shownCategories, getItems: session.getItems, editing: true })
      : shownCategories,
    hasNoRootHeader,
  );
  const lastHandledSignalRef = useRef<number>(expandCollapseSignal?.version ?? 0);
  const scopeCategoriesRef = useRef(scope.categories);
  useEffect(() => {
    scopeCategoriesRef.current = scope.categories;
  }, [scope.categories]);
  const setAllExpandedRef = useRef(listState.setAllExpanded);
  useEffect(() => {
    setAllExpandedRef.current = listState.setAllExpanded;
  }, [listState.setAllExpanded]);
  useEffect(() => {
    if (!expandCollapseSignal || expandCollapseSignal.version === lastHandledSignalRef.current) {
      return;
    }
    lastHandledSignalRef.current = expandCollapseSignal.version;
    setAllExpandedRef.current(scopeCategoriesRef.current, expandCollapseSignal.action === "expand");
  }, [expandCollapseSignal]);

  return (
    <BisCoreIconProvider schemaProvider={props.loader.imodelAccess}>
      <NavigationEditorContext.Provider value={navigationEditorContext}>
        <div className="StrataKitPropertiesWidget-main">
          <div className="StrataKitPropertiesWidget-toolbar">
            <FilterField
              value={filter}
              onChange={listState.changeFilter}
              placeholder={translate("find-property-placeholder")}
            />
          </div>
          {(deferredFilter || activeOnlyDifferences) && shownCount === 0 && total > 0 ? (
            <div className="StrataKitPropertiesWidget-message">
              <Typography variant="body-sm" color="textSecondary">
                {deferredFilter ? translate("no-matches", { filter: deferredFilter }) : translate("no-differences")}
              </Typography>
            </div>
          ) : (
            <PropertyList
              // Keeps scroll position and focus of each way of showing elements separate.
              key={shownView}
              label={scope.label}
              categories={listCategories}
              header={header}
              showCollapsedPreviews
              omitRootCategoryHeaders={hasNoRootHeader}
              filter={deferredFilter}
              onlyVarying={!isSeparate && activeOnlyDifferences}
              hideEmptyValues={hideEmptyValues}
              expansion={listState.expansion}
              onExpansionChange={listState.onExpansionChange}
              instanceLabels={instanceLabels}
              onShowProperties={props.onShowProperties}
              onSelectInstance={props.onSelectInstance}
              onSelectInstances={props.onSelectInstances}
              pinnedIds={pinned.ids}
              onTogglePin={pinned.toggle}
              editSession={isEditing ? session : undefined}
              onStartEditing={startEditing}
              handleRef={listRef}
            />
          )}
          {/* Errors are announced, as their fields aren't focused anymore when they show (see `EditSession.commit`). */}
          <div className="StrataKitPropertiesWidget-visuallyHidden" role="status">
            {session.announcement ? <span key={session.announcement.id}>{session.announcement.text}</span> : null}
          </div>
        </div>
      </NavigationEditorContext.Provider>
    </BisCoreIconProvider>
  );
}

/** Own properties of the element are at the root, without a header. */
function hasNoRootHeader(category: PropertyCategoryModel) {
  return category.id === TARGET_CATEGORY_ID;
}

/** All properties of elements shown separately: a tree for each element, with the element's properties in it. */
function createSeparateScope(props: {
  elementViewModels: PropertiesViewModel[];
  includeRelatedElements: boolean;
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  savedValues: ReadonlyMap<string, EditorValue>;
  savedItems: ReadonlyMap<string, string[]>;
}): Scope {
  const { elementViewModels, includeRelatedElements, instanceLabels, classLabels } = props;
  const elements = elementViewModels.map((elementViewModel) => ({
    key: elementViewModel.instanceKeys[0],
    categories: createAllScope({ viewModel: elementViewModel, includeRelatedElements }).categories,
  }));
  return {
    label: translate("scopes.all"),
    categories: withSavedChanges({
      categories: createElementTrees({ elements, instanceLabels, classLabels }),
      savedValues: props.savedValues,
      savedItems: props.savedItems,
      elementKeys: elements.map((element) => element.key),
    }),
  };
}

/** All properties of elements shown by class: a list for each class, with properties of its elements merged. */
function createGroupedScope(props: {
  groups: ElementGroup[];
  includeRelatedElements: boolean;
  classLabels: Map<string, string>;
  savedValues: ReadonlyMap<string, EditorValue>;
  savedItems: ReadonlyMap<string, string[]>;
}): Scope {
  const { includeRelatedElements, classLabels } = props;
  const groups = props.groups.map((group) => ({
    keys: group.keys,
    categories: createAllScope({ viewModel: group.viewModel, includeRelatedElements }).categories,
  }));
  return {
    label: translate("scopes.all"),
    categories: withSavedChanges({
      categories: createClassTrees({ groups, classLabels }),
      savedValues: props.savedValues,
      savedItems: props.savedItems,
      elementKeys: groups.flatMap((group) => group.keys),
    }),
  };
}

/** Shows saved items of arrays, and saved values, like values loaded from the iModel. */
function withSavedChanges(props: {
  categories: PropertyCategoryModel[];
  savedValues: ReadonlyMap<string, EditorValue>;
  savedItems: ReadonlyMap<string, string[]>;
  elementKeys: Key[];
}): PropertyCategoryModel[] {
  const { savedValues, savedItems, elementKeys } = props;
  const categories =
    savedItems.size > 0
      ? withEditableStructures({
          categories: props.categories,
          getItems: (row) => findSavedItems(savedItems, row, elementKeys),
          editing: false,
        })
      : props.categories;
  return withSavedValues({ categories, savedValues, elementKeys });
}

function createAllScope(props: { viewModel: PropertiesViewModel; includeRelatedElements: boolean }): Scope {
  const { viewModel, includeRelatedElements } = props;
  return {
    label: translate("scopes.all"),
    categories: expandGroups(
      includeRelatedElements
        ? getCategoriesWithRelatedElements(viewModel, translate("related-elements"))
        : viewModel.categories,
    ),
  };
}

/**
 * Groups are expanded by default, so all properties can be read without clicking, and it's the properties that tell
 * what's in a group. Structs and arrays stay collapsed, showing a preview of what's inside, as they're values of their
 * own, often long ones.
 */
function expandGroups(categories: PropertyCategoryModel[]): PropertyCategoryModel[] {
  return categories.map((category) => ({
    ...category,
    defaultExpanded: true,
    childCategories: expandGroups(category.childCategories),
  }));
}
