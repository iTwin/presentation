/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  concatMap,
  connect,
  defer,
  EMPTY,
  expand,
  finalize,
  forkJoin,
  from,
  map,
  merge,
  mergeMap,
  of,
  toArray,
} from "rxjs";
import { assert } from "@itwin/core-bentley";
import {
  eachValueFrom,
  type ECSchemaProvider,
  type ECSqlQueryDef,
  type ECSqlQueryExecutor,
  type ECSqlQueryRow,
  type IInstanceLabelSelectClauseFactory,
  type InstanceKey,
  type PrimitiveValue,
} from "@itwin/presentation-shared";
import { createContentItem } from "../../model/ContentItem.js";
import { serializeRelationshipPath } from "../../model/Utils.js";
import { collectPathCardinalities } from "../../PathCardinality.js";
import { buildBaseQuery } from "../BaseQuery.js";
import { QUERY_CONCURRENCY } from "../QueryConcurrency.js";
import { PAGE_SIZE } from "../QueryLimits.js";
import { buildSelectProjection, prepareSelectSelectors } from "../SelectBuilder.js";
import { createExternalValuePopulator } from "./ExternalValues.js";
import { createNavigationValuePopulator } from "./NavigationValues.js";
import { buildAnchorPageQuery, buildKeyStreamQuery, buildValueQuery } from "./PageQueries.js";
import {
  createContentValuesProjector,
  createRowDecoder,
  decodeGroupRows,
  decodePrimaryKey,
  mergeGroupValues,
  toInstanceKeyString,
} from "./RowDecoder.js";

import type { Observable } from "rxjs";
import type { Id64String } from "@itwin/core-bentley";
import type { ContentValueFilter } from "../../Content.js";
import type { CardinalityHint, ContentSource, NonEmptyRelationshipPath } from "../../ContentTarget.js";
import type { ContentDefinition } from "../../definition-building/BuildContentDefinition.js";
import type { ContentDescriptor } from "../../model/ContentDescriptor.js";
import type { ContentItem } from "../../model/ContentItem.js";
import type { CalculatedField } from "../../model/Field.js";
import type { BaseQueryGroup } from "../BaseQuery.js";
import type { ContentQuerySort, PreparedSelectSelectors, SelectProjection } from "../SelectBuilder.js";
import type { ExternalValuePopulator } from "./ExternalValues.js";
import type { NavigationValuePopulator } from "./NavigationValues.js";
import type { Cursor, PlannedGroup, SourcePlan } from "./PageQueries.js";
import type { ContentValuesProjector, GroupValues } from "./RowDecoder.js";

/**
 * Loads content items in bounded batches, streaming sorted keys and keyset-paging unsorted queries.
 * Stitches SQL-backed values into `ContentItem` accessors. Once a batch's SQL-backed values are stitched,
 * navigation property values are loaded into full `NavigationValue`s and every configured external fields provider is called
 * once with that page's pre-extracted input values, whose declared fields are merged in before the items
 * are emitted.
 */
export function getItems(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  getContentDefinition: () => Promise<ContentDefinition>;
  sources: ContentSource[];
  /** Selects labels for navigation property values' target instances. */
  labelsFactory: IInstanceLabelSelectClauseFactory;
  filters?: ContentValueFilter[];
  sorting?: ContentQuerySort[];
}): AsyncIterable<ContentItem> {
  return {
    [Symbol.asyncIterator]() {
      return eachValueFrom(loadItems(props));
    },
  };
}

