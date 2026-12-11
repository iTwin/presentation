/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  collect,
  createAsyncIterator,
  createNeverResolvingPromise,
  throwingAsyncIterator,
} from "presentation-test-utilities";
import { describe, expect, it, vi } from "vitest";
import { trimWhitespace } from "@itwin/presentation-shared";
import { RowsLimitExceededError } from "../../../hierarchies/HierarchyErrors.js";
import { createLimitingECSqlQueryExecutor } from "../../../hierarchies/imodel/LimitingECSqlQueryExecutor.js";

import type { ECSqlQueryExecutor, ECSqlQueryRow } from "@itwin/presentation-shared";

describe("createLimitingECSqlQueryExecutor", () => {
  const baseExecutor = { createQueryReader: vi.fn<ECSqlQueryExecutor["createQueryReader"]>() };

  it("returns base executor's result", async () => {
    const row = [1, 2, 3];
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([row]));
    const limitingExecutor = createLimitingECSqlQueryExecutor(baseExecutor, 1);
    const rows = await collect(limitingExecutor.createQueryReader({ ecsql: "query" }));
    expect(rows).toEqual([row]);
  });

  it("throws when base executor returns more rows than the limit", async () => {
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([{ id: 1 }, { id: 2 }, { id: 3 }]));
    const limitingExecutor = createLimitingECSqlQueryExecutor(baseExecutor, 2);
    const error = await collect(limitingExecutor.createQueryReader({ ecsql: "query" })).catch((e) => e);
    expect(error).toBeInstanceOf(RowsLimitExceededError);
    expect(error.limit).toBe(2);
    expect(error.rows).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it(`calls base executor with original query when limit is "unbounded"`, async () => {
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([{}]));
    await collect(createLimitingECSqlQueryExecutor(baseExecutor, "unbounded").createQueryReader({ ecsql: "query" }));
    expect(baseExecutor.createQueryReader).toHaveBeenCalledOnce();
    expect(baseExecutor.createQueryReader.mock.calls[0][0]).toEqual({ ecsql: "query" });
  });

  it(`calls base executor with added CTEs`, async () => {
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([{}]));
    await collect(
      createLimitingECSqlQueryExecutor(baseExecutor, "unbounded").createQueryReader({
        ecsql: "query",
        ctes: ["cte1", "cte2"],
      }),
    );
    expect(baseExecutor.createQueryReader).toHaveBeenCalledOnce();
    expect(baseExecutor.createQueryReader.mock.calls[0][0]).toEqual({ ecsql: "query", ctes: ["cte1", "cte2"] });
  });

  it(`calls base executor with added limits`, async () => {
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([{}]));
    await collect(createLimitingECSqlQueryExecutor(baseExecutor, 1).createQueryReader({ ecsql: "query" }));
    expect(baseExecutor.createQueryReader).toHaveBeenCalledOnce();
    const calledArgs = baseExecutor.createQueryReader.mock.calls[0][0];
    expect(trimWhitespace(calledArgs.ecsql)).toBe(trimWhitespace("SELECT * FROM (query) LIMIT 2"));
  });

  it("cancels base reader when returned while waiting for a row", async () => {
    const baseReader = {
      [Symbol.asyncIterator]: () => baseReader,
      next: vi.fn(async () => createNeverResolvingPromise<IteratorResult<ECSqlQueryRow>>()),
      return: vi.fn(async () => ({ done: true as const, value: undefined })),
    };
    baseExecutor.createQueryReader.mockReturnValue(baseReader);
    const reader = createLimitingECSqlQueryExecutor(baseExecutor, 1).createQueryReader({ ecsql: "query" });
    void reader.next();
    await vi.waitFor(() => expect(baseReader.next).toHaveBeenCalled());
    void reader.return!();
    await vi.waitFor(() => expect(baseReader.return).toHaveBeenCalledOnce());
  });

  it("doesn't cancel base reader when returned after all its rows are read", async () => {
    const baseReader = createAsyncIterator([{ id: 1 }, { id: 2 }]);
    const returnSpy = vi.fn();
    baseExecutor.createQueryReader.mockReturnValue(Object.assign(baseReader, { return: returnSpy }));
    const reader = createLimitingECSqlQueryExecutor(baseExecutor, 10).createQueryReader({ ecsql: "query" });
    expect(await reader.next()).toEqual({ done: false, value: { id: 1 } });
    await reader.return!();
    expect(returnSpy).not.toHaveBeenCalled();
  });

  it("doesn't cancel base reader when returned after it fails", async () => {
    const error = new Error("query failed");
    const returnSpy = vi.fn();
    baseExecutor.createQueryReader.mockReturnValue(Object.assign(throwingAsyncIterator(error), { return: returnSpy }));
    const reader = createLimitingECSqlQueryExecutor(baseExecutor, 1).createQueryReader({ ecsql: "query" });
    await expect(reader.next()).rejects.toBe(error);
    await reader.return!();
    expect(returnSpy).not.toHaveBeenCalled();
  });

  it("doesn't read rows after being returned", async () => {
    baseExecutor.createQueryReader.mockReturnValue(createAsyncIterator([{ id: 1 }]));
    const reader = createLimitingECSqlQueryExecutor(baseExecutor, 1).createQueryReader({ ecsql: "query" });
    await reader.return!();
    expect(await reader.next()).toEqual({ done: true, value: undefined });
  });
});
