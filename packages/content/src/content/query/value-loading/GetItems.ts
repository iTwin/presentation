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
import { getOrCreate } from "../../InternalUtils.js";
import { createContentItem } from "../../model/ContentItem.js";
import { serializeRelationshipPath } from "../../model/Utils.js";
import { collectPathCardinalities } from "../../PathCardinality.js";
import { buildKeyBaseQuery, buildValueBaseQuery } from "../BaseQuery.js";
import { QUERY_CONCURRENCY } from "../QueryConcurrency.js";
import { PAGE_SIZE } from "../QueryLimits.js";
import { buildSelectProjection } from "../SelectBuilder.js";
import { createExternalValuePopulator } from "./ExternalValues.js";
import { createNavigationValuePopulator } from "./NavigationValues.js";
import {
  buildAnchorPageQuery,
  buildGroupQuery,
  buildKeyStreamQuery,
  buildValueQuery,
  SOURCE_INDEX_COLUMN,
} from "./PageQueries.js";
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
import type { ContentSource } from "../../ContentTarget.js";
import type {
  ContentDefinition,
  PropertySelectorDefinition,
} from "../../definition-building/BuildContentDefinition.js";
import type { ExternalInput } from "../../definition-building/ExternalProviders.js";
import type { ContentDescriptor } from "../../model/ContentDescriptor.js";
import type { ContentItem } from "../../model/ContentItem.js";
import type { BaseQueryGroup } from "../BaseQuery.js";
import type { ContentQuerySort, SelectProjection } from "../SelectBuilder.js";
import type { ExternalValuePopulator } from "./ExternalValues.js";
import type { NavigationValuePopulator } from "./NavigationValues.js";
import type { Cursor, KeyQuery, PlannedGroup, ValuePlan } from "./PageQueries.js";
import type { ContentValuesProjector, GroupValues } from "./RowDecoder.js";

/**
 * Loads content items in bounded batches. Sorted requests, value filters and explicit ID sets larger than
 * one page use a key stream, then load values per batch. Other sources page their anchor query directly.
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
  return from(getContentDefinition()).pipe(
    mergeMap(({ descriptor, selectors, fieldSelectorIds, externalInputs, externalProviders }) => {
      const itemProps: ItemLoaderProps = {
        imodelAccess,
        descriptor,
        projectContentValues: createContentValuesProjector({ descriptor, fieldSelectorIds }),
        populateNavigationValues: createNavigationValuePopulator({ imodelAccess, selectors, labelsFactory }),
        populateExternalValues: createExternalValuePopulator({ descriptor, plans: externalProviders }),
      };
      const valuePlanProps = { imodelAccess, descriptor, selectors, externalInputs };

      const createSourcePlan = async (source: ContentSource): Promise<SourcePlan> => ({
        keys: await createKeyQuery({ imodelAccess, source, filters, sorting }),
        createValuePlan: async () => createValuePlan({ ...valuePlanProps, source }),
      });
      if (sorting.length > 0) {
        return defer(async () => Promise.all(sources.map(createSourcePlan))).pipe(
          mergeMap((plans) => (plans.length > 0 ? streamSorted({ ...itemProps, plans, sorting }) : EMPTY)),
        );
      }
      return from(sources).pipe(
        mergeMap((source) => {
          // Paging the anchor would bind the entire target IdSet again for every page.
          if (filters?.length || (source.target.instanceIds?.length ?? 0) > PAGE_SIZE) {
            return from(createSourcePlan(source)).pipe(mergeMap((plan) => streamUnsorted({ ...itemProps, plan })));
          }
          return from(createValuePlan({ ...valuePlanProps, source })).pipe(
            mergeMap((plan) => pageAnchor({ ...itemProps, plan })),
          );
        }, QUERY_CONCURRENCY),
      );
    }),
  );
}

// Selects keys with only the joins filters and sorting need: value-only joins can make SQLite apply the filters
// after scanning every primary instance.
async function createKeyQuery(props: {
  imodelAccess: ECSchemaProvider;
  source: ContentSource;
  filters?: ContentValueFilter[];
  sorting: ContentQuerySort[];
}): Promise<KeyQuery> {
  const { imodelAccess, source, filters, sorting } = props;
  const parts = await buildKeyBaseQuery({
    schemaProvider: imodelAccess,
    source,
    filters,
    sortFields: sorting.map((sort) => sort.field),
  });
  const baseQuery = { parts };
  return {
    baseQuery,
    // Key projections select no values, so they own no join paths.
    projection: await buildSelectProjection({
      schemaProvider: imodelAccess,
      selectors: {},
      group: baseQuery,
      sorting,
      ownedPathKeys: new Set(),
    }),
  };
}

async function createValuePlan(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  descriptor: ContentDescriptor;
  selectors: ContentDefinition["selectors"];
  source: ContentSource;
  externalInputs: ExternalInput[];
}): Promise<ValuePlan> {
  const { imodelAccess, descriptor, selectors, source, externalInputs } = props;
  const propertySelectorPaths = Object.values(selectors)
    .filter((selector): selector is PropertySelectorDefinition => selector.kind === "property")
    .flatMap((selector) => (selector.pathFromTarget ? [selector.pathFromTarget] : []));
  const { anchor, additional = [] } = await buildValueBaseQuery({
    schemaProvider: imodelAccess,
    source,
    calculatedFields: Object.values(descriptor.fields).filter((field) => field.kind === "calculated"),
    cardinalityHints: collectPathCardinalities(descriptor, externalInputs),
    propertySelectorPaths,
  });
  // [anchor, ...additional] order matters: it is the tie-break order `assignPathOwnership` uses for a
  // key resolvable in more than one group's alias map but not a leaf path of any of them.
  const ownedPathKeys = assignPathOwnership(anchor, additional);
  const [anchorProjection, additionalProjections] = await Promise.all([
    buildSelectProjection({
      schemaProvider: imodelAccess,
      selectors,
      group: anchor,
      ownedPathKeys: ownedPathKeys.anchor,
    }),
    Promise.all(
      additional.map(async (group, index) =>
        buildSelectProjection({
          schemaProvider: imodelAccess,
          selectors,
          group,
          ownedPathKeys: ownedPathKeys.additional[index],
        }),
      ),
    ),
  ]);
  const createDecoder = (projection: SelectProjection) =>
    createRowDecoder({ columnNames: projection.columnNames, selectors });
  return {
    anchor: { baseQuery: anchor, projection: anchorProjection, rowDecoder: createDecoder(anchorProjection) },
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
 * longer, differently-grouped path) goes to the first group that can resolve it — `anchor`, then
 * `additional` in order — so the anchor wins ties.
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

/** Everything an item loader needs to query values and turn them into `ContentItem`s. */
interface ItemLoaderProps {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  descriptor: ContentDescriptor;
  projectContentValues: ContentValuesProjector;
  populateNavigationValues: NavigationValuePopulator | undefined;
  populateExternalValues: ExternalValuePopulator | undefined;
}

