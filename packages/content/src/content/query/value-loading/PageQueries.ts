/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { ECSQL_PREFIX, mergeBindings } from "../../InternalUtils.js";
import { namespaceBindings } from "../NamespaceBindings.js";
import { PAGE_SIZE, SQLITE_MAX_COMPOUND_SELECT_TERMS } from "../QueryLimits.js";
import { buildKeysetPredicate } from "./Keyset.js";

import type { Id64String } from "@itwin/core-bentley";
import type { ECSqlBinding, ECSqlQueryDef, PrimitiveValue, PrimitiveValueType } from "@itwin/presentation-shared";
import type { BaseQueryGroup } from "../BaseQuery.js";
import type { ContentQuerySort, SelectProjection } from "../SelectBuilder.js";
import type { KeysetOrderColumn } from "./Keyset.js";
import type { RowDecoder } from "./RowDecoder.js";

export const QUERY_ALIAS = `${ECSQL_PREFIX}q`;
export const SOURCE_INDEX_COLUMN = `${ECSQL_PREFIX}source_index`;

/**
 * A base query paired with a projection that selects only primary keys and, for sorted requests, sort values.
 */
export interface KeyQuery {
  baseQuery: Pick<BaseQueryGroup, "parts">;
  projection: SelectProjection;
}

/**
 * A base-query group paired with the projection that selects its columns.
 */
export interface PlannedGroup {
  baseQuery: BaseQueryGroup;
  projection: SelectProjection;
  rowDecoder: RowDecoder;
}

/**
 * The groups that load values for one content source's primary keys: the anchor group that loads direct,
 * calculated and 1:1 related values, and the additional stitched groups.
 */
export interface ValuePlan {
  anchor: PlannedGroup;
  additional: PlannedGroup[];
}

/**
 * Position of the last emitted row, used to seed the next page's keyset predicate.
 */
export interface Cursor {
  sortValues: Array<PrimitiveValue | undefined>;
  primaryKey: { classId: Id64String; id: Id64String };
}

/**
 * Builds a single source's keyset-paged anchor query.
 */
export function buildAnchorPageQuery(props: { plan: ValuePlan; cursor?: Cursor }): ECSqlQueryDef {
  const { plan, cursor } = props;
  const { projection } = plan.anchor;
  const group = buildGroupQuery(plan.anchor);
  const { bindings } = group;
  const where = cursor ? applyKeyset({ projection, sorting: [], cursor, bindings }) : "";
  return {
    ecsql: `
      SELECT [${QUERY_ALIAS}].*
      FROM (${group.ecsql}) [${QUERY_ALIAS}]
      ${where}
      ${orderByClause(projection)}
      LIMIT ${PAGE_SIZE}
    `,
    bindings,
  };
}

/**
 * Builds a group's query by selecting its projection from the base query.
 */
export function buildGroupQuery({ baseQuery, projection }: KeyQuery): {
  ecsql: string;
  bindings: Record<string, ECSqlBinding>;
} {
  const bindings: Record<string, ECSqlBinding> = {};
  mergeBindings(bindings, baseQuery.parts.bindings);
  mergeBindings(bindings, projection.bindings);
  return {
    ecsql: selectFragments({
      select: projection.clauses.select,
      from: baseQuery.parts.from,
      joins: [baseQuery.parts.joins],
      where: baseQuery.parts.where,
    }),
    bindings,
  };
}

/**
 * Builds the globally ordered key stream for sorted requests, interleaving multiple sources by sort order.
 * Each branch tags its keys with the source index so value queries can be scoped to that source.
 * The first batch can use a SQL limit; the remainder streams without one to avoid re-sorting each batch.
 * @throws If no key queries are supplied.
 */
export function buildKeyStreamQuery(props: {
  keys: KeyQuery[];
  sorting: ContentQuerySort[];
  cursor?: Cursor;
  limit?: number;
}): ECSqlQueryDef {
  const { keys, sorting, cursor, limit } = props;
  if (keys.length === 0) {
    throw new Error("Cannot build a key stream query without key queries.");
  }
  const bindings: Record<string, ECSqlBinding> = {};
  const branches = keys.map((key, sourceIndex) => {
    const branch = buildGroupQuery(key);
    const namespaced = namespaceBindings({ sql: branch.ecsql, bindings: branch.bindings, prefix: `s${sourceIndex}_` });
    mergeBindings(bindings, namespaced.bindings);
    return `SELECT *, ${sourceIndex} AS [${SOURCE_INDEX_COLUMN}] FROM (${namespaced.sql})`;
  });
  const union = unionAll(branches);
  const where = cursor ? applyKeyset({ projection: keys[0].projection, sorting, cursor, bindings }) : "";
  return {
    ecsql: `
      SELECT [${QUERY_ALIAS}].*
      FROM (${union}) [${QUERY_ALIAS}]
      ${where}
      ${orderByClause(keys[0].projection)}
      ${limit === undefined ? "" : `LIMIT ${limit}`}
    `,
    bindings,
  };
}

