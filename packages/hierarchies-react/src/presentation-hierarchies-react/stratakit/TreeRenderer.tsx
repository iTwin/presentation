/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { Tree } from "@stratakit/structures";
import { useVirtualizer } from "@tanstack/react-virtual";
import { isErrorBlockingExpansion, isPlaceholderItem, useErrorNodes, useFlatTreeItems } from "../FlatTreeNode.js";
import { useSelectionHandler } from "../UseSelectionHandler.js";
import { useEvent, useMergedRefs } from "../Utils.js";
import { TreeNodeLabelEditorOverlay } from "./LabelEditor.js";
import { TreeContextMenuProvider } from "./TreeContextMenu.js";
import { TreeErrorRenderer } from "./TreeErrorRenderer.js";
import { TreeNodeRenameContextProvider, useTreeNodeRenameContextValue } from "./TreeNodeRenameAction.js";
import { PlaceholderNode, StrataKitTreeNodeRenderer } from "./TreeNodeRenderer.js";

import type { ComponentProps, CSSProperties, FC, PropsWithoutRef, ReactElement, ReactNode, RefAttributes } from "react";
import type { VirtualItem } from "@tanstack/react-virtual";
import type { FlatTreeItem, FlatTreeNodeItem } from "../FlatTreeNode.js";
import type { TreeRendererProps } from "../Renderers.js";
import type { TreeNode } from "../TreeNode.js";
import type { SelectionMode } from "../UseSelectionHandler.js";
import type { TreeErrorRendererProps } from "./TreeErrorRenderer.js";
import type { RenameParameters, TreeNodeEditingProps } from "./TreeNodeRenameAction.js";
import type { StrataKitTreeItemProps, TreeNodeRendererProps } from "./TreeNodeRenderer.js";

/** @alpha */
interface TreeRendererOwnProps {
  id?: string;
  /**
   * A user friendly display label of the tree. Should be unique within the consuming application,
   * as it's used for accessibility purposes.
   */
  treeLabel: string;
  /** Active selection mode used by the tree. Defaults to `"single"`. */
  selectionMode?: SelectionMode;
  /** A render function for errors' display component. Defaults to `<TreeErrorRenderer />`. */
  errorRenderer?: (props: TreeErrorRendererProps) => ReactElement;
  /** Props that defines if current node supports editing. */
  getEditingProps?: (node: TreeNode) => TreeNodeEditingProps | undefined;

  /** Custom props for the root Tree component. */
  treeRootProps?: Partial<Omit<ComponentProps<typeof Tree.Root>, "style">>;

  /** A callback that returns tree item props for specific node. */
  getTreeItemProps?: (
    node: TreeNode,
  ) => Partial<Omit<StrataKitTreeItemProps, "selected" | "aria-level" | "aria-posinset" | "aria-setsize">>;

  /**
   * Callback that returns menu actions for tree item.
   * Must return an array of `<TreeActionBase />` or `<Divider />` elements.
   */
  getMenuActions?: (props: { targetNode: TreeNode; selectedNodes: TreeNode[] }) => ReactNode[];
  /**
   * Callback that returns inline actions for tree item.
   * Must return an array of `<TreeActionBase />` elements.
   * Max 2 items.
   */
  getInlineActions?: (props: { targetNode: TreeNode; selectedNodes: TreeNode[] }) => ReactNode[];
  /**
   * Callback that returns actions for tree item context menu.
   * Must return an array of `<TreeActionBase />` or `<Divider />` elements.
   */
  getContextMenuActions?: (props: { targetNode: TreeNode; selectedNodes: TreeNode[] }) => ReactNode[];
}