function loadItems(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  getContentDefinition: () => Promise<ContentDefinition>;
  sources: ContentSource[];
  labelsFactory: IInstanceLabelSelectClauseFactory;
  filters?: ContentValueFilter[];
  sorting?: ContentQuerySort[];
}): Observable<ContentItem> {
  const { imodelAccess, getContentDefinition, sources, labelsFactory, filters } = props;
  const sorting = props.sorting ?? [];
  const hasSort = sorting.length > 0;
  return from(getContentDefinition()).pipe(
    mergeMap(({ descriptor, selectors, fieldSelectorIds, externalInputs, externalProviders }) => {
      const projectContentValues = createContentValuesProjector({ descriptor, fieldSelectorIds });
      const populateExternalValues = createExternalValuePopulator({ descriptor, plans: externalProviders });
      const populateNavigationValues = createNavigationValuePopulator({ imodelAccess, selectors, labelsFactory });
      const propertySelectorPaths = Object.values(selectors).flatMap((selector) => {
        if (selector.kind === "instanceLabel") {
          return [selector.pathFromTarget];
        }
        return selector.kind === "property" && selector.pathFromTarget ? [selector.pathFromTarget] : [];
      });
      const calculatedFields = Object.values(descriptor.fields).filter((field) => field.kind === "calculated");
      const cardinalityHints = collectPathCardinalities(descriptor, externalInputs);
      return from(prepareSelectSelectors({ schemaProvider: imodelAccess, selectors })).pipe(
        mergeMap((preparedSelectors) =>
          from(sources).pipe(
            mergeMap(async (source) =>
              createSourcePlan({
                imodelAccess,
                selectors,
                preparedSelectors,
                propertySelectorPaths,
                calculatedFields,
                cardinalityHints,
                source,
                sorting,
                filters,
                labelsFactory,
              }),
            ),
            toArray(),
          ),
        ),
        mergeMap((plans) => {
          if (plans.length === 0) {
            return EMPTY;
          }

          if (!hasSort) {
            // Unsorted sources page their anchors concurrently, up to QUERY_CONCURRENCY.
            return from(plans).pipe(
              mergeMap(
                (plan) =>
                  pageAnchor({
                    imodelAccess,
                    descriptor,
                    projectContentValues,
                    plan,
                    populateNavigationValues,
                    populateExternalValues,
                  }),
                QUERY_CONCURRENCY,
              ),
            );
          }
          // Sort only keys, not instance blobs, then load values for each bounded batch of keys.
          return streamSorted({
            imodelAccess,
            descriptor,
            projectContentValues,
            plans,
            sorting,
            populateNavigationValues,
            populateExternalValues,
          });
        }),
      );
    }),
  );
}

async function createSourcePlan(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  selectors: ContentDefinition["selectors"];
  preparedSelectors: PreparedSelectSelectors;
  propertySelectorPaths: NonEmptyRelationshipPath[];
  calculatedFields: CalculatedField[];
  cardinalityHints: Map<string, CardinalityHint>;
  source: ContentSource;
  sorting: ContentQuerySort[];
  filters?: ContentValueFilter[];
  labelsFactory: IInstanceLabelSelectClauseFactory;
}): Promise<SourcePlan> {
  const {
    imodelAccess,
    selectors,
    preparedSelectors,
    propertySelectorPaths,
    calculatedFields,
    cardinalityHints,
    source,
    sorting,
    filters,
    labelsFactory,
  } = props;
  const { anchor, additional = [] } = await buildBaseQuery({
    schemaProvider: imodelAccess,
    source,
    filters,
    sortFields: sorting.map((sort) => sort.field),
    calculatedFields,
    includeRelatedJoins: true,
    cardinalityHints,
    propertySelectorPaths,
  });
  // [anchor, ...additional] order matters: it is the tie-break order `assignPathOwnership` uses for a
  // key resolvable in more than one group's alias map but not a leaf path of any of them.
  const ownedPathKeys = assignPathOwnership(anchor, additional);
  const [anchorProjection, keyProjection, additionalProjections] = await Promise.all([
    buildSelectProjection({
      schemaProvider: imodelAccess,
      selectors,
      preparedSelectors,
      group: anchor,
      ownedPathKeys: ownedPathKeys.anchor,
      labelsFactory,
    }),
    buildSelectProjection({
      schemaProvider: imodelAccess,
      selectors: {},
      group: anchor,
      sorting,
      ownedPathKeys: ownedPathKeys.anchor,
    }),
    Promise.all(
      additional.map(async (group, index) =>
        buildSelectProjection({
          schemaProvider: imodelAccess,
          selectors,
          preparedSelectors,
          group,
          ownedPathKeys: ownedPathKeys.additional[index],
          labelsFactory,
        }),
      ),
    ),
  ]);
  const createDecoder = (projection: SelectProjection) =>
    createRowDecoder({ columnNames: projection.columnNames, selectors });
  return {
    anchor: {
      baseQuery: anchor,
      projection: anchorProjection,
      rowDecoder: createDecoder(anchorProjection),
      keyProjection,
    },
    additional: additional.map((baseQuery, index) => ({
      baseQuery,
      projection: additionalProjections[index],
      rowDecoder: createDecoder(additionalProjections[index]),
    })),
  };
}

