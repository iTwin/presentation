/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { Guid, StopWatch } from "@itwin/core-bentley";
import { createMainThreadReleaseOnTimePassedHandler, trimWhitespace } from "@itwin/presentation-shared";
import { RowsLimitExceededError } from "../HierarchyErrors.js";
import {
  LOGGING_NAMESPACE as BASE_LOGGING_NAMESPACE,
  LOGGING_NAMESPACE_PERFORMANCE as BASE_LOGGING_NAMESPACE_PERFORMANCE,
} from "../internal/Common.js";
import { doLog } from "../internal/LoggingUtils.js";

import type {
  ECSqlQueryDef,
  ECSqlQueryExecutor,
  ECSqlQueryReaderOptions,
  ECSqlQueryRow,
} from "@itwin/presentation-shared";

/**
 * An interface for something that knows how to create a limiting ECSQL query reader.
 * @public
 */
export interface LimitingECSqlQueryExecutor {
  /**
   * Creates a query reader for given query, but makes sure it doesn't return more than the configured
   * limit of rows.
   * @throws `RowsLimitExceededError` when the query returns more than configured limit of rows. The error
   * contains the rows that were read before the limit was exceeded.
   */
  createQueryReader(
    query: ECSqlQueryDef,
    config?: ECSqlQueryReaderOptions & { limit?: number | "unbounded" },
  ): ReturnType<ECSqlQueryExecutor["createQueryReader"]>;
}

/**
 * Creates an `LimitingECSqlQueryExecutor` that throws `RowsLimitExceededError` if the query exceeds given amount of rows.
 * @public
 */
export function createLimitingECSqlQueryExecutor(
  baseExecutor: ECSqlQueryExecutor,
  defaultLimit: number | "unbounded",
): LimitingECSqlQueryExecutor {
  return {
    createQueryReader(query, config) {
      const { limit: configLimit, ...restConfig } = config ?? {};
      const limit = configLimit ?? defaultLimit;
      const baseReader = baseExecutor.createQueryReader({ ...query, ecsql: addLimit(query.ecsql, limit) }, restConfig);
      return withEagerCancellation(readRows({ reader: baseReader, query, limit }), baseReader);
    },
  };
}

async function* readRows({
  reader,
  query,
  limit,
}: {
  reader: AsyncIterableIterator<ECSqlQueryRow>;
  query: ECSqlQueryDef;
  limit: number | "unbounded";
}): AsyncGenerator<ECSqlQueryRow> {
  const queryLogger = createQueryLogger(query);
  const releaseMainThread = createMainThreadReleaseOnTimePassedHandler();

  // handle "unbounded" case without a buffer
  if (limit === "unbounded") {
    try {
      for await (const row of reader) {
        await releaseMainThread();
        queryLogger.onStep();
        yield row;
      }
    } finally {
      queryLogger.onComplete();
    }
    return;
  }

  // avoid streaming until we know the number of rows is okay
  const buffer: ECSqlQueryRow[] = [];
  try {
    for await (const row of reader) {
      await releaseMainThread();
      queryLogger.onStep();
      buffer.push(row);
      if (buffer.length > limit) {
        throw new RowsLimitExceededError({ limit, rows: buffer.slice(0, limit) });
      }
    }
  } finally {
    queryLogger.onComplete();
  }

  for (const row of buffer) {
    await releaseMainThread();
    yield row;
  }
}

/**
 * An async generator's `return()` waits until its pending `next()` settles, so returning while
 * waiting for a row would never reach the base reader. Cancel the base reader directly in that case.
 */
function withEagerCancellation<T>(
  rows: AsyncGenerator<T>,
  baseReader: AsyncIterableIterator<unknown>,
): AsyncIterableIterator<T> {
  let pendingNextCalls = 0;
  const iterator: AsyncIterableIterator<T> = {
    [Symbol.asyncIterator]: () => iterator,
    async next() {
      ++pendingNextCalls;
      try {
        return await rows.next();
      } finally {
        --pendingNextCalls;
      }
    },
    async return(value?: any) {
      if (pendingNextCalls > 0) {
        await baseReader.return?.();
      }
      return rows.return(value);
    },
  };
  return iterator;
}

function addLimit(ecsql: string, limit: number | "unbounded") {
  if (limit === "unbounded") {
    return ecsql;
  }
  return `
    SELECT *
    FROM (${ecsql})
    LIMIT ${limit + 1}
  `;
}

const LOGGING_NAMESPACE = `${BASE_LOGGING_NAMESPACE}.Queries`;
const LOGGING_NAMESPACE_PERFORMANCE = `${BASE_LOGGING_NAMESPACE_PERFORMANCE}.Queries`;
function createQueryLogger(query: ECSqlQueryDef, firstStepWarningThreshold = 3000, allRowsWarningThreshold = 5000) {
  const queryId = Guid.createValue();
  /* v8 ignore next -- @preserve */
  doLog({
    category: LOGGING_NAMESPACE,
    message: () => `Executing query [${queryId}]: ${createQueryLogMessage(query)}`,
  });

  let firstStep = true;
  let rowsCount = 0;
  const timer = new StopWatch(undefined, true);
  return {
    onStep() {
      if (firstStep) {
        /* v8 ignore next -- @preserve */
        doLog({
          category: LOGGING_NAMESPACE_PERFORMANCE,
          severity: timer.current.milliseconds >= firstStepWarningThreshold ? "warning" : "trace",
          message: () => `[${queryId}] First step took ${timer.currentSeconds} s.`,
        });
        firstStep = false;
      }
      ++rowsCount;
    },
    onComplete() {
      /* v8 ignore next -- @preserve */
      doLog({
        category: LOGGING_NAMESPACE_PERFORMANCE,
        severity: timer.current.milliseconds >= allRowsWarningThreshold ? "warning" : "trace",
        message: () => `[${queryId}] Query took ${timer.currentSeconds} s. for ${rowsCount} rows.`,
      });
    },
  };
}

/* v8 ignore start */
function createQueryLogMessage(query: ECSqlQueryDef): string {
  const ctes = query.ctes?.map((cte) => `    ${trimWhitespace(cte)}`).join(", \n");
  const bindings = query.bindings
    ? Array.isArray(query.bindings)
      ? `[${query.bindings.map((b) => JSON.stringify(b.value)).join(", ")}]`
      : JSON.stringify(query.bindings)
    : undefined;
  let output = "{\n";
  if (ctes) {
    output += `  ctes: [ \n${ctes} \n], \n`;
  }
  output += `  ecsql: ${trimWhitespace(query.ecsql)}, \n`;
  if (bindings) {
    output += `  bindings: ${bindings}, \n`;
  }
  output += "}";
  return output;
}
/* v8 ignore stop */
