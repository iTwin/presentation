/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { beforeAll, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { Icon, Root } from "@stratakit/mui";
import { TreeActionBase } from "../../presentation-hierarchies-react/stratakit/TreeAction.js";
import { StrataKitTreeRenderer } from "../../presentation-hierarchies-react/stratakit/TreeRenderer.js";
import { createTreeNode } from "../components/TestUtils.js";

import placeholderSvg from "@stratakit/icons/placeholder.svg";

import type {} from "presentation-performance-test-utilities/reporter";
import type { ComponentProps } from "react";

const TREE_ID = "performance-tree";
const ROW_HEIGHT = 28;
const ROWS_PER_PAGE = 1000;

const noop = () => {};

let renderedRows = 0;

const treeProps: Omit<ComponentProps<typeof StrataKitTreeRenderer>, "rootNodes"> = {
  id: TREE_ID,
  treeLabel: "Performance tree",
  expandNode: noop,
  selectNodes: noop,
  isNodeSelected: () => false,
  reloadTree: noop,
  getHierarchyLevelDetails: () => undefined,
  getTreeItemProps: () => {
    ++renderedRows;
    return { decorations: <Icon href={placeholderSvg} /> };
  },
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
    await render(
      <Root colorScheme="light">
        <div style={{ width: 400, height: ROWS_PER_PAGE * ROW_HEIGHT }}>
          <StrataKitTreeRenderer {...treeProps} rootNodes={rootNodes} />
        </div>
      </Root>,
    );
    const scrollElement = document.getElementById(TREE_ID)!;
    const renderedRowsBefore = renderedRows;

    scrollElement.scrollTop = scrollElement.clientHeight;
    const start = performance.now();
    // new rows are rendered synchronously in the scroll handler
    scrollElement.dispatchEvent(new Event("scroll"));
    task.meta.duration = Math.round(performance.now() - start);

    expect(renderedRows - renderedRowsBefore).toBe(ROWS_PER_PAGE);
  });
});
