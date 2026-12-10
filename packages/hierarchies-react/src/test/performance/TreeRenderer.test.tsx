/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { run } from "presentation-performance-test-utilities/utils";
import { beforeAll, describe, expect } from "vitest";
import { render } from "vitest-browser-react";
import { Icon, Root } from "@stratakit/mui";
import { TreeActionBase } from "../../presentation-hierarchies-react/stratakit/TreeAction.js";
import { StrataKitTreeRenderer } from "../../presentation-hierarchies-react/stratakit/TreeRenderer.js";

import placeholderSvg from "@stratakit/icons/placeholder.svg";

import type { ComponentProps } from "react";
import type { HierarchyNode } from "@itwin/presentation-hierarchies";
import type { TreeNode } from "../../presentation-hierarchies-react/TreeNode.js";

const TREE_ID = "performance-tree";
const ROW_HEIGHT = 28;
const ROWS_PER_PAGE = 1000;

const noop = () => {};

const treeProps: Omit<ComponentProps<typeof StrataKitTreeRenderer>, "rootNodes" | "getTreeItemProps"> = {
  id: TREE_ID,
  treeLabel: "Performance tree",
  expandNode: noop,
  selectNodes: noop,
  isNodeSelected: () => false,
  reloadTree: noop,
  getHierarchyLevelDetails: () => undefined,
  getInlineActions: () => [
    <TreeActionBase key="action-1" label="Action 1" icon={placeholderSvg} onClick={noop} />,
    <TreeActionBase key="action-2" label="Action 2" icon={placeholderSvg} onClick={noop} />,
  ],
  getMenuActions: () => [<TreeActionBase key="menu-action" label="Menu action" icon={placeholderSvg} onClick={noop} />],
};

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

  run({
    testName: `renders ${ROWS_PER_PAGE} new nodes when scrolling by a page`,
    setup: async () => {
      const counter = { renderedRows: 0 };
      const { unmount } = await render(
        <Root colorScheme="light">
          <div style={{ width: 400, height: ROWS_PER_PAGE * ROW_HEIGHT }}>
            <StrataKitTreeRenderer
              {...treeProps}
              rootNodes={rootNodes}
              getTreeItemProps={() => {
                ++counter.renderedRows;
                return { decorations: <Icon href={placeholderSvg} /> };
              }}
            />
          </div>
        </Root>,
      );
      // let the initial render settle
      for (let i = 0; i < 2; ++i) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { counter, unmount, scrollContainer: document.getElementById(TREE_ID)! };
    },
    test: ({ counter, scrollContainer }) => {
      const renderedRowsBefore = counter.renderedRows;
      // each iteration scrolls to the next page
      scrollContainer.scrollTop += scrollContainer.clientHeight;
      // new rows are rendered synchronously in the scroll handler
      scrollContainer.dispatchEvent(new Event("scroll"));
      expect(counter.renderedRows - renderedRowsBefore).toBe(ROWS_PER_PAGE);
    },
    cleanup: async ({ unmount }) => unmount(),
  });
});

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
