/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { map } from "rxjs";

import type { Observable, Subscription } from "rxjs";

/**
 * Subscribes to `source` on the first `next()` call and calls `onRequest` whenever more values are needed. `source`
 * must emit only in response to `onRequest`, so each value resolves a pending `next()` call - a value emitted while no
 * `next()` call is pending fails the iterator. Unlike async generators, `return()` takes effect immediately, even while
 * a `next()` call is pending.
 */
export function requestOnDemand<T>({
  source,
  onRequest,
}: {
  source: Observable<T>;
  onRequest: () => void;
}): AsyncIterator<T> {
  const pending: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (reason: unknown) => void }> = [];
  let subscription: Subscription | undefined;
  let finished = false;
  // an error that occurred while no `next()` call was pending - reported by the following one
  // wrapped to tell apart "no error" from an error with `undefined` reason
  let error: { reason: unknown } | undefined;
  const done = (): IteratorResult<T> => ({ done: true, value: undefined });
  const finish = () => {
    finished = true;
    pending.splice(0).forEach(({ resolve }) => resolve(done()));
  };
  return {
    async next() {
      if (error) {
        // the error is reported once - subsequent `next()` calls report the iterator as done
        const { reason } = error;
        error = undefined;
        throw reason;
      }
      if (finished) {
        return done();
      }
      // register the request before subscribing, because `source` may emit synchronously
      const result = new Promise<IteratorResult<T>>((resolve, reject) => pending.push({ resolve, reject }));
      onRequest();
      subscription ??= source
        .pipe(
          // failing the stream, rather than throwing from the subscriber, unsubscribes from `source`
          map((value) => {
            const request = pending.shift();
            if (!request) {
              throw new Error("The source emitted a value that wasn't requested.");
            }
            return { request, value };
          }),
        )
        .subscribe({
          next: ({ request, value }) => request.resolve({ done: false, value }),
          error: (reason: unknown) => {
            const request = pending.shift();
            if (request) {
              request.reject(reason);
            } else {
              error = { reason };
            }
            finish();
          },
          complete: finish,
        });
      return result;
    },
    async return() {
      // unsubscribing cancels any in-flight work, e.g. a query that's waiting for a page
      subscription?.unsubscribe();
      error = undefined;
      finish();
      return done();
    },
  };
}
