/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/**
 * Creates a promise that stays pending indefinitely, without resolving or rejecting.
 * @public
 */
export async function createNeverResolvingPromise<T>(): Promise<T> {
  return new Promise<T>(() => {});
}