/**
 * Builds a group's value query restricted to a page of primary keys via a single `IdSet` join.
 * The supplied page IDs must already be scoped to the group's target.
 */
export function buildValueQuery(props: {
  baseQuery: BaseQueryGroup;
  projection: SelectProjection;
  pageIds: Id64String[];
}): ECSqlQueryDef {
  const { baseQuery, projection, pageIds } = props;
  const idsetBinding = "pres_page_ids";
  const bindings: Record<string, ECSqlBinding> = {};
  mergeBindings(bindings, baseQuery.parts.bindings);
  mergeBindings(bindings, projection.bindings);
  const joins = [baseQuery.parts.joins];
  const { instanceIdsBinding } = baseQuery.parts;
  if (instanceIdsBinding) {
    // The query already starts from the target's `IdSet`; narrowing it to the page avoids a second one.
    bindings[instanceIdsBinding] = { type: "idset", value: pageIds };
  } else {
    mergeBindings(bindings, { [idsetBinding]: { type: "idset", value: pageIds } });
    joins.push(
      `JOIN IdSet(:${idsetBinding}) [pres_page] ON [pres_page].[id] = [${baseQuery.parts.primaryClassAlias}].[ECInstanceId]`,
    );
  }
  return {
    ecsql: selectFragments({
      select: projection.clauses.select,
      from: baseQuery.parts.from,
      joins,
      where: baseQuery.parts.where,
    }),
    bindings,
  };
}

function selectFragments(props: { select: string; from: string; joins: string[]; where?: string }): string {
  const { select, from, joins, where } = props;
  return [select, from, ...joins, where].filter((fragment) => fragment).join(" ");
}

// Combines the branches into a single result set, nesting them into derived tables when there are more of
// them than one compound SELECT may contain.
function unionAll(branches: string[]): string {
  if (branches.length <= SQLITE_MAX_COMPOUND_SELECT_TERMS) {
    return branches.join(" UNION ALL ");
  }
  const groups: string[] = [];
  for (let i = 0; i < branches.length; i += SQLITE_MAX_COMPOUND_SELECT_TERMS) {
    const group = branches.slice(i, i + SQLITE_MAX_COMPOUND_SELECT_TERMS);
    groups.push(`SELECT * FROM (${group.join(" UNION ALL ")})`);
  }
  return unionAll(groups);
}

function applyKeyset(props: {
  projection: SelectProjection;
  sorting: ContentQuerySort[];
  cursor: Cursor;
  bindings: Record<string, ECSqlBinding>;
}): string {
  const { projection, sorting, cursor, bindings } = props;
  const keyset = buildKeysetPredicate({ columns: keysetColumns({ projection, sorting, cursor }) });
  mergeBindings(bindings, keyset.bindings);
  return `WHERE ${keyset.clause}`;
}

function keysetColumns(props: {
  projection: SelectProjection;
  sorting: ContentQuerySort[];
  cursor: Cursor;
}): KeysetOrderColumn[] {
  const { projection, sorting, cursor } = props;
  const columns: KeysetOrderColumn[] = projection.sort.map((entry, index) => ({
    expression: `[${QUERY_ALIAS}].[${entry.column}]`,
    direction: entry.direction,
    type: sortPrimitiveType(sorting[index]),
    value: cursor.sortValues[index],
  }));
  columns.push({
    expression: `[${QUERY_ALIAS}].[${projection.columnNames.primaryKey.classId}]`,
    direction: "asc",
    type: "Id",
    value: cursor.primaryKey.classId,
  });
  columns.push({
    expression: `[${QUERY_ALIAS}].[${projection.columnNames.primaryKey.id}]`,
    direction: "asc",
    type: "Id",
    value: cursor.primaryKey.id,
  });
  return columns;
}

function orderByClause(projection: SelectProjection): string {
  const parts = projection.sort.map((entry) => `[${QUERY_ALIAS}].[${entry.column}] ${entry.direction.toUpperCase()}`);
  parts.push(
    `[${QUERY_ALIAS}].[${projection.columnNames.primaryKey.classId}] ASC`,
    `[${QUERY_ALIAS}].[${projection.columnNames.primaryKey.id}] ASC`,
  );
  return `ORDER BY ${parts.join(", ")}`;
}

function sortPrimitiveType(sort: ContentQuerySort): PrimitiveValueType {
  if (sort.field.type.kind !== "primitive") {
    throw new Error(`Cannot sort by field "${sort.field.id}" because its value is not a primitive.`);
  }
  return sort.field.type.type;
}
