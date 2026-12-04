/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { beforeAll, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { StrataKitTreeRenderer, TreeActionBase } from "@itwin/presentation-hierarchies-react/stratakit";
import { Icon, Root } from "@stratakit/mui";

import placeholderSvg from "@stratakit/icons/placeholder.svg";

import type { ComponentProps } from "react";
import type { HierarchyNode } from "@itwin/presentation-hierarchies";
import type { TreeNode } from "@itwin/presentation-hierarchies-react";

const TREE_ID = "performance-tree";
/** Height of a tree row, in pixels. */
const ROW_HEIGHT = 28;
/** Number of rows that fit into the viewport of the tree. */
const ROWS_PER_PAGE = 1000;

const noop = () => {};

/** Number of times a row got rendered for a node. */
let rowRenders = 0;

const treeProps: Omit<ComponentProps<typeof StrataKitTreeRenderer>, "rootNodes"> = {
  id: TREE_ID,
  treeLabel: "Performance tree",
  expandNode: noop,
  selectNodes: noop,
  isNodeSelected: () => false,
  reloadTree: noop,
  getHierarchyLevelDetails: () => undefined,
  getTreeItemProps: () => {
    ++rowRenders;
    return { decorations: <Icon href={placeholderSvg} /> };
  },
  getInlineActions: () => [
    <TreeActionBase key="action-1" label="Action 1" icon={placeholderSvg} onClick={noop} />,
    <TreeActionBase key="action-2" label="Action 2" icon={placeholderSvg} onClick={noop} />,
  ],
  getMenuActions: () => [<TreeActionBase key="menu-action" label="Menu action" icon={placeholderSvg} onClick={noop} />],
};

function createTreeNode(props: Pick<TreeNode, "id" | "label"> & Partial<TreeNode>): TreeNode {
  return {
    children: [],
    isExpanded: false,
    isLoading: false,
    isFilterable: false,
    isFiltered: false,
    nodeData: {} as HierarchyNode,
    errors: [],
    ...props,
  };
}

// 100 expanded parents with 99 children each, and an error on the first child of every parent
const rootNodes = Array.from({ length: 100 }, (_, parentIndex) =>
  createTreeNode({
    id: `parent-${parentIndex}`,
    label: `Parent ${parentIndex}`,
    isExpanded: true,
    children: Array.from({ length: 99 }, (_child, childIndex) =>
      createTreeNode({
        id: `child-${parentIndex}-${childIndex}`,
        label: `Child ${parentIndex}-${childIndex}`,
        errors:
          childIndex === 0 ? [{ id: `error-${parentIndex}`, type: "Generic", message: "Something went wrong" }] : [],
      }),
    ),
  }),
);

describe("StrataKitTreeRenderer", () => {
  beforeAll(async () => {
    await document.fonts.ready;
  });

  it(`renders ${ROWS_PER_PAGE} new nodes when scrolling by a page`, async ({ task }) => {
    await render(
      <Root colorScheme="light">
        <div style={{ width: 400, height: ROWS_PER_PAGE * ROW_HEIGHT }}>
          <StrataKitTreeRenderer {...treeProps} rootNodes={rootNodes} />
        </div>
      </Root>,
    );
    const scrollElement = document.getElementById(TREE_ID)!;
    const rowRendersBefore = rowRenders;

    scrollElement.scrollTop = scrollElement.clientHeight;
    const start = performance.now();
    // the tree renders synchronously when handling scroll events, so this measures rendering without waiting for frames
    scrollElement.dispatchEvent(new Event("scroll"));
    task.meta.duration = Math.round(performance.now() - start);

    expect(rowRenders - rowRendersBefore).toBe(ROWS_PER_PAGE);
  });
});