/**
 * Assigns every join-path key resolvable by any of `anchor`'s or `additional`'s alias maps to exactly
 * one owner, so `buildSelectProjection` projects a selector from a single group. The group whose own
 * `paths` lists the key as a leaf path wins; a key that is nobody's leaf path (a prefix shared with a
 * longer, differently-grouped path, or a filter/sort-only path) goes to the first group that can resolve
 * it — `anchor`, then `additional` in order — so the anchor wins ties.
 */
function assignPathOwnership(
  anchor: BaseQueryGroup,
  additional: BaseQueryGroup[],
): { anchor: Set<string>; additional: Set<string>[] } {
  const groups = [anchor, ...additional];
  const owned = groups.map(() => new Set<string>());
  // Direct properties have no `pathFromTarget`, which serializes to `""`. Calculated selectors use the
  // same key. Neither kind can overflow into another group, so only the anchor owns this key.
  owned[0].add("");
  const claimed = new Set<string>([""]);
  for (const [index, group] of groups.entries()) {
    for (const { path } of group.paths) {
      const key = serializeRelationshipPath({ path, includeInstanceFilters: true });
      // `splitRelatedPaths` partitions each unique path into exactly one group, so a leaf path's key is
      // never already claimed here.
      assert(!claimed.has(key), `Join-path key "${key}" is a leaf path of more than one group.`);
      owned[index].add(key);
      claimed.add(key);
    }
  }
  for (const [index, group] of groups.entries()) {
    for (const key of group.parts.relatedClassAliases.keys()) {
      if (!claimed.has(key)) {
        owned[index].add(key);
        claimed.add(key);
      }
    }
  }
  return { anchor: owned[0], additional: owned.slice(1) };
}

interface PageResult {
  items: ContentItem[];
  next: Cursor | undefined;
}

function pageAnchor(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  descriptor: ContentDescriptor;
  projectContentValues: ContentValuesProjector;
  plan: SourcePlan;
  populateNavigationValues: NavigationValuePopulator | undefined;
  populateExternalValues: ExternalValuePopulator | undefined;
}): Observable<ContentItem> {
  const { imodelAccess, descriptor, projectContentValues, plan, populateNavigationValues, populateExternalValues } =
    props;
  const { columnNames } = plan.anchor.projection;
  const fetchPage = (cursor: Cursor | undefined): Observable<PageResult> =>
    readRows(imodelAccess, buildAnchorPageQuery({ plan, cursor })).pipe(
      mergeMap((anchorRows) =>
        fetchGroupRows({
          imodelAccess,
          groups: plan.additional,
          ids: anchorRows.map((row) => row[columnNames.primaryKey.id] as Id64String),
        }).pipe(map((rowsByGroup) => ({ anchorRows, rowsByGroup }))),
      ),
      map(({ anchorRows, rowsByGroup }) => {
        const valuesByKey = stitchPlans({ plans: [plan], rowsByGroup: rowsByGroup.set(plan.anchor, anchorRows) });
        return anchorRows.map((row) => {
          const primaryKey = decodePrimaryKey({ row, columnNames });
          return {
            primaryKey,
            values: valuesByKey.get(toInstanceKeyString(primaryKey))!,
            cursor: readCursor({ row, projection: plan.anchor.projection }),
          };
        });
      }),
      mergeMap((decoded) =>
        materializeItems({
          descriptor,
          projectContentValues,
          populateNavigationValues,
          populateExternalValues,
          rows: decoded,
        }).pipe(
          map((items): PageResult => {
            if (decoded.length < PAGE_SIZE) {
              return { items, next: undefined };
            }
            return { items, next: decoded[decoded.length - 1].cursor };
          }),
        ),
      ),
    );

  return fetchPage(undefined).pipe(
    expand((page) => (page.next ? fetchPage(page.next) : EMPTY)),
    concatMap((page) => from(page.items)),
  );
}

