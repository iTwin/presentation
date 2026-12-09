/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import { CLASS_NAMES } from "../../../../tree-definitions/shared/ClassNameDefinitions.js";
import { CategoriesTreeNode } from "../../../../tree-definitions/trees/categories-tree/CategoriesTreeNode.js";

import type { HierarchyNode } from "@itwin/presentation-hierarchies";

describe("CategoriesTreeNode", () => {
  const createNode = (type?: string): HierarchyNode => ({
    key: { type: "instances", instanceKeys: [] },
    parentKeys: [],
    label: "",
    children: false,
    extendedData: type ? { type } : {},
  });

  const unknownNode = createNode();
  const categoryNode = createNode("category");
  const subCategoryNode = createNode("sub-category");
  const definitionContainerNode = createNode("definition-container");
  const modelNode = createNode("model");
  const elementNode = createNode("element");
  const classGroupingNode: HierarchyNode = {
    key: { type: "class-grouping", className: CLASS_NAMES.GeometricElement3d },
    parentKeys: [],
    label: "",
    children: false,
    groupedInstanceKeys: [],
    extendedData: {},
  };

  it("identifies category nodes", () => {
    expect(CategoriesTreeNode.isCategoryNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isCategoryNode(categoryNode)).toBe(true);
    expect(CategoriesTreeNode.isCategoryNode(subCategoryNode)).toBe(false);
    expect(CategoriesTreeNode.isCategoryNode(definitionContainerNode)).toBe(false);
    expect(CategoriesTreeNode.isCategoryNode(classGroupingNode)).toBe(false);
  });

  it("identifies sub-category nodes", () => {
    expect(CategoriesTreeNode.isSubCategoryNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isSubCategoryNode(categoryNode)).toBe(false);
    expect(CategoriesTreeNode.isSubCategoryNode(subCategoryNode)).toBe(true);
    expect(CategoriesTreeNode.isSubCategoryNode(definitionContainerNode)).toBe(false);
    expect(CategoriesTreeNode.isSubCategoryNode(classGroupingNode)).toBe(false);
  });

  it("identifies definition container nodes", () => {
    expect(CategoriesTreeNode.isDefinitionContainerNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isDefinitionContainerNode(categoryNode)).toBe(false);
    expect(CategoriesTreeNode.isDefinitionContainerNode(subCategoryNode)).toBe(false);
    expect(CategoriesTreeNode.isDefinitionContainerNode(definitionContainerNode)).toBe(true);
    expect(CategoriesTreeNode.isDefinitionContainerNode(classGroupingNode)).toBe(false);
  });

  it("identifies model nodes", () => {
    expect(CategoriesTreeNode.isModelNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isModelNode(categoryNode)).toBe(false);
    expect(CategoriesTreeNode.isModelNode(modelNode)).toBe(true);
    expect(CategoriesTreeNode.isModelNode(elementNode)).toBe(false);
    expect(CategoriesTreeNode.isModelNode(classGroupingNode)).toBe(false);
  });

  it("identifies element nodes", () => {
    expect(CategoriesTreeNode.isElementNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isElementNode(categoryNode)).toBe(false);
    expect(CategoriesTreeNode.isElementNode(modelNode)).toBe(false);
    expect(CategoriesTreeNode.isElementNode(elementNode)).toBe(true);
    expect(CategoriesTreeNode.isElementNode(classGroupingNode)).toBe(false);
  });

  it("identifies element class grouping nodes", () => {
    expect(CategoriesTreeNode.isElementClassGroupingNode(unknownNode)).toBe(false);
    expect(CategoriesTreeNode.isElementClassGroupingNode(categoryNode)).toBe(false);
    expect(CategoriesTreeNode.isElementClassGroupingNode(classGroupingNode)).toBe(true);
  });

  it("returns the type of tree nodes and `undefined` for unknown nodes", () => {
    expect(CategoriesTreeNode.getType(categoryNode)).toBe("category");
    expect(CategoriesTreeNode.getType(subCategoryNode)).toBe("sub-category");
    expect(CategoriesTreeNode.getType(definitionContainerNode)).toBe("definition-container");
    expect(CategoriesTreeNode.getType(modelNode)).toBe("model");
    expect(CategoriesTreeNode.getType(elementNode)).toBe("element");
    expect(CategoriesTreeNode.getType(classGroupingNode)).toBe("elements-class-group");
    expect(CategoriesTreeNode.getType(unknownNode)).toBeUndefined();
  });
});
