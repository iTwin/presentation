/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { beforeAll, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { Icon, Root } from "@stratakit/mui";
import { TreeActionBase } from "../../presentation-hierarchies-react/stratakit/TreeAction.js";
import { StrataKitTreeRenderer } from "../../presentation-hierarchies-react/stratakit/TreeRenderer.js";

import placeholderSvg from "@stratakit/icons/placeholder.svg";

import type {} from "presentation-performance-test-utilities/reporter";
import type { ComponentProps } from "react";
import type { HierarchyNode } from "@itwin/presentation-hierarchies";
import type { TreeNode } from "../../presentation-hierarchies-react/TreeNode.js";

const TREE_ID = "performance-tree";
const ROW_HEIGHT = 28;
const ROWS_PER_PAGE = 1000;
const SAMPLE_COUNT = 5;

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

  it(`renders ${ROWS_PER_PAGE} new nodes when scrolling by a page`, async ({ task }) => {
    const durations: number[] = [];
    for (let i = 0; i < SAMPLE_COUNT; ++i) {
      durations.push(await measurePageScroll());
    }
    task.meta.duration = Math.round(median(durations));
  });
});

async function measurePageScroll() {
  let renderedRows = 0;
  const { unmount } = await render(
    <Root colorScheme="light">
      <div style={{ width: 400, height: ROWS_PER_PAGE * ROW_HEIGHT }}>
        <StrataKitTreeRenderer
          {...treeProps}
          rootNodes={rootNodes}
          getTreeItemProps={() => {
            ++renderedRows;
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
  gc?.();

  const scrollContainer = document.getElementById(TREE_ID)!;
  const renderedRowsBefore = renderedRows;
  scrollContainer.scrollTop = scrollContainer.clientHeight;
  const start = performance.now();
  // new rows are rendered synchronously in the scroll handler
  scrollContainer.dispatchEvent(new Event("scroll"));
  const duration = performance.now() - start;

  expect(renderedRows - renderedRowsBefore).toBe(ROWS_PER_PAGE);
  await unmount();
  return duration;
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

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
