/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Subject } from "rxjs";
import { describe, expect, it } from "vitest";
import { requestOnDemand } from "../../../hierarchies/internal/RequestOnDemand.js";

describe("requestOnDemand", () => {
  it("fails the iterator and unsubscribes from the source when it emits a value that wasn't requested", async () => {
    const source = new Subject<number>();
    const iterator = requestOnDemand({ source, onRequest: () => {} });

    const first = iterator.next();
    source.next(1);
    source.next(2);
    expect(source.observed).toBe(false);

    await expect(first).resolves.toEqual({ done: false, value: 1 });
    await expect(iterator.next()).rejects.toThrow("The source emitted a value that wasn't requested.");
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
  });
});
