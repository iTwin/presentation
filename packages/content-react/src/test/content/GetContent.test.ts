/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createNeverResolvingPromise } from "presentation-test-utilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createContentProvider,
  createIModelContentConfiguration,
  resolveContentSources,
} from "@itwin/presentation-content";
import { getContent } from "../../content-react/content/GetContent.js";
import { classA } from "../Helpers.js";
import { createDescriptor, createField, createItem, createProvider } from "./Helpers.js";

import type * as presentationContentModule from "@itwin/presentation-content";
import type { Props } from "@itwin/presentation-shared";

vi.mock("@itwin/presentation-content", async (importOriginal) => {
  const original = await importOriginal<typeof presentationContentModule>();
  return {
    ...original,
    createContentProvider: vi.fn(),
    createIModelContentConfiguration: vi.fn(),
    resolveContentSources: vi.fn(),
  };
});

describe("getContent", () => {
  const imodelAccess = {} as Props<typeof getContent>["imodelAccess"];
  const targets: presentationContentModule.ContentTarget[] = [{ primaryClass: classA, instanceIds: ["0x1"] }];
  const config: presentationContentModule.ContentConfiguration = { imodelFieldsProviders: [] };
  const getContentConfiguration = vi.fn<NonNullable<Props<typeof getContent>["getContentConfiguration"]>>();
  const sources: presentationContentModule.ContentSource[] = [];
  const descriptor = createDescriptor({ fields: [createField({ id: "prop" })] });
  const items = [
    createItem({ descriptor, primaryKey: { className: classA, id: "0x1" }, values: { prop: "a" } }),
    createItem({ descriptor, primaryKey: { className: classA, id: "0x2" }, values: { prop: "b" } }),
  ];

  beforeEach(() => {
    getContentConfiguration.mockReset().mockResolvedValue(config);
    vi.mocked(resolveContentSources).mockResolvedValue(sources);
    vi.mocked(createContentProvider).mockReturnValue(createProvider({ descriptor, items }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads descriptor and all items using the given content configuration", async () => {
    const content = await getContent({ imodelAccess, targets, getContentConfiguration });

    expect(getContentConfiguration).toHaveBeenCalledExactlyOnceWith({ imodelAccess });
    expect(resolveContentSources).toHaveBeenCalledExactlyOnceWith({ imodelAccess, targets, config });
    expect(createContentProvider).toHaveBeenCalledExactlyOnceWith({ imodelAccess, sources, config });
    expect(content.descriptor).toBe(descriptor);
    expect(content.items).toEqual(items);
  });

  it("uses the default content configuration when none is given", async () => {
    const defaultConfig: presentationContentModule.ContentConfiguration = { descriptorTransformers: [] };
    vi.mocked(createIModelContentConfiguration).mockResolvedValue(defaultConfig);

    const content = await getContent({ imodelAccess, targets });

    expect(createIModelContentConfiguration).toHaveBeenCalledExactlyOnceWith({ imodelAccess });
    expect(resolveContentSources).toHaveBeenCalledExactlyOnceWith({ imodelAccess, targets, config: defaultConfig });
    expect(createContentProvider).toHaveBeenCalledExactlyOnceWith({ imodelAccess, sources, config: defaultConfig });
    expect(content.items).toEqual(items);
  });

  it("rejects when getting content configuration fails", async () => {
    getContentConfiguration.mockRejectedValue(new Error("config error"));
    await expect(getContent({ imodelAccess, targets, getContentConfiguration })).rejects.toThrow("config error");
    expect(resolveContentSources).not.toHaveBeenCalled();
  });

  it("rejects when aborted before loading", async () => {
    const controller = new AbortController();
    controller.abort(new Error("aborted"));
    await expect(
      getContent({ imodelAccess, targets, getContentConfiguration, abortSignal: controller.signal }),
    ).rejects.toThrow("aborted");
    expect(getContentConfiguration).not.toHaveBeenCalled();
    expect(resolveContentSources).not.toHaveBeenCalled();
  });

  it("rejects when aborted while getting content configuration", async () => {
    const controller = new AbortController();
    getContentConfiguration.mockImplementation(async () => {
      controller.abort(new Error("aborted"));
      return config;
    });
    await expect(
      getContent({ imodelAccess, targets, getContentConfiguration, abortSignal: controller.signal }),
    ).rejects.toThrow("aborted");
    expect(resolveContentSources).not.toHaveBeenCalled();
  });

  it("stops reading items when aborted", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const onItemsIterationFinished = vi.fn();
    vi.mocked(createContentProvider).mockReturnValue(
      createProvider({ descriptor, items, itemDelay: 10, onItemsIterationFinished }),
    );
    const promise = getContent({ imodelAccess, targets, getContentConfiguration, abortSignal: controller.signal });
    // Read the first item, leaving the second one pending.
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(new Error("aborted"));

    await expect(promise).rejects.toThrow("aborted");
    expect(onItemsIterationFinished).not.toHaveBeenCalled();
    // The provider releases its iterator once the item it's reading is ready.
    await vi.advanceTimersByTimeAsync(10);
    expect(onItemsIterationFinished).toHaveBeenCalledOnce();
  });

  it("rejects with the signal's reason without waiting for pending content source resolution", async () => {
    const controller = new AbortController();
    vi.mocked(resolveContentSources).mockReturnValue(createNeverResolvingPromise());
    const promise = getContent({ imodelAccess, targets, getContentConfiguration, abortSignal: controller.signal });
    await vi.waitFor(() => expect(resolveContentSources).toHaveBeenCalled());
    controller.abort("reason");

    await expect(promise).rejects.toBe("reason");
    expect(createContentProvider).not.toHaveBeenCalled();
  });

  it("rejects without waiting for a pending item", async () => {
    const controller = new AbortController();
    const reason = new Error("aborted");
    let returned = false;
    vi.mocked(createContentProvider).mockReturnValue({
      ...createProvider({ descriptor, items }),
      getItems: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => createNeverResolvingPromise<never>(),
          return: async () => {
            returned = true;
            return { done: true, value: undefined };
          },
        }),
      }),
    });
    const promise = getContent({ imodelAccess, targets, getContentConfiguration, abortSignal: controller.signal });
    await vi.waitFor(() => expect(createContentProvider).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(reason);

    await expect(promise).rejects.toBe(reason);
    expect(returned).toBe(true);
  });
});
