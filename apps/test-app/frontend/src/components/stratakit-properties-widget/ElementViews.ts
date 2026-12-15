/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from "react";
import { getInstanceKeyString } from "./InstanceLabels";
import { createPropertiesViewModel, moveRow, TARGET_CATEGORY_ID } from "./PropertiesViewModel";
import { getPinId } from "./PropertyList";
import { getElementIModels } from "./SimulatedIModel";
import { translate } from "./Translate";

import type { Content } from "@itwin/presentation-content-react";
import type { DeepReadonly, InstanceKey } from "@itwin/presentation-shared";
import type { PropertiesViewModel, PropertyCategoryModel, PropertyRowModel } from "./PropertiesViewModel";
import type { PropertiesLoader } from "./UsePropertiesData";

type Key = DeepReadonly<InstanceKey>;

/**
 * How properties of multiple elements are shown: merged into one list, where values that differ show "Varies", by
 * class, as a list for each class, with its elements merged, by iModel, as a tree for each iModel, with its classes
 * in it, or separately, as a tree of properties for each element.
 */
export type ElementsView = "merged" | "class" | "imodel" | "separate";

/** Elements whose properties are shown together, and the view model of their properties. */
export interface ElementGroup {
  keys: Key[];
  viewModel: PropertiesViewModel;
}

/**
 * Creates view models of groups of elements of the content, for showing them by class (`"class"`), by class within
 * their iModel (`"imodel"`), or separately (`"element"`), or `undefined` while they're loaded, or when not grouping.
 * Elements shown separately have all of their properties, rather than only properties common to all elements. Groups
 * are in the order of their first element.
 */
export function useElementGroups(props: {
  content: Content;
  loader: PropertiesLoader;
  groupBy: "element" | "class" | "imodel" | undefined;
  getIModelName: (key: Key) => string;
}): ElementGroup[] | undefined {
  const { content, loader, groupBy, getIModelName } = props;
  const [state, setState] = useState<{ content: Content; groupBy: string; groups: ElementGroup[] }>();
  useEffect(() => {
    if (!groupBy || content.items.length < 2) {
      return undefined;
    }
    const itemGroups = new Map<string, Content["items"]>();
    for (const item of content.items) {
      const { primaryKey } = item;
      const groupKey =
        groupBy === "class"
          ? primaryKey.className
          : groupBy === "imodel"
            ? `${getIModelName(primaryKey)}\n${primaryKey.className}`
            : getInstanceKeyString(primaryKey);
      itemGroups.set(groupKey, [...(itemGroups.get(groupKey) ?? []), item]);
    }
    let cancelled = false;
    Promise.all(
      [...itemGroups.values()].map(async (items) => ({
        keys: items.map((item) => item.primaryKey),
        viewModel: await createPropertiesViewModel({
          descriptor: content.descriptor,
          items,
          formatter: loader.formatter,
          schemaProvider: loader.imodelAccess,
          options: { ...loader.options, fields: groupBy === "element" ? "all" : loader.options.fields },
        }),
      })),
    ).then(
      (groups) => !cancelled && setState({ content, groupBy, groups }),
      () => !cancelled && setState(undefined),
    );
    return () => {
      cancelled = true;
    };
  }, [content, loader, groupBy, getIModelName]);
  return groupBy && state?.content === content && state.groupBy === groupBy ? state.groups : undefined;
}

/**
 * Showing elements by class is worth it when there are elements of different classes, and some class has more than one
 * element; otherwise it's the same as showing them merged, or separately.
 */
export function canShowByClass(keys: Key[]): boolean {
  const counts = getClassCounts(keys);
  return counts.size > 1 && [...counts.values()].some((count) => count > 1);
}

/** Showing elements by iModel is worth it when they're of different iModels. */
export function canShowByIModel(keys: Key[], getIModelName: (key: Key) => string): boolean {
  return getElementIModels(keys, getIModelName).length > 1;
}

/** Numbers of elements of every class, in the order of their first elements. */
export function getClassCounts(keys: Key[]): Map<string, number> {
  const counts = new Map<string, number>();
  keys.forEach((key) => counts.set(key.className, (counts.get(key.className) ?? 0) + 1));
  return counts;
}

/**
 * Puts categories of each element under a category of its own, labeled with the element's label, so that elements
 * are shown as separate trees. The element's own properties are right under it. IDs are made unique per element,
 * while pin IDs stay the same, so that pins and other favorites apply to all elements, and rows are of their element
 * (see `PropertyRowModel.elementKey`), so that editing them changes their element only.
 *
 * When elements are of different iModels, elements of the same iModel are next to each other, and each element tells
 * its iModel.
 */