/** @alpha */
export interface StrataKitTreeRendererAttributes {
  /**
   * Opens rename mode for the first node that matches the given predicate. Node must be already loaded in the tree.
   * If the node is not visible (because its parent is collapsed), all parents will be expanded to make it visible and node will be scrolled into view.
   *
   * Returns "node-not-found" if no node matches the predicate, "success" if rename was initiated.
   */
  renameNode: (nodePredicate: (node: TreeNode) => boolean) => "node-not-found" | "success";
  /**
   * Scrolls the first node that matches the given predicate into view. Node must be already loaded in the tree.
   * If the node is under a collapsed parent or deep in the hierarchy, all its collapsed ancestors are expanded
   * to make it visible before scrolling to it.
   *
   * The optional `onComplete` callback is called with the target node after it's scrolled into view. A newer call
   * supersedes a pending one, whose `onComplete` is then never called.
   *
   * Returns "node-not-found" if no node matches the predicate or the matching node can't be displayed (e.g. one of its
   * ancestors has an error that blocks expansion), "success" if scrolling was initiated.
   */
  scrollToNode: (props: {
    nodePredicate: (node: TreeNode) => boolean;
    onComplete?: (node: TreeNode) => void;
  }) => "node-not-found" | "success";
}

/** @alpha */
type StrataKitTreeRendererProps = TreeRendererProps &
  Pick<TreeErrorRendererProps, "filterHierarchyLevel"> &
  TreeRendererOwnProps;

/**
 * A component that renders a tree using the `Tree` component from `@stratakit/structures`.
 *
 * @alpha
 */
export const StrataKitTreeRenderer: FC<
  PropsWithoutRef<StrataKitTreeRendererProps> & RefAttributes<StrataKitTreeRendererAttributes>
> = forwardRef<StrataKitTreeRendererAttributes, StrataKitTreeRendererProps>(
  function StrataKitTreeRenderer(props, forwardedRef) {
    const {
      id,
      rootNodes,
      selectNodes,
      selectionMode,
      expandNode,
      treeLabel,
      getHierarchyLevelDetails,
      filterHierarchyLevel,
      reloadTree,
      isNodeSelected,
      errorRenderer,
      treeRootProps,
      getContextMenuActions,
      getEditingProps,
      getInlineActions,
      getMenuActions,
      getTreeItemProps,
    } = props;
    const { handleNodeSelect } = useSelectionHandler({
      rootNodes,
      selectNodes,
      selectionMode: selectionMode ?? "single",
    });
    const flatItems = useFlatTreeItems(rootNodes);
    const errorNodes = useErrorNodes(rootNodes);
    const parentRef = useRef<HTMLDivElement>(null);
    const placeholderProps = usePlaceholderFocus(flatItems, parentRef);

    // oxlint-disable-next-line react-hooks/incompatible-library
    const virtualizer = useVirtualizer({
      count: flatItems.length,
      getScrollElement: () => parentRef.current,
      getItemKey: useCallback((index: number) => flatItems[index].id, [flatItems]),
      estimateSize: () => 28,
      overscan: 10,
      directDomUpdates: true,
      directDomUpdatesMode: "transform",
    });
    const items = virtualizer.getVirtualItems();
    const treeRootRef = useMergedRefs(treeRootProps?.ref, virtualizer.containerRef);
    const expandAndScrollToNode = useExpandAndScrollToNode({ rootNodes, flatItems, expandNode, virtualizer });

    const renameContext = useTreeNodeRenameContextValue({ getEditingProps });
    useImperativeHandle(forwardedRef, () => ({
      renameNode: (nodePredicate) =>
        expandAndScrollToNode({ nodePredicate, onComplete: (targetNode) => renameContext.startRename(targetNode) }),
      scrollToNode: expandAndScrollToNode,
    }));

    const cancelRename = renameContext.cancelRename;
    const isScrolling = virtualizer.isScrolling;
    useEffect(() => {
      if (isScrolling) {
        // cancel rename when scroll is initiated
        cancelRename();
      }
    }, [isScrolling, cancelRename]);

    const errorRendererProps: TreeErrorRendererProps = {
      treeLabel,
      errorNodes,
      scrollToNode: useEvent<TreeErrorRendererProps["scrollToNode"]>((node) =>
        expandAndScrollToNode({ nodePredicate: (n) => n.id === node.id }),
      ),
      getHierarchyLevelDetails,
      filterHierarchyLevel,
      reloadTree: useCallback<TreeErrorRendererProps["reloadTree"]>(
        ({ parentNodeId }) => reloadTree({ parentNodeId, state: "reset" }),
        [reloadTree],
      ),
    };

    const getSelectedNodes = useMemo(() => {
      let calculatedSelectedNodes: TreeNode[] | undefined;
      return () => {
        if (calculatedSelectedNodes === undefined) {
          calculatedSelectedNodes = flatItems
            .filter((item): item is FlatTreeNodeItem => !isPlaceholderItem(item) && isNodeSelected(item.id))
            .map((item) => item.node);
        }
        return calculatedSelectedNodes;
      };
    }, [flatItems, isNodeSelected]);

    const renameOverlayTarget = getRenameOverlayTarget({
      renameParameters: renameContext.renameParameters,
      items,
      flatItems,
    });

    return (
      <TreeContextMenuProvider>
        <ErrorRenderer {...errorRendererProps} errorRenderer={errorRenderer} />
        <div id={id} style={{ height: "100%", width: "100%", overflowY: "auto", position: "relative" }} ref={parentRef}>
          <Tree.Root
            {...treeRootProps}
            ref={treeRootRef}
            style={{ minHeight: "100%", width: "100%", position: "relative", overflow: "hidden" }}
          >
            <TreeNodeRenameContextProvider value={renameContext}>
              {items.map((virtualizedItem) => {
                const item = flatItems[virtualizedItem.index];
                const selected = isNodeSelected(item.id);
                return (
                  <VirtualTreeItem
                    ref={virtualizer.measureElement}
                    key={virtualizedItem.key}
                    data-index={virtualizedItem.index}
                    item={item}
                    placeholderProps={placeholderProps}
                    selected={selected}
                    expandNode={expandNode}
                    reloadTree={reloadTree}
                    handleNodeSelect={handleNodeSelect}
                    getSelectedNodes={getSelectedNodes}
                    getContextMenuActions={getContextMenuActions}
                    getInlineActions={getInlineActions}
                    getMenuActions={getMenuActions}
                    getTreeItemProps={getTreeItemProps}
                  />
                );
              })}
            </TreeNodeRenameContextProvider>
          </Tree.Root>
          {renameContext.renameParameters && renameOverlayTarget ? (
            <TreeNodeLabelEditorOverlay
              node={renameOverlayTarget.node}
              renameParameters={renameContext.renameParameters}
              onCancel={cancelRename}
              style={renameOverlayTarget.style}
            />
          ) : null}
        </div>
      </TreeContextMenuProvider>
    );
  },
);

