/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/
/* oxlint-disable @typescript-eslint/no-deprecated */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UiComponents } from "@itwin/components-react";
import { EmptyLocalization } from "@itwin/core-common";
import {
  useFilteredNodeLoader,
  useNodeHighlightingProps,
} from "../../../presentation-components/tree/controlled/UseControlledTreeFiltering.js";
import { FilteredPresentationTreeDataProvider } from "../../../presentation-components/tree/FilteredDataProvider.js";
import { createTestPropertyRecord, createTestTreeNodeItem } from "../../_helpers/UiComponents.js";
import { act, createStub, renderHook, waitFor } from "../../TestUtils.js";

import type { TreeModelNode, TreeNodeItem } from "@itwin/components-react";
import type { IModelConnection } from "@itwin/core-frontend";
import type { NodePathElement } from "@itwin/presentation-common";
import type {
  IFilteredPresentationTreeDataProvider,
  IPresentationTreeDataProvider,
} from "../../../presentation-components/tree/IPresentationTreeDataProvider.js";

describe("useFilteredNodeLoader", () => {
  const imodel = {} as IModelConnection;
  const dataProvider = {
    imodel,
    getFilteredNodePaths: createStub<IPresentationTreeDataProvider["getFilteredNodePaths"]>(),
  };
  const initialProps = { dataProvider: dataProvider as unknown as IPresentationTreeDataProvider };

  beforeAll(async () => {
    await UiComponents.initialize(new EmptyLocalization());
  });

  afterAll(() => {
    UiComponents.terminate();
  });

  beforeEach(() => {
    dataProvider.getFilteredNodePaths.mockReset();
  });

  it("does not start filtering if filter is not provided", () => {
    const { result } = renderHook(useFilteredNodeLoader, { initialProps: { ...initialProps } });
    expect(result.current.isFiltering).toBe(false);
  });

  it("starts filtering if filter is provided", async () => {
    const pathsResult1 = Promise.withResolvers<NodePathElement[]>();
    dataProvider.getFilteredNodePaths.mockReturnValue(pathsResult1.promise);

    const { result } = renderHook(useFilteredNodeLoader, {
      initialProps: { ...initialProps, filter: "test", activeMatchIndex: 0 },
    });
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    pathsResult1.resolve([]);

    await waitFor(() => expect(result.current.isFiltering).toBe(false));
  });

  it("does not start new filtering request while previous is still in progress", async () => {
    vi.useFakeTimers();
    const pathsResult1 = Promise.withResolvers<NodePathElement[]>();
    const pathsResult2 = Promise.withResolvers<NodePathElement[]>();

    dataProvider.getFilteredNodePaths.mockImplementation(async (filter) => {
      if (filter === "test") {
        return pathsResult1.promise;
      }
      if (filter === "last") {
        return pathsResult2.promise;
      }
      return [];
    });

    const { result, rerender } = renderHook(useFilteredNodeLoader, {
      initialProps: { ...initialProps, filter: "test" },
    });

    // give time to start request
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    // render with new filter and verify that new request was not started
    rerender({ ...initialProps, filter: "changed" });

    // give time to start request if necessary
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    // render with new filter again and verify that new request was not started
    rerender({ ...initialProps, filter: "last" });

    // give time to start request if necessary
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    vi.useRealTimers();
    // resolve first request and verify that new filtering request started
    pathsResult1.resolve([]);
    await waitFor(() => expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledTimes(2));
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    // resolve second request and verify state
    pathsResult2.resolve([]);

    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledTimes(2);
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledWith("test");
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledWith("last");

    await waitFor(() => expect(result.current.isFiltering).toBe(false));
    expect(result.current.filteredNodeLoader).toBeDefined();
    const filteredProvider = result.current.filteredProvider;
    expect(filteredProvider).toBeInstanceOf(FilteredPresentationTreeDataProvider);
    expect((filteredProvider as FilteredPresentationTreeDataProvider).filter).toBe("last");
  });

  it("clears filtering request still in progress", async () => {
    vi.useFakeTimers();
    const pathsResult = Promise.withResolvers<NodePathElement[]>();
    dataProvider.getFilteredNodePaths.mockReturnValue(pathsResult.promise);

    const { result, rerender } = renderHook(useFilteredNodeLoader, {
      initialProps: { ...initialProps, filter: "test" },
    });

    // give time to start request if necessary
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(true);

    // render without filter
    rerender({ ...initialProps, filter: "" });

    // give time to start request if necessary
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(false);

    vi.useRealTimers();
    // resolve first request verify that filtering was not applied
    await act(async () => {
      pathsResult.resolve([]);
      await pathsResult.promise;
    });
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
    expect(result.current).toBeDefined();
    expect(result.current.isFiltering).toBe(false);
    expect(result.current.filteredNodeLoader).toBeUndefined();
    expect(result.current.matchesCount).toBeUndefined();
  });

  it("filters when dataProvider changes", async () => {
    const pathsResult = Promise.withResolvers<NodePathElement[]>();
    const filter = "test";
    dataProvider.getFilteredNodePaths.mockReturnValue(pathsResult.promise);

    const { result, rerender } = renderHook(useFilteredNodeLoader, { initialProps: { ...initialProps, filter } });

    pathsResult.resolve([]);
    await waitFor(() => expect(result.current.isFiltering).toBe(false));
    expect(result.current.filteredNodeLoader).toBeDefined();
    expect(dataProvider.getFilteredNodePaths).toHaveBeenCalledOnce();

    const newProvider = { getFilteredNodePaths: createStub<IPresentationTreeDataProvider["getFilteredNodePaths"]>() };
    const newPathsResult = Promise.withResolvers<NodePathElement[]>();
    newProvider.getFilteredNodePaths.mockReturnValue(newPathsResult.promise);

    rerender({ ...initialProps, filter, dataProvider: newProvider as unknown as IPresentationTreeDataProvider });

    newPathsResult.resolve([]);
    await waitFor(() => expect(result.current.isFiltering).toBe(false));
    expect(result.current.filteredNodeLoader).toBeDefined();
    expect(newProvider.getFilteredNodePaths).toHaveBeenCalledOnce();
  });

  it("returns `filteredNodeLoader` with model whose root node's `numRootNodes` is undefined and `loadNode` method returns result with an empty `loadedNodes` array when filtering", async () => {
    const testModelNode: TreeModelNode = {
      id: "test",
      checkbox: { isDisabled: false, isVisible: true, state: 0 },
      depth: 0,
      description: "",
      isExpanded: false,
      isSelected: false,
      item: createTestTreeNodeItem(),
      label: createTestPropertyRecord(),
      numChildren: 3,
      parentId: "parentId",
    };

    dataProvider.getFilteredNodePaths.mockResolvedValue([]);
    const { result } = renderHook(useFilteredNodeLoader, { initialProps: { ...initialProps, filter: "test" } });

    const nodeLoader = await waitFor(() => {
      expect(result.current.isFiltering).toBe(true);
      expect(result.current.filteredNodeLoader).toBeDefined();
      expect(result.current.filteredNodeLoader!.modelSource.getModel().getRootNode().numChildren).toBeUndefined();
      return result.current.filteredNodeLoader!;
    });

    let loadedNodes: TreeNodeItem[] | undefined;
    nodeLoader.loadNode(testModelNode, 0).subscribe({
      next: (res) => {
        loadedNodes = res.loadedNodes;
      },
    });
    await waitFor(() => {
      expect(loadedNodes).toBeDefined();
      expect(loadedNodes).toHaveLength(0);
    });
  });

  it("resets filtered node loader when filter changes", async () => {
    const initialPathsResult = Promise.withResolvers<NodePathElement[]>();
    const changedPathsResult = Promise.withResolvers<NodePathElement[]>();
    dataProvider.getFilteredNodePaths.mockImplementation(async (filter) => {
      if (filter === "test") {
        return initialPathsResult.promise;
      }
      if (filter === "changed") {
        return changedPathsResult.promise;
      }
      return [];
    });

    const { result, rerender } = renderHook(useFilteredNodeLoader, {
      initialProps: { ...initialProps, filter: "test" },
    });

    initialPathsResult.resolve([]);
    await waitFor(() => expect(result.current.isFiltering).toBe(false));

    expect(result.current.filteredProvider).toBeInstanceOf(FilteredPresentationTreeDataProvider);

    rerender({ ...initialProps, filter: "changed" });
    expect(result.current.filteredProvider).toBeInstanceOf(FilteredPresentationTreeDataProvider);

    // wait until filtered node loader is reset
    await waitFor(() => {
      expect(result.current.isFiltering).toBe(true);
      expect(result.current.filteredNodeLoader!).toBeDefined();
      expect(result.current.filteredNodeLoader!.modelSource.getModel().getRootNode().numChildren).toBeUndefined();
    });

    changedPathsResult.resolve([]);
    await waitFor(() => expect(result.current.isFiltering).toBe(false));

    expect(result.current.filteredProvider).toBeInstanceOf(FilteredPresentationTreeDataProvider);
  });
});