export function createElementTrees(props: {
  elements: Array<{ key: Key; categories: PropertyCategoryModel[] }>;
  instanceLabels: Map<string, string>;
  classLabels: Map<string, string>;
  getIModelName: (key: Key) => string;
}): PropertyCategoryModel[] {
  const { instanceLabels, classLabels, getIModelName } = props;
  const imodelNames = [...new Set(props.elements.map(({ key }) => getIModelName(key)))];
  const elements =
    imodelNames.length > 1
      ? [...props.elements].sort(
          (lhs, rhs) => imodelNames.indexOf(getIModelName(lhs.key)) - imodelNames.indexOf(getIModelName(rhs.key)),
        )
      : props.elements;
  return elements.flatMap(({ key, categories }) => {
    if (categories.length === 0) {
      return [];
    }
    const prefix = `element:${getInstanceKeyString(key)}`;
    const imodelName = getIModelName(key);
    return [
      {
        ...toTree({ categories, prefix, owner: { elementKey: key } }),
        label: instanceLabels.get(getInstanceKeyString(key)) || key.id,
        description: classLabels.get(key.className),
        elementKey: key,
        imodel:
          imodelNames.length > 1
            ? { text: imodelName, title: translate("source-imodel", { name: imodelName }) }
            : undefined,
      },
    ];
  });
}

/**
 * Puts categories of each class's elements, merged, under a category of the class, so that elements are shown by
 * class. Like separately shown elements (see `createElementTrees`), IDs are made unique per class, while pin IDs stay
 * the same, and rows are of the class's elements (see `PropertyRowModel.elementKeys`), so that editing them changes
 * these elements only. When elements are of different iModels, classes tell the iModels of their elements.
 */
export function createClassTrees(props: {
  groups: Array<{ keys: Key[]; categories: PropertyCategoryModel[] }>;
  classLabels: Map<string, string>;
  getIModelName: (key: Key) => string;
  /** Prefix of IDs of the classes, e.g. of the iModel they're in, so that a class of another iModel has other IDs. */
  idPrefix?: string;
}): PropertyCategoryModel[] {
  const { groups, classLabels, getIModelName, idPrefix = "" } = props;
  const allIModels = new Set(groups.flatMap(({ keys }) => keys.map(getIModelName)));
  return groups.flatMap(({ keys, categories }) => {
    if (categories.length === 0 || keys.length === 0) {
      return [];
    }
    const { className } = keys[0];
    const prefix = `${idPrefix}class:${className}`;
    const imodels = getElementIModels(keys, getIModelName);
    return [
      {
        ...toTree({ categories, prefix, owner: keys.length === 1 ? { elementKey: keys[0] } : { elementKeys: keys } }),
        label: getClassLabel(className, classLabels),
        description: className,
        classGroup: { className, instanceKeys: keys },
        summary: getElementsCountText(keys.length),
        imodel:
          allIModels.size > 1
            ? {
                text:
                  imodels.length === 1 ? imodels[0].name : translate("imodels-count", { number: `${imodels.length}` }),
                title: imodels
                  .map(({ name, count }) => translate("imodel-elements-count", { name, number: `${count}` }))
                  .join("\n"),
              }
            : undefined,
      },
    ];
  });
}

/**
 * Puts the classes of each iModel's elements under a category of the iModel, so that elements are shown by iModel:
 * iModels are the entry points, and in each of them, elements are shown by class (see `createClassTrees`), as classes
 * of different iModels may differ, even if they're named the same. An iModel whose elements are of a single class has
 * the class's properties right in it, and tells the class, rather than having a level of the class.
 */
export function createIModelTrees(props: {
  groups: Array<{ keys: Key[]; categories: PropertyCategoryModel[] }>;
  classLabels: Map<string, string>;
  getIModelName: (key: Key) => string;
}): PropertyCategoryModel[] {
  const { classLabels, getIModelName } = props;
  const imodels = new Map<string, Array<{ keys: Key[]; categories: PropertyCategoryModel[] }>>();
  for (const group of props.groups) {
    if (group.keys.length > 0) {
      const name = getIModelName(group.keys[0]);
      imodels.set(name, [...(imodels.get(name) ?? []), group]);
    }
  }
  return [...imodels].map(([name, groups]): PropertyCategoryModel => {
    const prefix = `imodel:${name}`;
    const keys = groups.flatMap((group) => group.keys);
    const imodelGroup = { name, instanceKeys: keys };
    if (groups.length === 1) {
      const [{ categories }] = groups;
      const className = keys[0].className;
      return {
        ...toTree({ categories, prefix, owner: keys.length === 1 ? { elementKey: keys[0] } : { elementKeys: keys } }),
        label: name,
        description: translate("source-imodel", { name }),
        imodelGroup,
        summary: translate("class-with-count", {
          class: getClassLabel(className, classLabels),
          count: getElementsCountText(keys.length),
        }),
      };
    }
    return {
      id: prefix,
      label: name,
      description: translate("source-imodel", { name }),
      rows: [],
      childCategories: createClassTrees({ groups, classLabels, getIModelName, idPrefix: `${prefix}/` }),
      defaultExpanded: true,
      imodelGroup,
      summary: getElementsCountText(keys.length),
    };
  });
}

function getClassLabel(className: string, classLabels: Map<string, string>) {
  return classLabels.get(className) || className.split(".").pop() || className;
}

function getElementsCountText(count: number) {
  return translate(count === 1 ? "one-element" : "elements-count", { number: `${count}` });
}

