/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useRef, useState } from "react";
import { FormControlLabel, IconButton, Switch, Typography } from "@mui/material";
import { svgRowsCollapseAll } from "@stratakit/icons/rows-collapse-all";
import { svgRowsExpandAll } from "@stratakit/icons/rows-expand-all";
import { Icon } from "@stratakit/mui";
import { compactGroups } from "../CompactGroups";
import { DifferencesBar } from "../DifferencesBar";
import {
  findSavedItems,
  InstanceOptionsContext,
  useEditSession,
  withEditableStructures,
  withSavedValues,
} from "../Editing";
import {
  canShowByClass,
  canShowByIModel,
  collectVaryingPinIds,
  createClassTrees,
  createElementTrees,
  createIModelTrees,
  filterByPinIds,
  splitVaryingValues,
  useElementGroups,
} from "../ElementViews";
import { getInstanceKeyString, useInstanceOptionsLoader } from "../InstanceLabels";
import { findPinnedRows } from "../PinnedProperties";
import { getCategoriesWithRelatedElements, TARGET_CATEGORY_ID } from "../PropertiesViewModel";
import { countProperties, filterCategories, PropertyList } from "../PropertyList";
import { FilterField, usePropertyListState } from "../PropertyListState";
import { getElementIModels } from "../SimulatedIModel";
import { translate } from "../Translate";
import { usePersistedState } from "../UsePropertiesData";
import { CompactRows, RelatedChips, SummarySection } from "./MainSections";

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
  const { pinned, hideEmptyValues, instanceLabels } = props;
  const listState = usePropertyListState();
  const session = useEditSession({ elementKeys: props.viewModel.instanceKeys, saved: props.savedChanges });
  const [isEditing, setIsEditing] = usePersistedState("editing", false);
  const listRef = useRef<PropertyListHandle>(null);
  // A value to edit, once its field is shown (see `startEditing`).
  const pendingEditPinId = useRef<string>(undefined);
  useEffect(() => {
    if (isEditing && pendingEditPinId.current !== undefined) {
      listRef.current?.revealRow(pendingEditPinId.current);
      pendingEditPinId.current = undefined;
    }
  }, [isEditing]);
  const startEditing = (pinId: string) => {
    pendingEditPinId.current = pinId;
    setIsEditing(true);
  };
  const changeEditing = (editing: boolean) => {
    // Valid typed in values are committed when their field loses focus, before this, so only invalid ones are dropped.
    if (!editing) {
      session.cancelAll();
    }
    setIsEditing(editing);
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
  const loadInstanceOptions = useInstanceOptionsLoader(props.loader.imodelAccess);
  const classNames = useMemo(
    () => [...new Set(viewModel.instanceKeys.map((key) => key.className))],
    [viewModel.instanceKeys],
  );
  const isMultiSelection = viewModel.instanceKeys.length > 1;
  // "By class" is offered when it differs from both merged and separate: there are several classes, and a class has
  // several elements. "By iModel" is offered when elements are of several iModels. Unless the user chose a view,
  // elements of different iModels are shown by iModel, as iModels are separate sources, whose classes may differ even
  // if named the same, and elements of different classes are shown by class, or separately when every class has one
  // element, as properties common to elements of different classes are few, and mostly "Varies".
  const byClassAvailable = canShowByClass(viewModel.instanceKeys);
  const byIModelAvailable = canShowByIModel(viewModel.instanceKeys, props.getIModelName);
  const views: ElementsView[] = [
    "merged",
    ...(byClassAvailable ? ["class" as const] : []),
    ...(byIModelAvailable ? ["imodel" as const] : []),
    "separate",
  ];
  const [chosenView, setChosenView] = usePersistedState<ElementsView | "auto">("elements-view-choice", "auto");
  const preferredView =
    chosenView !== "auto"
      ? chosenView
      : byIModelAvailable
        ? "imodel"
        : byClassAvailable
          ? "class"
          : classNames.length > 1
            ? "separate"
            : "merged";
  const elementsView = views.includes(preferredView) ? preferredView : "merged";
  const elementGroups = useElementGroups({
    content: props.content,
    loader: props.loader,
    groupBy:
      !isMultiSelection || elementsView === "merged"
        ? undefined
        : elementsView === "separate"
          ? "element"
          : elementsView,
    getIModelName: props.getIModelName,
  });
  // Elements are shown merged until the properties of their groups are loaded.
  const shownView: ElementsView = elementGroups ? elementsView : "merged";
  const isSeparate = shownView === "separate";
  const varyingPinIds = useMemo(() => collectVaryingPinIds(viewModel.categories), [viewModel]);
  const { filter, deferredFilter } = listState;
  const [onlyDifferences, setOnlyDifferences] = useState(false);

  const getCount = (categories: PropertyCategoryModel[], countFilter: string, onlyVarying = false) =>
    filterCategories({
      // Separately shown elements don't have "Varies" values, so their differing properties are picked by pin ID.
      categories: isSeparate && onlyVarying ? filterByPinIds(categories, varyingPinIds) : categories,
      filter: countFilter,
      hideEmptyValues,
      instanceLabels,
      onlyVarying: !isSeparate && onlyVarying,
    }).reduce((count, category) => count + countProperties(category), 0);
  // While searching, related elements are listed too, so they can be found. Otherwise they're shown on top.
  const scope = useMemo(() => {
    const includeRelatedElements = !!deferredFilter;
    const saved = { savedValues: session.savedValues, savedItems: session.savedItems };
    return elementGroups && elementsView === "separate"
      ? createSeparateScope({
          elementViewModels: elementGroups.map((group) => group.viewModel),
          includeRelatedElements,
          instanceLabels,
          classLabels: props.classLabels,
          getIModelName: props.getIModelName,
          ...saved,
        })
      : elementGroups && (elementsView === "class" || elementsView === "imodel")
        ? createGroupedScope({
            groups: elementGroups,
            byIModel: elementsView === "imodel",
            includeRelatedElements,
            classLabels: props.classLabels,
            getIModelName: props.getIModelName,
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
    props.getIModelName,
    session.savedValues,
    session.savedItems,
  ]);
  const total = getCount(scope.categories, "");
  const shownCount =
    deferredFilter || onlyDifferences ? getCount(scope.categories, deferredFilter, onlyDifferences) : total;

  const pinnedRows = useMemo(
    () =>
      findPinnedRows(
        filterCategories({ categories: viewModel.categories, filter: "", hideEmptyValues, instanceLabels }),
        pinned.ids,
      ),
    [viewModel, pinned.ids, hideEmptyValues, instanceLabels],
  );
  const showHeader = !filter && !onlyDifferences;
  const header = showHeader ? (
    <>
      {pinnedRows.length > 0 ? (
        <SummarySection title={translate("pinned-category")}>
          <CompactRows {...props} rows={pinnedRows} />
        </SummarySection>
      ) : null}
      {/* Related elements of all elements together are of a merged list only; grouped elements have their own links. */}
      {shownView === "merged" ? <RelatedChips {...props} /> : null}
    </>
  ) : undefined;

  // Merged elements of different iModels tell their iModel wherever they're listed, e.g. in breakdowns of differing
  // values. Separately shown elements tell it in their headers.
  const listInstanceLabels = useMemo(
    () => withIModelNames({ instanceLabels, keys: viewModel.instanceKeys, getIModelName: props.getIModelName }),
    [instanceLabels, viewModel.instanceKeys, props.getIModelName],
  );
  // While editing merged elements, differing values expand into a field for each element. While editing, structs
  // without values expand into their members, and arrays into their items, with a row that adds an item.
  const shownCategories = isSeparate
    ? onlyDifferences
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
  return (
    <InstanceOptionsContext.Provider value={loadInstanceOptions}>
      <div className="StrataKitPropertiesWidget-main">
        <div className="StrataKitPropertiesWidget-toolbar">
          <FilterField
            value={filter}
            onChange={listState.changeFilter}
            placeholder={translate("find-property-placeholder")}
          />
          <IconButton
            size="small"
            label={translate("expand-all")}
            onClick={() => listState.setAllExpanded(scope.categories, true)}
          >
            <Icon href={svgRowsExpandAll} />
          </IconButton>
          <IconButton
            size="small"
            label={translate("collapse-all")}
            onClick={() => listState.setAllExpanded(scope.categories, false)}
          >
            <Icon href={svgRowsCollapseAll} />
          </IconButton>
          <FormControlLabel
            className="StrataKitPropertiesWidget-editSwitch"
            control={<Switch checked={isEditing} onChange={(e) => changeEditing(e.target.checked)} />}
            label={translate("edit-mode")}
          />
        </div>
        {isMultiSelection ? (
          <DifferencesBar
            // Differences by class, or by iModel, are between elements of the same class (and iModel).
            categories={shownView === "class" || shownView === "imodel" ? scope.categories : viewModel.categories}
            hideEmptyValues={hideEmptyValues}
            instanceLabels={instanceLabels}
            checked={onlyDifferences}
            onChange={setOnlyDifferences}
            view={elementsView}
            views={views}
            onViewChange={setChosenView}
          />
        ) : null}
        {(deferredFilter || onlyDifferences) && shownCount === 0 && total > 0 ? (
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
            onlyVarying={!isSeparate && onlyDifferences}
            hideEmptyValues={hideEmptyValues}
            expansion={listState.expansion}
            onExpansionChange={listState.onExpansionChange}
            instanceLabels={listInstanceLabels}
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
    </InstanceOptionsContext.Provider>
  );
}

/** Own properties of the element are at the root, without a header. */
function hasNoRootHeader(category: PropertyCategoryModel) {
  return category.id === TARGET_CATEGORY_ID;
}

/**
 * Labels of instances, where labels of the given elements tell their iModel, e.g. "Pump [3-1] (Plant B)", when they're
 * of different iModels. Labels of other instances, e.g. ones that links point to, stay as they are.
 */
function withIModelNames(props: {
  instanceLabels: Map<string, string>;
  keys: Key[];
  getIModelName: (key: Key) => string;
}): Map<string, string> {
  const { instanceLabels, keys, getIModelName } = props;
  if (getElementIModels(keys, getIModelName).length < 2) {
    return instanceLabels;
  }
  const result = new Map(instanceLabels);
  keys.forEach((key) => {
    const keyString = getInstanceKeyString(key);
    result.set(
      keyString,
      translate("element-in-imodel", { label: instanceLabels.get(keyString) || key.id, name: getIModelName(key) }),
    );
  });
  return result;
}

/** All properties of elements shown separately: a tree for each element, with the element's properties in it. */
function createSeparateScope(props: {
  elementViewModels: PropertiesViewModel[];
  includeRelatedElements: boolean;
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  getIModelName: (key: Key) => string;
  savedValues: ReadonlyMap<string, EditorValue>;
  savedItems: ReadonlyMap<string, string[]>;
}): Scope {
  const { elementViewModels, includeRelatedElements, instanceLabels, classLabels, getIModelName } = props;
  const elements = elementViewModels.map((elementViewModel) => ({
    key: elementViewModel.instanceKeys[0],
    categories: createAllScope({ viewModel: elementViewModel, includeRelatedElements }).categories,
  }));
  return {
    label: translate("scopes.all"),
    categories: withSavedChanges({
      categories: createElementTrees({ elements, instanceLabels, classLabels, getIModelName }),
      savedValues: props.savedValues,
      savedItems: props.savedItems,
      elementKeys: elements.map((element) => element.key),
    }),
  };
}

/**
 * All properties of elements shown by class: a list for each class, with properties of its elements merged, or by
 * iModel: a tree for each iModel, with such lists of its classes in it.
 */
function createGroupedScope(props: {
  groups: ElementGroup[];
  byIModel: boolean;
  includeRelatedElements: boolean;
  classLabels: Map<string, string>;
  getIModelName: (key: Key) => string;
  savedValues: ReadonlyMap<string, EditorValue>;
  savedItems: ReadonlyMap<string, string[]>;
}): Scope {
  const { includeRelatedElements, classLabels, getIModelName } = props;
  const groups = props.groups.map((group) => ({
    keys: group.keys,
    categories: createAllScope({ viewModel: group.viewModel, includeRelatedElements }).categories,
  }));
  return {
    label: translate("scopes.all"),
    categories: withSavedChanges({
      categories: props.byIModel
        ? createIModelTrees({ groups, classLabels, getIModelName })
        : createClassTrees({ groups, classLabels, getIModelName }),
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