function getRenameOverlayTarget({
  renameParameters,
  items,
  flatItems,
}: {
  renameParameters: RenameParameters | undefined;
  items: VirtualItem[];
  flatItems: FlatTreeItem[];
}) {
  if (!renameParameters) {
    return undefined;
  }
  const virtualItem = items.find((virtualizedItem) => flatItems[virtualizedItem.index].id === renameParameters.nodeId);
  const item = virtualItem ? flatItems[virtualItem.index] : undefined;
  if (!virtualItem || !item || isPlaceholderItem(item)) {
    return undefined;
  }

  const levelPadding = `var(--stratakit-space-200) + (var(--stratakit-space-100) + var(--stratakit-space-50)) * ${item.level - 1}`;
  const expanderWidth = `1.5rem + var(--stratakit-space-100)`;
  return {
    node: item.node,
    style: {
      position: "absolute",
      top: 0,
      left: `calc(${levelPadding} + ${expanderWidth})`,
      transform: `translateY(${virtualItem.start + virtualItem.size}px)`,
    } satisfies CSSProperties,
  };
}

function useExpandAndScrollToNode({
  rootNodes,
  flatItems,
  expandNode,
  virtualizer,
}: Pick<StrataKitTreeRendererProps, "rootNodes" | "expandNode"> & {
  flatItems: ReturnType<typeof useFlatTreeItems>;
  virtualizer: Pick<ReturnType<typeof useVirtualizer>, "scrollToIndex">;
}) {
  const expandToNode = (nodePredicate: (node: TreeNode) => boolean) => {
    const pathToNode = findPathToNode(rootNodes, nodePredicate);
    if (!pathToNode) {
      return undefined;
    }
    const targetNode = pathToNode.pop()!;
    const collapsedNodes = pathToNode.filter((pathNode) => !pathNode.isExpanded);
    collapsedNodes.forEach((node) => expandNode(node.id, true));
    return { targetNode, didExpand: collapsedNodes.length > 0 };
  };

  const scrollToNode = useRef<{ id: string; onScrollComplete?: () => void } | undefined>(undefined);
  useEffect(() => {
    if (scrollToNode.current === undefined) {
      return;
    }
    const targetNodeId = scrollToNode.current.id;
    const index = flatItems.findIndex((flatItem) => flatItem.id === targetNodeId);
    if (index === -1) {
      return;
    }
    virtualizer.scrollToIndex(index, { align: "center" });
    const { onScrollComplete } = scrollToNode.current;
    scrollToNode.current = undefined;
    if (onScrollComplete) {
      requestAnimationFrame(onScrollComplete);
    }
  }, [flatItems, virtualizer]);

  return ({
    nodePredicate,
    onComplete,
  }: {
    nodePredicate: (node: TreeNode) => boolean;
    onComplete?: (targetNode: TreeNode) => void;
  }) => {
    const expandResult = expandToNode(nodePredicate);
    if (!expandResult) {
      return "node-not-found";
    }

    const { targetNode, didExpand } = expandResult;
    if (didExpand) {
      scrollToNode.current = {
        id: targetNode.id,
        onScrollComplete: onComplete ? () => onComplete(targetNode) : undefined,
      };
    } else {
      // supersede any request still waiting for expansion
      scrollToNode.current = undefined;
      const index = flatItems.findIndex((flatItem) => flatItem.id === targetNode.id);
      virtualizer.scrollToIndex(index, { align: "center" });
      if (onComplete) {
        // give the virtualizer a frame to render the node before notifying
        requestAnimationFrame(() => onComplete(targetNode));
      }
    }
    return "success";
  };
}