/** A category of a group of elements, with their own properties right under it, and other categories in it. */
function toTree(props: {
  categories: PropertyCategoryModel[];
  prefix: string;
  owner: { elementKey: Key } | { elementKeys: Key[] };
}): PropertyCategoryModel {
  const { categories, prefix, owner } = props;
  const target = categories.find((category) => category.id === TARGET_CATEGORY_ID);
  const others = categories.filter((category) => category !== target);
  return {
    id: prefix,
    label: "",
    rows: toElementRows(target?.rows ?? [], prefix, owner),
    childCategories: [...(target?.childCategories ?? []), ...others].map((category) =>
      toElementCategory(category, prefix, owner),
    ),
    defaultExpanded: true,
  };
}

type GroupOwner = { elementKey: Key } | { elementKeys: Key[] };

function toElementCategory(category: PropertyCategoryModel, prefix: string, owner: GroupOwner): PropertyCategoryModel {
  return {
    ...category,
    id: `${prefix}/${category.id}`,
    rows: toElementRows(category.rows, prefix, owner),
    childCategories: category.childCategories.map((child) => toElementCategory(child, prefix, owner)),
  };
}

function toElementRows(rows: PropertyRowModel[], prefix: string, owner: GroupOwner): PropertyRowModel[] {
  return rows.map((row) => moveRow(row, { fromId: "", toId: `${prefix}/`, ...owner }));
}

/**
 * Splits rows in breakdowns of differing values, which may be of multiple elements, into a row for each element, in
 * the order elements are shown, so that each element's value can be edited. Changing the differing value itself
 * changes all elements. Structs and arrays are split too, so that members and items of each element can be edited.
 */
export function splitVaryingValues(categories: PropertyCategoryModel[], elementKeys: Key[]): PropertyCategoryModel[] {
  const order = new Map(elementKeys.map((key, index) => [getInstanceKeyString(key), index]));
  const getOrder = (key: Key) => order.get(getInstanceKeyString(key)) ?? order.size;
  const mapRows = (rows: PropertyRowModel[]): PropertyRowModel[] =>
    rows.map((row) => {
      if (row.value.kind !== "varies" || !row.children?.some(isEditableBreakdownRow)) {
        return row.children ? { ...row, children: mapRows(row.children) } : row;
      }
      const children = row.children.flatMap((child) =>
        isEditableBreakdownRow(child)
          ? child.instancesWithValue.map((key) => ({
              row: {
                ...moveRow(child, {
                  fromId: child.id,
                  toId: `${row.id}/elements/${getInstanceKeyString(key)}`,
                  elementKey: key,
                }),
                pinId: getPinId(row),
                instancesWithValue: [key],
              },
              key,
            }))
          : [],
      );
      children.sort((lhs, rhs) => getOrder(lhs.key) - getOrder(rhs.key));
      return { ...row, children: children.map((child) => child.row) };
    });
  return categories.map((category) => ({
    ...category,
    rows: mapRows(category.rows),
    childCategories: splitVaryingValues(category.childCategories, elementKeys),
  }));
}

/** A row of one of differing values, which has an editor, or members or items that can be edited. */
function isEditableBreakdownRow(
  row: PropertyRowModel,
): row is PropertyRowModel & { instancesWithValue: NonNullable<PropertyRowModel["instancesWithValue"]> } {
  return !!row.instancesWithValue && (!!row.editor || !!row.itemTemplate || !!row.emptyMembers || !!row.children);
}

/** Pin IDs of properties whose values differ between elements, including members of structs. */
export function collectVaryingPinIds(categories: PropertyCategoryModel[]): Set<string> {
  const pinIds = new Set<string>();
  const visitRows = (rows: PropertyRowModel[]) =>
    rows.forEach((row) => {
      if (row.value.kind === "varies") {
        pinIds.add(getPinId(row));
      } else if (row.children) {
        visitRows(row.children);
      }
    });
  const visitCategories = (list: PropertyCategoryModel[]) =>
    list.forEach((category) => {
      visitRows(category.rows);
      visitCategories(category.childCategories);
    });
  visitCategories(categories);
  return pinIds;
}

/**
 * Keeps only properties with the given pin IDs, in their categories, along with structs and arrays they're members
 * of. Categories are expanded, as they only have the properties the user picked.
 */
export function filterByPinIds(
  categories: PropertyCategoryModel[],
  pinIds: ReadonlySet<string>,
): PropertyCategoryModel[] {
  const filterRows = (rows: PropertyRowModel[]): PropertyRowModel[] =>
    rows.flatMap((row) => {
      if (pinIds.has(getPinId(row))) {
        return [row];
      }
      const children = row.children ? filterRows(row.children) : [];
      return children.length > 0 ? [{ ...row, children }] : [];
    });
  return categories.flatMap((category) => {
    const rows = filterRows(category.rows);
    const childCategories = filterByPinIds(category.childCategories, pinIds);
    return rows.length > 0 || childCategories.length > 0
      ? [{ ...category, rows, childCategories, defaultExpanded: true }]
      : [];
  });
}