function streamSorted(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  descriptor: ContentDescriptor;
  projectContentValues: ContentValuesProjector;
  plans: SourcePlan[];
  sorting: ContentQuerySort[];
  populateNavigationValues: NavigationValuePopulator | undefined;
  populateExternalValues: ExternalValuePopulator | undefined;
}): Observable<ContentItem> {
  const {
    imodelAccess,
    descriptor,
    projectContentValues,
    plans,
    sorting,
    populateNavigationValues,
    populateExternalValues,
  } = props;
  const keyProjection = plans[0].anchor.keyProjection;
  const groups = plans.flatMap((plan) => [plan.anchor, ...plan.additional]);

  // For a batch's keys, pull every plan's anchor and additional groups by an IdSet restriction and
  // stitch their values by id. All groups across all plans share a single QUERY_CONCURRENCY budget.
  const fetchValues = (rows: ECSqlQueryRow[]): Observable<ContentItem[]> => {
    const keys = rows.map((row) => decodePrimaryKey({ row, columnNames: keyProjection.columnNames }));
    return fetchGroupRows({ imodelAccess, groups, ids: keys.map((key) => key.id) }).pipe(
      mergeMap((rowsByGroup) => {
        const valuesByKey = stitchPlans({ plans, rowsByGroup });
        return materializeItems({
          descriptor,
          projectContentValues,
          populateNavigationValues,
          populateExternalValues,
          rows: keys.map((key) => ({
            primaryKey: key,
            values: valuesByKey.get(toInstanceKeyString(key)) ?? {
              selectorValues: new Map(),
              relatedInstances: new Map(),
            },
          })),
        });
      }),
    );
  };

  // Keep the first request bounded: an unbounded sort can make first-page-only requests more expensive.
  return readRows(imodelAccess, buildKeyStreamQuery({ plans, sorting, limit: PAGE_SIZE })).pipe(
    mergeMap((firstRows) => {
      if (firstRows.length !== PAGE_SIZE) {
        return fetchValues(firstRows).pipe(concatMap((items) => from(items)));
      }

      // Keep the remainder reader open. While a batch loads values, read the next key batch; move on only once
      // both finish, so at most one key batch is read ahead and one batch's values load at a time.
      return defer(() => {
        const reader = imodelAccess.createQueryReader(
          buildKeyStreamQuery({
            plans,
            sorting,
            cursor: readCursor({ row: firstRows[firstRows.length - 1], projection: keyProjection }),
          }),
          { rowFormat: "ECSqlPropertyNames" },
        );
        let closed = false;
        const readBatch = () =>
          defer(async () => {
            const rows: ECSqlQueryRow[] = [];
            while (!closed && rows.length < PAGE_SIZE) {
              const result = await reader.next();
              if (result.done) {
                break;
              }
              rows.push(result.value);
            }
            return rows;
          });
        const loadBatch = (rows: ECSqlQueryRow[]): Observable<{ items?: ContentItem[]; next?: ECSqlQueryRow[] }> =>
          rows.length < PAGE_SIZE
            ? fetchValues(rows).pipe(map((items) => ({ items })))
            : fetchValues(rows).pipe(
                // Emit items as soon as values load, without waiting for the next key batch.
                connect((values) =>
                  merge(
                    values.pipe(map((items) => ({ items }))),
                    forkJoin([values, readBatch()]).pipe(map(([, next]) => ({ next }))),
                  ),
                ),
              );
        return loadBatch(firstRows).pipe(
          expand((step) => (step.next ? loadBatch(step.next) : EMPTY)),
          concatMap((step) => (step.items ? from(step.items) : EMPTY)),
          finalize(() => {
            closed = true;
            void reader.return?.(undefined);
          }),
        );
      });
    }),
  );
}

// Maps stitched values onto descriptor fields and, when providers are configured, enriches the resulting
// items with external field values before wrapping them as `ContentItem`s. Navigation values are loaded
// into the rows first, so both item accessors and external fields providers see full `NavigationValue`s
// rather than bare target ids.
function materializeItems(props: {
  descriptor: ContentDescriptor;
  projectContentValues: ContentValuesProjector;
  populateNavigationValues: NavigationValuePopulator | undefined;
  populateExternalValues: ExternalValuePopulator | undefined;
  rows: Array<{ primaryKey: InstanceKey; values: GroupValues }>;
}): Observable<ContentItem[]> {
  const { descriptor, projectContentValues, populateNavigationValues, populateExternalValues, rows } = props;
  if (rows.length === 0) {
    return of([]);
  }
  const createItems = defer(() => {
    const contentValues = rows.map((row) => projectContentValues({ primaryKey: row.primaryKey, values: row.values }));
    if (!populateExternalValues) {
      return of(contentValues.map((values) => createContentItem({ descriptor, contentValues: values })));
    }
    return populateExternalValues(rows).pipe(
      map((externalValuesByRow) =>
        contentValues.map((values, index) => {
          Object.assign(values.values, externalValuesByRow[index]);
          return createContentItem({ descriptor, contentValues: values });
        }),
      ),
    );
  });
  if (!populateNavigationValues) {
    return createItems;
  }
  // The populator rewrites the rows' values in place and emits nothing, so this only orders the two
  // steps: everything below reads the same `GroupValues` objects once they hold loaded values.
  return populateNavigationValues(rows.map((row) => row.values.selectorValues)).pipe(mergeMap(() => createItems));
}

