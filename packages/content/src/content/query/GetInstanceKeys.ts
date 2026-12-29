/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { finalize, from, map, mergeMap } from "rxjs";
import { eachValueFrom } from "@itwin/presentation-shared";
import { buildBaseQuery } from "./BaseQuery.js";
import { QUERY_CONCURRENCY } from "./QueryConcurrency.js";
import { createTargetFromClause } from "./TargetQuery.js";

import type { ECSchemaProvider, ECSqlQueryExecutor, InstanceKey } from "@itwin/presentation-shared";
import type { ContentValueFilter } from "../Content.js";
import type { ContentSource } from "../ContentTarget.js";

/**
 * Gets keys of instances matching the supplied sources.
 *
 * @internal
 */
export function getInstanceKeys(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  sources: ContentSource[];
  filters?: ContentValueFilter[];
}): AsyncIterable<InstanceKey> {
  return eachValueFrom(
    from(props.sources).pipe(
      mergeMap(async (source) =>
        buildBaseQuery({ schemaProvider: props.imodelAccess, source, filters: props.filters }),
      ),
      mergeMap(({ anchor: { parts } }) => {
        const reader = props.imodelAccess.createQueryReader(
          {
            ecsql: [
              "SELECT [this].[ECInstanceId], ec_classname([this].[ECClassId], 's.c')",
              createTargetFromClause(parts.source),
              parts.joins,
              parts.where,
            ]
              .filter((fragment) => fragment)
              .join(" "),
            bindings: parts.bindings,
          },
          { rowFormat: "Indexes" },
        );
        return from(reader).pipe(
          map((row): InstanceKey => ({ id: row[0], className: row[1] })),
          // Calling `return()` on the iterator should cancel the query execution on the backend and free up resources
          finalize(() => void reader.return?.(undefined)),
        );
      }, QUERY_CONCURRENCY),
    ),
  );
}