describe("useNodeHighlightingProps", () => {
  interface Props {
    filter?: string;
    dataProvider?: IFilteredPresentationTreeDataProvider;
    activeMatchIndex?: number;
  }
  const getActiveMatchStub = vi.fn<IFilteredPresentationTreeDataProvider["getActiveMatch"]>();
  const provider = { getActiveMatch: getActiveMatchStub } as unknown as IFilteredPresentationTreeDataProvider;

  beforeEach(() => {
    getActiveMatchStub.mockReset();
  });

  it("returns `undefined` if data provider is not supplied", () => {
    const { result } = renderHook(
      (props: Props) => useNodeHighlightingProps(props.filter, props.dataProvider, props.activeMatchIndex),
      { initialProps: { filter: "test", activeMatchIndex: 1 } },
    );
    expect(result.current).toBeUndefined();
  });

  it("returns `undefined` if filter is not supplied", () => {
    const { result } = renderHook(
      (props: Props) => useNodeHighlightingProps(props.filter, props.dataProvider, props.activeMatchIndex),
      { initialProps: { dataProvider: provider, activeMatchIndex: 1 } },
    );
    expect(result.current).toBeUndefined();
  });

  it("returns highlighting props with active match `undefined` if active match index is not supplied", () => {
    const { result } = renderHook(
      (props: Props) => useNodeHighlightingProps(props.filter, props.dataProvider, props.activeMatchIndex),
      { initialProps: { filter: "test", dataProvider: provider } },
    );
    expect(result.current).toBeDefined();
    expect(result.current!.activeMatch).toBeUndefined();
    expect(result.current!.searchText).toBe("test");
  });

  it("returns highlighting props", () => {
    getActiveMatchStub.mockReturnValue({ matchIndex: 2, nodeId: "test-node" });

    const { result } = renderHook(
      (props: Props) => useNodeHighlightingProps(props.filter, props.dataProvider, props.activeMatchIndex),
      { initialProps: { filter: "test", dataProvider: provider, activeMatchIndex: 1 } },
    );
    expect(result.current).toBeDefined();
    expect(result.current!.activeMatch).toEqual({ matchIndex: 2, nodeId: "test-node" });
    expect(result.current!.searchText).toBe("test");
  });
});