function findPathToNode(rootNodes: TreeNode[], nodePredicate: (node: TreeNode) => boolean): TreeNode[] | undefined {
  for (const parent of rootNodes) {
    if (nodePredicate(parent)) {
      return [parent];
    }
    // children of nodes with expansion-blocking errors are never rendered
    if (parent.children !== true && !parent.errors.some(isErrorBlockingExpansion)) {
      const childPath = findPathToNode(parent.children, nodePredicate);
      if (childPath) {
        return [parent, ...childPath];
      }
    }
  }
  return undefined;
}

function usePlaceholderFocus(flatItems: FlatTreeItem[], parentRef: { current: HTMLDivElement | null }) {
  const focusedParentId = useRef<string | undefined>(undefined);
  const onFocus = useCallback(
    (event: Parameters<NonNullable<StrataKitTreeItemProps["onFocus"]>>[0]) => {
      const index = Number(event.currentTarget.dataset.index);
      focusedParentId.current = flatItems[index - 1]?.id;
    },
    [flatItems],
  );
  const onBlur = useCallback(() => {
    focusedParentId.current = undefined;
  }, []);

  useLayoutEffect(() => {
    const parentId = focusedParentId.current;
    if (parentId === undefined) {
      return;
    }

    const parentIndex = flatItems.findIndex((item) => item.id === parentId);
    if (parentIndex === -1) {
      focusedParentId.current = undefined;
      return;
    }

    const parent = flatItems[parentIndex];
    const nextItem: FlatTreeItem | undefined = flatItems[parentIndex + 1];
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (nextItem && isPlaceholderItem(nextItem)) {
      return;
    }
    // If loading produces no direct child, keep focus on the parent.
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    const focusIndex = nextItem && nextItem.level === parent.level + 1 ? parentIndex + 1 : parentIndex;
    parentRef.current?.querySelector<HTMLElement>(`[data-index="${focusIndex}"]`)?.focus();
    focusedParentId.current = undefined;
  }, [flatItems, parentRef]);

  // a new object on every render would make the memoized rows re-render with every tree render
  return useMemo(() => ({ onFocus, onBlur }), [onFocus, onBlur]);
}

const ErrorRenderer = memo(function ErrorRenderer({
  errorRenderer,
  ...props
}: TreeErrorRendererProps & Pick<TreeRendererOwnProps, "errorRenderer">) {
  return errorRenderer ? errorRenderer(props) : <TreeErrorRenderer {...props} />;
});