function pageAnchor(props: ItemLoaderProps & { plan: ValuePlan }): Observable<ContentItem> {
  const { imodelAccess, descriptor, projectContentValues, plan, populateNavigationValues, populateExternalValues } =
    props;
  const { columnNames } = plan.anchor.projection;
  const fetchPage = (cursor: Cursor | undefined): Observable<PageResult> =>
    readRows(imodelAccess, buildAnchorPageQuery({ plan, cursor })).pipe(
      mergeMap((anchorRows) => {
        const pageIds = anchorRows.map((row) => row[columnNames.primaryKey.id] as Id64String);
        return fetchGroupRows({ imodelAccess, groups: plan.additional.map((group) => ({ group, pageIds })) }).pipe(
          map((rowsByGroup) => ({ anchorRows, rowsByGroup })),
        );
      }),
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

/**
 * How `getItems` loads one content source's items: a key query selects the source's filtered and sorted primary
 * keys, then a value plan loads values for each batch of keys. The value plan is created only once the key query
 * returns a key, because it can take longer to create than it takes to run a key query that matches nothing.
 * Value queries don't repeat the filters, as their keys are already filtered.
 */
interface SourcePlan {
  keys: KeyQuery;
  createValuePlan: () => Promise<ValuePlan>;
}

// Streams a source's keys in no particular order and loads values for each batch of keys.
function streamUnsorted(props: ItemLoaderProps & { plan: SourcePlan }): Observable<ContentItem> {
  const { imodelAccess, plan } = props;
  const query = buildGroupQuery(plan.keys);
  return streamKeyBatches({
    imodelAccess,
    firstQuery: { ...query, ecsql: `${query.ecsql} LIMIT ${PAGE_SIZE}` },
    getRemainder: (firstBatch) => {
      // Without ORDER BY the unlimited query may return the first batch's keys in different positions.
      const { columnNames } = plan.keys.projection;
      const key = (row: ECSqlQueryRow) => toInstanceKeyString(decodePrimaryKey({ row, columnNames }));
      const loaded = new Set(firstBatch.map(key));
      return { query, skip: (row) => loaded.has(key(row)) };
    },
    loadBatch: createKeyBatchLoader({ ...props, plans: [plan] }),
  });
}

// Streams the keys of all sources in one sort order and loads values for each batch of keys.
function streamSorted(
  props: ItemLoaderProps & { plans: SourcePlan[]; sorting: ContentQuerySort[] },
): Observable<ContentItem> {
  const { imodelAccess, plans, sorting } = props;
  const keys = plans.map((plan) => plan.keys);
  return streamKeyBatches({
    imodelAccess,
    firstQuery: buildKeyStreamQuery({ keys, sorting, limit: PAGE_SIZE }),
    getRemainder: (firstBatch) => ({
      query: buildKeyStreamQuery({
        keys,
        sorting,
        cursor: readCursor({ row: firstBatch[firstBatch.length - 1], projection: keys[0].projection }),
      }),
    }),
    loadBatch: createKeyBatchLoader(props),
  });
}

// Limit the first query so a reader that buffers all matches doesn't delay the first items. Only a full
// first batch needs a second reader, which reads one batch ahead while the current batch loads values.
function streamKeyBatches(props: {
  imodelAccess: ECSqlQueryExecutor;
  firstQuery: ECSqlQueryDef;
  getRemainder: (firstBatch: ECSqlQueryRow[]) => { query: ECSqlQueryDef; skip?: (row: ECSqlQueryRow) => boolean };
  /** Called only with non-empty batches. */
  loadBatch: (rows: ECSqlQueryRow[]) => Observable<ContentItem[]>;
}): Observable<ContentItem> {
  const { imodelAccess, firstQuery, getRemainder, loadBatch } = props;
  const loadBatches = (firstBatch: ECSqlQueryRow[]) => {
    if (firstBatch.length === 0) {
      return EMPTY;
    }
    if (firstBatch.length < PAGE_SIZE) {
      return loadBatch(firstBatch).pipe(concatMap((items) => from(items)));
    }
    const { query, skip } = getRemainder(firstBatch);
    const reader = imodelAccess.createQueryReader(query, { rowFormat: "ECSqlPropertyNames" });
    let closed = false;
    const readBatch = () =>
      defer(async () => {
        const rows: ECSqlQueryRow[] = [];
        while (!closed && rows.length < PAGE_SIZE) {
          const result = await reader.next();
          if (result.done) {
            break;
          }
          if (!skip?.(result.value)) {
            rows.push(result.value);
          }
        }
        return rows;
      });
    const loadAndReadNext = (rows: ECSqlQueryRow[]): Observable<{ items?: ContentItem[]; next?: ECSqlQueryRow[] }> => {
      if (rows.length === 0) {
        return EMPTY;
      }
      if (rows.length < PAGE_SIZE) {
        return loadBatch(rows).pipe(map((items) => ({ items })));
      }
      return loadBatch(rows).pipe(
        // Emit items as soon as values load, without waiting for the next key batch.
        connect((values) =>
          merge(
            values.pipe(map((items) => ({ items }))),
            forkJoin([values, readBatch()]).pipe(map(([, next]) => ({ next }))),
          ),
        ),
      );
    };
    return loadAndReadNext(firstBatch).pipe(
      expand((step) => (step.next ? loadAndReadNext(step.next) : EMPTY)),
      concatMap((step) => (step.items ? from(step.items) : EMPTY)),
      finalize(() => {
        closed = true;
        void reader.return?.(undefined);
      }),
    );
  };
  return readRows(imodelAccess, firstQuery).pipe(mergeMap(loadBatches));
}

// Group IDs for fetching, but keep the original key order for materialization. A source's first matching
// batch creates its value plan; subsequent batches reuse it.
function createKeyBatchLoader(
  props: ItemLoaderProps & { plans: SourcePlan[] },
): (rows: ECSqlQueryRow[]) => Observable<ContentItem[]> {
  const { imodelAccess, descriptor, projectContentValues, populateNavigationValues, populateExternalValues, plans } =
    props;
  const keyColumns = plans[0].keys.projection.columnNames;
  const valuePlans = new Map<SourcePlan, Promise<ValuePlan>>();
  return (rows) => {
    const idsBySource = new Map<SourcePlan, Id64String[]>();
    const keys = rows.map((row) => {
      const source = plans.length === 1 ? plans[0] : plans[row[SOURCE_INDEX_COLUMN]];
      const key = decodePrimaryKey({ row, columnNames: keyColumns });
      getOrCreate({ map: idsBySource, key: source, createFunc: () => [] }).push(key.id);
      return key;
    });
    const batches = Array.from(idsBySource, async ([source, pageIds]) => ({
      plan: await getOrCreate({ map: valuePlans, key: source, createFunc: source.createValuePlan }),
      pageIds,
    }));
    return from(Promise.all(batches)).pipe(
      mergeMap((loaded) =>
        fetchGroupRows({
          imodelAccess,
          groups: loaded.flatMap(({ plan, pageIds }) =>
            [plan.anchor, ...plan.additional].map((group) => ({ group, pageIds })),
          ),
        }).pipe(map((rowsByGroup) => stitchPlans({ plans: loaded.map(({ plan }) => plan), rowsByGroup }))),
      ),
      mergeMap((valuesByKey) =>
        materializeItems({
          descriptor,
          projectContentValues,
          populateNavigationValues,
          populateExternalValues,
          rows: keys.map((primaryKey) => ({
            primaryKey,
            values: valuesByKey.get(toInstanceKeyString(primaryKey)) ?? {
              selectorValues: new Map(),
              relatedInstances: new Map(),
            },
          })),
        }),
      ),
    );
  };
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
    return populateExternalValues(rows.map((row) => row.values)).pipe(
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
  groups: Array<{ group: PlannedGroup; pageIds: Id64String[] }>;
}): Observable<Map<PlannedGroup, ECSqlQueryRow[]>> {
  const { imodelAccess, groups } = props;
  return from(groups).pipe(
    mergeMap(({ group, pageIds }) => {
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
  plans: ValuePlan[];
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
    // Decode additional groups against the anchor keys so a `"many"` group reports `[]` for a primary
    // that reached no related instance.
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