// Runs every group's value query for the page's ids — a flat pipeline sharing a single QUERY_CONCURRENCY
// budget — and hands back each group's raw rows.
function fetchGroupRows(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  groups: PlannedGroup[];
  ids: Id64String[];
}): Observable<Map<PlannedGroup, ECSqlQueryRow[]>> {
  const { imodelAccess, groups, ids } = props;
  if (groups.length === 0 || ids.length === 0) {
    return of(new Map());
  }
  return from(groups).pipe(
    mergeMap((group) => {
      // Sorted batches mix sources, so scope the page before replacing this group's target ID set.
      const targetIds = group.baseQuery.parts.instanceIds?.ids;
      const pageIds = targetIds ? ids.filter((id) => targetIds.has(id)) : ids;
      if (pageIds.length === 0) {
        return EMPTY;
      }
      const query = buildValueQuery({ baseQuery: group.baseQuery, projection: group.projection, pageIds });
      return readRows(imodelAccess, query).pipe(map((rows): [PlannedGroup, ECSqlQueryRow[]] => [group, rows]));
    }, QUERY_CONCURRENCY),
    toArray(),
    map((entries) => new Map(entries)),
  );
}

/**
 * Stitches every plan's group rows into one `instance key -> values` map, keyed by class+id
 * ({@link toInstanceKeyString}).
 */
function stitchPlans(props: {
  plans: SourcePlan[];
  rowsByGroup: Map<PlannedGroup, ECSqlQueryRow[]>;
}): Map<string, GroupValues> {
  const { plans, rowsByGroup } = props;
  const result = new Map<string, GroupValues>();
  const mergeInto = (groupValues: Map<string, GroupValues>) => {
    for (const [key, values] of groupValues) {
      const existing = result.get(key);
      if (existing) {
        // Each selector and join-path key is owned by exactly one group (`assignPathOwnership`), so
        // merging is a disjoint union and this throws only on a planning bug.
        mergeGroupValues(existing, values);
      } else {
        result.set(key, values);
      }
    }
  };
  const decode = (group: PlannedGroup, keys?: InstanceKey[]) =>
    decodeGroupRows({
      rows: rowsByGroup.get(group) ?? [],
      rowDecoder: group.rowDecoder,
      cardinality: group.baseQuery.cardinality,
      columnNames: group.projection.columnNames,
      keys,
    });

  for (const plan of plans) {
    // A plan's anchor rows say which of the page's primaries belong to it; each of its additional
    // groups is then decoded against exactly those keys, so a `"many"` group reports `[]` for a primary
    // of this plan that reached no related instance, and a row an additional group returned for another
    // plan's primary (possible when sources' targets overlap, or two classes share an id) is ignored.
    const anchorRows = rowsByGroup.get(plan.anchor) ?? [];
    const anchorKeys = anchorRows.map((row) =>
      decodePrimaryKey({ row, columnNames: plan.anchor.projection.columnNames }),
    );
    mergeInto(decode(plan.anchor));
    for (const group of plan.additional) {
      mergeInto(decode(group, anchorKeys));
    }
  }
  return result;
}

function readCursor(props: { row: ECSqlQueryRow; projection: SelectProjection }): Cursor {
  const { row, projection } = props;
  return {
    sortValues: projection.sort.map(({ column }) => {
      const value = row[column];
      return value === null ? undefined : (value as PrimitiveValue);
    }),
    primaryKey: {
      classId: row[projection.columnNames.primaryKey.classId],
      id: row[projection.columnNames.primaryKey.id],
    },
  };
}

// Emits the whole page as a single array rather than streaming rows: callers batch the value-fetch by
// id-set, derive the keyset cursor from the last row, and decide pagination from the row count.
function readRows(imodelAccess: ECSqlQueryExecutor, query: ECSqlQueryDef): Observable<ECSqlQueryRow[]> {
  return defer(() => {
    const reader = imodelAccess.createQueryReader(query, { rowFormat: "ECSqlPropertyNames" });
    const rows = { [Symbol.asyncIterator]: () => ({ next: reader.next.bind(reader) }) };
    return from(rows).pipe(
      toArray(),
      // Own cancellation here so for-await cleanup cannot call `return()` a second time on unsubscribe.
      finalize(() => void reader.return?.(undefined)),
    );
  });
}