type VirtualTreeItemProps = Omit<HierarchyNodeItemProps, "item"> & {
  "data-index": number;
  item: FlatTreeItem;
  placeholderProps: Pick<StrataKitTreeItemProps, "onFocus" | "onBlur">;
};

// the virtualizer positions items by setting their `transform` directly on the element
const virtualItemStyle: CSSProperties = {
  position: "absolute",
  top: 0,
  left: 0,
  width: "100%",
  willChange: "transform",
};

const VirtualTreeItem = memo(
  forwardRef<HTMLElement, VirtualTreeItemProps>(function VirtualTreeItem(
    { item, placeholderProps, ...props },
    forwardedRef,
  ) {
    if (isPlaceholderItem(item)) {
      return (
        <PlaceholderNode
          ref={forwardedRef}
          data-index={props["data-index"]}
          style={virtualItemStyle}
          aria-level={item.level}
          aria-posinset={1}
          aria-setsize={1}
          {...placeholderProps}
        />
      );
    }

    return <HierarchyNodeItem {...props} ref={forwardedRef} style={virtualItemStyle} item={item} />;
  }),
);

type HierarchyNodeItemProps = {
  item: FlatTreeNodeItem;
  style?: CSSProperties;
  getSelectedNodes: () => TreeNode[];
} & Pick<TreeNodeRendererProps, "expandNode" | "reloadTree" | "selected"> &
  Pick<TreeRendererOwnProps, "getContextMenuActions" | "getInlineActions" | "getMenuActions" | "getTreeItemProps"> &
  Pick<ReturnType<typeof useSelectionHandler>, "handleNodeSelect">;

const HierarchyNodeItem = memo(
  forwardRef<HTMLElement, HierarchyNodeItemProps>(function HierarchyNodeItem(
    {
      item,
      selected,
      getTreeItemProps,
      handleNodeSelect,
      getSelectedNodes,
      getMenuActions,
      getInlineActions,
      getContextMenuActions,
      ...rest
    },
    forwardedRef,
  ) {
    const nodeRef = useRef<HTMLElement>(null);
    const node = item.node;
    const treeItemProps = getTreeItemProps?.(node);

    const isDisabled = treeItemProps?.["aria-disabled"] === true;
    const nodeActions = useMemo(
      () => ({
        menuActions: getMenuActions
          ? getMenuActions({ targetNode: node, selectedNodes: getSelectedNodes() })
          : undefined,
        inlineActions: getInlineActions
          ? getInlineActions({ targetNode: node, selectedNodes: getSelectedNodes() })
          : undefined,
        contextMenuActions: getContextMenuActions
          ? getContextMenuActions({ targetNode: node, selectedNodes: getSelectedNodes() })
          : undefined,
      }),
      [node, getMenuActions, getInlineActions, getContextMenuActions, getSelectedNodes],
    );

    const onClick = useEvent<Required<TreeNodeRendererProps>["onClick"]>((e) => {
      if (treeItemProps?.onClick) {
        treeItemProps.onClick(e);
      }
      // ignore if this is double click
      if (isDisabled || e.detail > 1) {
        return;
      }
      handleNodeSelect({ nodeId: node.id, isSelected: selected ?? false, shiftDown: e.shiftKey, ctrlDown: e.ctrlKey });
    });

    const onMouseDown = useEvent<Required<TreeNodeRendererProps>["onMouseDown"]>((e) => {
      if (treeItemProps?.onMouseDown) {
        treeItemProps.onMouseDown(e);
      }
      // prevent text selection on shift+click
      if (e.shiftKey) {
        e.preventDefault();
      }
    });

    const ref = useMergedRefs(forwardedRef, nodeRef);
    return (
      <StrataKitTreeNodeRenderer
        {...treeItemProps}
        {...rest}
        {...nodeActions}
        ref={ref}
        aria-level={item.level}
        aria-posinset={item.posInLevel}
        aria-setsize={item.levelSize}
        node={item.node}
        selected={selected}
        onClick={onClick}
        onMouseDown={onMouseDown}
      />
    );
  }),
);
