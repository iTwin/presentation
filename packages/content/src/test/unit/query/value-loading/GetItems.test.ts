/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { describe, expect, it, vi } from "vitest";
import { ECSQL_PREFIX } from "../../../../content/InternalUtils.js";
import { PropertyField } from "../../../../content/model/Field.js";
import { serializeRelationshipPath } from "../../../../content/model/Utils.js";
import { PAGE_SIZE } from "../../../../content/query/QueryLimits.js";
import { getItems as getItemsImpl } from "../../../../content/query/value-loading/GetItems.js";
import {
  createEntityClass,
  createPrimitiveProperty,
  createRelationshipClass,
  createSchemaAccess,
} from "../../MetadataStubs.js";

import type { Id64String } from "@itwin/core-bentley";
import type {
  EC,
  ECSqlQueryDef,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  IInstanceLabelSelectClauseFactory,
} from "@itwin/presentation-shared";
import type { ContentSource, NonEmptyRelationshipPath } from "../../../../content/ContentTarget.js";
import type {
  ContentDefinition,
  PropertySelectorDefinition,
} from "../../../../content/definition-building/BuildContentDefinition.js";
import type { ExternalFieldsProvider } from "../../../../content/extensions/ExternalFieldsProvider.js";
import type { ContentDescriptor } from "../../../../content/model/ContentDescriptor.js";
import type { ContentQuerySort } from "../../../../content/query/SelectBuilder.js";
import type { PropertyValueReader } from "../../../../content/query/value-loading/RowDecoder.js";

/** Gives each fixture class a distinct `ECClassId`, which paging uses in its keyset cursor. */
const CLASS_IDS: Record<string, Id64String> = { ["Schema.A"]: "0xa", ["Schema.B"]: "0xb" };

const readProperty: PropertyValueReader = (_className, value) => value ?? undefined;

/** Builds a property selector definition, defaulting to the pass-through reader and a string type. */
function propertySelector(
  props: Pick<PropertySelectorDefinition, "id" | "propertyClassName" | "propertyName"> &
    Partial<Pick<PropertySelectorDefinition, "pathFromTarget" | "type" | "read">>,
): PropertySelectorDefinition {
  return { kind: "property", type: { kind: "primitive", type: "String" }, read: readProperty, ...props };
}

/**
 * Calls `getItems` with a label factory, since most cases here carry no navigation properties and so
 * never reach it. Cases that do pass their own.
 */
function getItems(
  props: Omit<Parameters<typeof getItemsImpl>[0], "labelsFactory"> & {
    labelsFactory?: IInstanceLabelSelectClauseFactory;
  },
) {
  return getItemsImpl({ labelsFactory: navLabelsFactory, ...props });
}

function createTestDefinition(
  contentDescriptor: ContentDescriptor,
  overrides: Partial<Omit<ContentDefinition, "descriptor">> = {},
): ContentDefinition {
  return {
    descriptor: contentDescriptor,
    selectors: {
      "Schema.A.Code": propertySelector({ id: "Schema.A.Code", propertyClassName: "Schema.A", propertyName: "Code" }),
    },
    fieldSelectorIds: { "Schema.A.Code": "Schema.A.Code" },
    externalInputs: [],
    externalProviders: [],
    ...overrides,
  };
}

const codeField: PropertyField = {
  category: { type: "target" },
  kind: "property",
  id: "Schema.A.Code",
  label: "Code",
  type: { kind: "primitive", type: "String" },
  propertyClassName: "Schema.A",
  propertyName: "Code",
  valueClassNames: ["Schema.A", "Schema.B"],
  primaryClassNames: ["Schema.A"],
};

const descriptor = {
  sources: [],
  categories: {},
  fields: { "Schema.A.Code": codeField },
} as unknown as ContentDescriptor;

const externalDescriptor = {
  sources: [],
  categories: {},
  fields: {
    "Schema.A.Code": codeField,
    "ext_v1:status": {
      kind: "external",
      id: "ext_v1:status",
      label: "Status",
      type: { kind: "primitive", type: "String" },
      providerId: "ext_v1",
    },
  },
} as unknown as ContentDescriptor;

function createExternalStatusDefinition(getValues: ExternalFieldsProvider["getValues"]): ContentDefinition {
  return createTestDefinition(externalDescriptor, {
    externalInputs: [{ propertyClassName: "Schema.A", propertyName: "Code", cardinality: "one" }],
    externalProviders: [
      {
        provider: {
          id: "ext_v1",
          fields: [{ id: "status", label: "Status", type: { kind: "primitive", type: "String" } }],
          getValues,
        },
        inputs: [{ key: "code", cardinality: "one", selectors: [{ selectorId: "Schema.A.Code" }] }],
        outputs: [{ localId: "status", fieldId: "ext_v1:status" }],
      },
    ],
  });
}

const navField: PropertyField = {
  category: { type: "target" },
  kind: "property",
  id: "Schema.A.Nav",
  label: "Nav",
  type: { kind: "navigation", targetClassName: "Schema.Target" },
  propertyClassName: "Schema.A",
  propertyName: "Nav",
  valueClassNames: ["Schema.A", "Schema.B"],
  primaryClassNames: ["Schema.A"],
};

const navDescriptor = {
  sources: [],
  categories: {},
  fields: { "Schema.A.Nav": navField },
} as unknown as ContentDescriptor;

const navRequirements = {
  selectors: {
    "Schema.A.Nav": propertySelector({
      id: "Schema.A.Nav",
      propertyClassName: "Schema.A",
      propertyName: "Nav",
      type: navField.type,
    }),
  },
  fieldSelectorIds: { "Schema.A.Nav": "Schema.A.Nav" },
} satisfies Pick<ContentDefinition, "selectors" | "fieldSelectorIds">;

/** Selects the target's `Label` property, so a lookup query's canned rows stay easy to assert against. */
const navLabelsFactory: IInstanceLabelSelectClauseFactory = {
  createSelectClause: async ({ classAlias }) => `[${classAlias}].[Label]`,
};

/** A primary row whose `$` blob carries a navigation target id, as the row decoder leaves it. */
function navValueRow(id: Id64String, targetId: Id64String | undefined): ECSqlQueryRow {
  return {
    ["pres_primary_class_name"]: "Schema.A",
    ["pres_primary_class_id"]: CLASS_IDS["Schema.A"],
    ["pres_primary_instance_id"]: id,
    ["this"]: JSON.stringify(targetId === undefined ? {} : { ["Nav"]: targetId }),
  };
}

/** Distinguishes a navigation target lookup from the primary value queries. */
function isNavLookup(query: ECSqlQueryDef): boolean {
  return query.ecsql.includes("[Schema].[Target]");
}

/** `[id, className, label]` — the column order a lookup query selects in, read as `"Indexes"`. */
function navTargetRow(id: Id64String, className: string, label: string): ECSqlQueryRow {
  return [id, className, label];
}

const manyPath: NonEmptyRelationshipPath = [
  { sourceClassName: "TestSchema.Primary", relationshipName: "TestSchema.RelMany", targetClassName: "TestSchema.Many" },
];

const relCodeField: PropertyField = {
  category: { type: "target" },
  kind: "property",
  id: "code",
  label: "Code",
  type: { kind: "primitive", type: "String" },
  propertyClassName: "TestSchema.Primary",
  propertyName: "Code",
  valueClassNames: ["TestSchema.Primary"],
  primaryClassNames: ["TestSchema.Primary"],
};

const relNameField: PropertyField = {
  category: { type: "target" },
  kind: "property",
  id: "name",
  label: "Name",
  type: { kind: "primitive", type: "String" },
  propertyClassName: "TestSchema.Many",
  propertyName: "Name",
  related: { pathFromTarget: manyPath, pathCardinality: "many", propertyClassKind: "target" },
  valueClassNames: ["TestSchema.Many"],
  primaryClassNames: ["TestSchema.Primary"],
};

const relDescriptor = {
  sources: [],
  categories: {},
  fields: { code: relCodeField, name: relNameField },
} as unknown as ContentDescriptor;

const relatedRequirements = {
  selectors: {
    code: propertySelector({ id: "code", propertyClassName: "TestSchema.Primary", propertyName: "Code" }),
    name: propertySelector({
      id: "name",
      propertyClassName: "TestSchema.Many",
      propertyName: "Name",
      pathFromTarget: manyPath,
    }),
  },
  fieldSelectorIds: { code: "code", name: "name" },
} satisfies Pick<ContentDefinition, "selectors" | "fieldSelectorIds">;

function createRelationalSource(primaryClass: EC.FullClassNameDotNotation, related: boolean): ContentSource {
  return {
    target: { primaryClass },
    resolvedPrimaryClasses: [primaryClass],
    resolvedDeclarations: related
      ? [
          {
            providerId: "provider_v1",
            declarationIndex: 0,
            paths: [{ path: manyPath, targetClassNames: ["TestSchema.Many"] }],
          },
        ]
      : [],
    resolvedExternalInputs: [],
  } as unknown as ContentSource;
}

function createRelationalIModelAccess(handler: (query: ECSqlQueryDef) => ECSqlQueryRow[]) {
  const relationalSchemaProvider = createSchemaAccess([
    createEntityClass({
      fullName: "TestSchema.Primary",
      properties: [createPrimitiveProperty({ name: "Code", declaringClass: "TestSchema.Primary" })],
    }),
    createEntityClass({
      fullName: "TestSchema.Many",
      properties: [createPrimitiveProperty({ name: "Name", declaringClass: "TestSchema.Many" })],
    }),
    createEntityClass({
      fullName: "TestSchema.Sort",
      properties: [createPrimitiveProperty({ name: "Name", declaringClass: "TestSchema.Sort" })],
    }),
    createEntityClass({ fullName: "TestSchema.Other" }),
    createRelationshipClass({ fullName: "TestSchema.RelMany", cardinality: "many" }),
    createRelationshipClass({ fullName: "TestSchema.RelSort" }),
  ]);
  const queries: ECSqlQueryDef[] = [];
  const createQueryReader = vi.fn((query: ECSqlQueryDef) => {
    queries.push(query);
    const rows = handler(query);
    return (async function* () {
      for (const row of rows) {
        yield row;
      }
    })();
  });
  const imodelAccess = { ...relationalSchemaProvider, createQueryReader };
  return { imodelAccess, queries };
}

function createSource(primaryClass: ContentSource["target"]["primaryClass"]): ContentSource {
  return {
    target: { primaryClass },
    resolvedPrimaryClasses: [primaryClass],
    resolvedDeclarations: [],
    resolvedExternalInputs: [],
  };
}

function valueRow(className: EC.FullClassNameDotNotation, id: Id64String, code: string, sort?: string): ECSqlQueryRow {
  const row: ECSqlQueryRow = {
    ["pres_primary_class_name"]: className,
    ["pres_primary_class_id"]: CLASS_IDS[className],
    ["pres_primary_instance_id"]: id,
    ["this"]: JSON.stringify({ ["Code"]: code }),
  };
  if (sort !== undefined) {
    row.pres_sort_0 = sort;
  }
  return row;
}

function keyRow(className: EC.FullClassNameDotNotation, id: Id64String, sort: string, sourceIndex = 0): ECSqlQueryRow {
  return {
    ["pres_source_index"]: sourceIndex,
    ["pres_primary_class_name"]: className,
    ["pres_primary_class_id"]: CLASS_IDS[className],
    ["pres_primary_instance_id"]: id,
    ["pres_sort_0"]: sort,
  };
}

// Key-first paging runs three kinds of queries: a first-page key query with `LIMIT`, an unlimited remainder key query
// that is read in batches, and value queries restricted to a batch of keys via `IdSet`. Tests that control
// remainder reads mock only the remainder key query and let the fixture serve the rest.

/** Loads values for a batch of primary keys, restricted via an `IdSet` join. */
function isValueQuery(query: ECSqlQueryDef): boolean {
  return query.ecsql.includes("IdSet");
}

/** Reads the first page of keys, bounded by `LIMIT`. */
function isFirstPageKeyQuery(query: ECSqlQueryDef): boolean {
  return query.ecsql.includes("LIMIT") && !isValueQuery(query);
}

/** Streams keys after the first page, without `LIMIT`. */
function isRemainderKeyQuery(query: ECSqlQueryDef): boolean {
  return !isFirstPageKeyQuery(query) && !isValueQuery(query);
}

/** Reads keys of multiple sources, combined with `UNION ALL`. */
function isMultiSourceKeyQuery(query: ECSqlQueryDef): boolean {
  return query.ecsql.includes("UNION ALL");
}

/** Continues after a previous page, using a keyset cursor predicate. */
function isNextPageQuery(query: ECSqlQueryDef): boolean {
  return query.ecsql.includes("WHERE");
}

function createIModelAccess(handler: (query: ECSqlQueryDef) => ECSqlQueryRow[]) {
  const queries: ECSqlQueryDef[] = [];
  let openReaders = 0;
  let closedReaders = 0;
  const createQueryReader = vi.fn((query: ECSqlQueryDef) => {
    queries.push(query);
    ++openReaders;
    const rows = handler(query);
    const iterator = (async function* () {
      for (const row of rows) {
        yield row;
      }
    })();
    const originalReturn = iterator.return.bind(iterator);
    iterator.return = async (value?: void) => {
      ++closedReaders;
      return originalReturn(value);
    };
    return iterator;
  });
  const codeProperty = createPrimitiveProperty({ name: "Code", declaringClass: "Schema.A" });
  const classB = createEntityClass({
    fullName: "Schema.B",
    properties: [codeProperty, createPrimitiveProperty({ name: "Label", declaringClass: "Schema.B" })],
  });
  const classA = createEntityClass({ fullName: "Schema.A", properties: [codeProperty], derivedClasses: [classB] });
  classB.baseClass = classA;
  const imodelAccess = {
    ...createSchemaAccess([classA, classB, createEntityClass({ fullName: "Schema.Target" })]),
    createQueryReader,
  };
  return {
    imodelAccess,
    queries,
    createQueryReader,
    getOpenReaders: () => openReaders,
    getClosedReaders: () => closedReaders,
  };
}

describe("getItems", () => {
  it.each([false, true])("returns no items without querying for no sources, sorted=%s", async (sorted) => {
    const { imodelAccess, createQueryReader } = createIModelAccess(() => []);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [],
        sorting: sorted ? [{ field: codeField, direction: "asc" }] : [],
      }),
    );
    expect(items).to.deep.equal([]);
    expect(createQueryReader).not.toHaveBeenCalled();
  });

  it("loads a single source page and decodes property values", async () => {
    const { imodelAccess, queries } = createIModelAccess(() => [
      valueRow("Schema.A", "0x1", "A1"),
      valueRow("Schema.A", "0x2", "A2"),
    ]);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
      }),
    );

    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(["0x1", "0x2"]);
    expect(items.map((item) => item.getValue(codeField))).to.deep.equal(["A1", "A2"]);
    // A single sub-PAGE_SIZE page needs one query and no additional-group stitching.
    expect(queries).to.have.lengthOf(1);
  });

  it("filters unsorted keys before loading selected values in bounded batches", async () => {
    const keyRows = Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, ""));
    const firstPage = keyRows.slice(0, PAGE_SIZE);
    const { imodelAccess, queries } = createIModelAccess((query) => {
      const bindings = query.bindings;
      const pageIds = bindings && !Array.isArray(bindings) ? bindings.pres_page_ids : undefined;
      if (pageIds?.type === "idset" && pageIds.value) {
        return Array.from(pageIds.value, (id) => valueRow("Schema.A", id, `V${id}`));
      }
      // Without ORDER BY the same keys can appear anywhere in the unlimited query.
      return isFirstPageKeyQuery(query)
        ? firstPage
        : [keyRows[PAGE_SIZE], ...firstPage, ...keyRows.slice(PAGE_SIZE + 1)];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
        filters: [{ field: codeField, operator: "is-equal", value: "A1" }],
      }),
    );

    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(keyRows.map((row) => row.pres_primary_instance_id));
    expect(items.map((item) => item.getValue(codeField))).to.deep.equal(
      keyRows.map((row) => `V${row.pres_primary_instance_id}`),
    );
    const keyQueries = queries.filter((query) => !isValueQuery(query));
    expect(keyQueries).toHaveLength(2);
    expect(keyQueries[0].ecsql).toContain(`LIMIT ${PAGE_SIZE}`);
    expect(keyQueries[1].ecsql).not.toContain("LIMIT");
    for (const query of keyQueries) {
      expect(query.ecsql).toContain("WHERE");
      expect(query.ecsql).not.toContain("ORDER BY");
      expect(query.bindings).toHaveProperty("pres_vf0");
    }
    const valueQueries = queries.filter(isValueQuery);
    expect(valueQueries).toHaveLength(3);
    for (const [index, { bindings }] of valueQueries.entries()) {
      expect(bindings).not.toHaveProperty("pres_vf0");
      const page = keyRows.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE);
      expect(bindings).toHaveProperty(
        "pres_page_ids.value",
        page.map((row) => row.pres_primary_instance_id),
      );
    }
  });

  it.each([0, 1])("does not reopen a filtered unsorted query with only %i matches", async (count) => {
    const { imodelAccess, queries } = createIModelAccess((query) => {
      if (isValueQuery(query)) {
        return [valueRow("Schema.A", "0x1", "A1")];
      }
      return count === 0 ? [] : [keyRow("Schema.A", "0x1", "")];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
        filters: [{ field: codeField, operator: "is-equal", value: "A1" }],
      }),
    );
    expect(items).toHaveLength(count);
    expect(queries).toHaveLength(1 + count);
    expect(queries[0].ecsql).toContain(`LIMIT ${PAGE_SIZE}`);
  });

  it("filters and sorts keys before loading values without the filters", async () => {
    const { imodelAccess, queries } = createIModelAccess((query) =>
      isValueQuery(query) ? [valueRow("Schema.A", "0x1", "A1")] : [keyRow("Schema.A", "0x1", "A1")],
    );
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
        filters: [{ field: codeField, operator: "is-equal", value: "A1" }],
        sorting: [{ field: codeField, direction: "asc" }],
      }),
    );

    expect(items.map((item) => item.getValue(codeField))).to.deep.equal(["A1"]);
    expect(queries).to.have.lengthOf(2);
    const [keyQuery, valueQuery] = queries;
    expect(keyQuery.ecsql).to.contain("ORDER BY");
    expect(keyQuery.ecsql).not.to.contain("[this].$ AS [this]");
    expect(Object.keys(keyQuery.bindings ?? {})).to.include("s0_pres_vf0");
    expect(isValueQuery(valueQuery)).to.equal(true);
    expect(Object.keys(valueQuery.bindings ?? {})).not.to.include("pres_vf0");
  });

  it("closes the unsorted filtered key reader when the consumer stops early", async () => {
    const helper = createIModelAccess((query) => {
      if (isFirstPageKeyQuery(query)) {
        return Array.from({ length: PAGE_SIZE }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, ""));
      }
      const bindings = query.bindings;
      const pageIds = bindings && !Array.isArray(bindings) ? bindings.pres_page_ids : undefined;
      return pageIds?.type === "idset" && pageIds.value
        ? Array.from(pageIds.value, (id) => valueRow("Schema.A", id, `V${id}`))
        : [];
    });
    // The second key batch never finishes reading, so only the consumer can end the stream.
    const next = vi.fn(async (): Promise<IteratorResult<ECSqlQueryRow>> => new Promise(() => {}));
    const close = vi.fn(async () => ({ done: true as const, value: undefined }));
    const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) =>
      !isRemainderKeyQuery(query)
        ? helper.imodelAccess.createQueryReader(query)
        : {
            [Symbol.asyncIterator]() {
              return this;
            },
            next,
            return: close,
          };
    const iterator = getItems({
      imodelAccess: { ...helper.imodelAccess, createQueryReader },
      getContentDefinition: async () => createTestDefinition(descriptor),
      sources: [createSource("Schema.A")],
      filters: [{ field: codeField, operator: "is-equal", value: "A1" }],
    })[Symbol.asyncIterator]();

    expect((await iterator.next()).done).to.equal(false);
    await iterator.return?.();

    expect(close).toHaveBeenCalledTimes(1);
    expect(helper.getClosedReaders()).to.equal(helper.getOpenReaders());
  });

  it("advances to the next page with a keyset cursor built from the last row", async () => {
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) =>
      valueRow("Schema.A", `0x${index + 1}`, `C${index}`),
    );
    const { imodelAccess, queries } = createIModelAccess((query) =>
      isNextPageQuery(query) ? [valueRow("Schema.A", "0xffff", "last")] : firstPage,
    );
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
      }),
    );

    expect(items).to.have.lengthOf(PAGE_SIZE + 1);
    // The second page carries a keyset WHERE seeded with the previous page's final primary key: its class id, then
    // its instance id.
    expect(queries).to.have.lengthOf(2);
    expect(queries[1].ecsql).to.contain("[pres_q].[pres_primary_class_id] > :pres_keyset_0");
    expect(queries[1].bindings).to.deep.include({
      ["pres_keyset_0"]: { type: "id", value: CLASS_IDS["Schema.A"] },
      ["pres_keyset_1"]: { type: "id", value: `0x${PAGE_SIZE}` },
    });
  });

  it("enumerates multiple unsorted sources with a per-source query", async () => {
    const { imodelAccess, queries } = createIModelAccess((query) =>
      query.ecsql.includes("[Schema].[A]") ? [valueRow("Schema.A", "0x1", "A1")] : [valueRow("Schema.B", "0x2", "B1")],
    );
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
      }),
    );

    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(["0x1", "0x2"]);
    expect(queries).to.have.lengthOf(2);
    expect(queries.every((query) => !isMultiSourceKeyQuery(query))).to.equal(true);
  });

  it("streams only the unsorted source with more than a page of explicit IDs", async () => {
    const ids = Array.from({ length: 2 * PAGE_SIZE + 1 }, (_, index) => `0x${index + 1}`);
    const small = createSource("Schema.A");
    small.target.instanceIds = ids.slice(0, PAGE_SIZE);
    const large = createSource("Schema.B");
    large.target.instanceIds = ids.slice(PAGE_SIZE);
    const { imodelAccess, queries } = createIModelAccess((query) => {
      if (query.ecsql.includes("[Schema].[A]")) {
        return [valueRow("Schema.A", ids[0], "A")];
      }
      // Only one of the requested IDs belongs to B. Its value query should bind just that ID.
      return query.ecsql.includes("[this].$ AS [this]")
        ? [valueRow("Schema.B", ids[PAGE_SIZE], "B")]
        : [keyRow("Schema.B", ids[PAGE_SIZE], "")];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [small, large],
      }),
    );

    expect(items.map((item) => item.getValue(codeField))).to.have.members(["A", "B"]);
    const smallQueries = queries.filter((query) => query.ecsql.includes("[Schema].[A]"));
    expect(smallQueries).toHaveLength(1);
    expect(smallQueries[0].ecsql).toContain("ORDER BY");
    const largeQueries = queries.filter((query) => query.ecsql.includes("[Schema].[B]"));
    expect(largeQueries).toHaveLength(2);
    expect(largeQueries[0].ecsql).not.toContain("ORDER BY");
    expect(largeQueries[0].bindings).toHaveProperty("pres_TargetInstanceIds.value", large.target.instanceIds);
    expect(largeQueries[1].bindings).toHaveProperty("pres_TargetInstanceIds.value", [ids[PAGE_SIZE]]);
  });

  it("orders multiple sorted sources with a two-phase key stream and value fetch", async () => {
    const { imodelAccess, queries } = createIModelAccess((query) => {
      if (isMultiSourceKeyQuery(query)) {
        // Key stream: globally ordered keys interleaving both sources.
        return [keyRow("Schema.A", "0x1", "A"), keyRow("Schema.B", "0x2", "B", 1), keyRow("Schema.A", "0x3", "C")];
      }
      // Value fetch: each source's values fetched by IdSet.
      return query.ecsql.includes("[Schema].[A]")
        ? [valueRow("Schema.A", "0x1", "A"), valueRow("Schema.A", "0x3", "C")]
        : [valueRow("Schema.B", "0x2", "B")];
    });
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
        sorting,
      }),
    );
    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(["0x1", "0x2", "0x3"]);
    expect(items.map((item) => item.getValue(codeField))).to.deep.equal(["A", "B", "C"]);
    // One key-stream query plus one value query per source.
    expect(queries[0].ecsql).to.contain("UNION ALL");
    expect(queries.filter(isValueQuery).map((query) => query.bindings)).toEqual([
      { pres_page_ids: { type: "idset", value: ["0x1", "0x3"] } },
      { pres_page_ids: { type: "idset", value: ["0x2"] } },
    ]);
  });

  it("closes every query reader it opens", async () => {
    const helper = createIModelAccess(() => [valueRow("Schema.A", "0x1", "A1")]);
    await collect(
      getItems({
        imodelAccess: helper.imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
      }),
    );

    expect(helper.getClosedReaders()).to.equal(helper.getOpenReaders());
    expect(helper.getOpenReaders()).to.be.greaterThan(0);
  });

  it("throws when a page row carries malformed instance JSON", async () => {
    const { imodelAccess } = createIModelAccess(() => [
      { ["pres_primary_class_name"]: "Schema.A", ["pres_primary_instance_id"]: "0x1", ["this"]: "{broken" },
    ]);
    await expect(
      collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(descriptor),
          sources: [createSource("Schema.A")],
        }),
      ),
    ).rejects.toThrow(/column "this"/);
  });

  it("throws when the anchor page query returns a duplicated primary row", async () => {
    // A "one"-hinted path that really reaches several instances multiplies anchor rows per primary; the
    // anchor's cardinality is always "one", so `decodeGroupRows` must catch this instead of silently
    // corrupting paging.
    const { imodelAccess } = createIModelAccess(() => [
      valueRow("Schema.A", "0x1", "A1"),
      valueRow("Schema.A", "0x1", "A1-duplicate"),
    ]);
    await expect(
      collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(descriptor),
          sources: [createSource("Schema.A")],
        }),
      ),
    ).rejects.toThrow(/"Schema.A:0x1"/);
  });

  it("yields nothing when the source page is empty", async () => {
    const { imodelAccess, queries } = createIModelAccess(() => []);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A")],
      }),
    );
    expect(items).to.have.lengthOf(0);
    expect(queries).to.have.lengthOf(1);
  });

  it("yields nothing when the sorted key stream is empty", async () => {
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const { imodelAccess } = createIModelAccess(() => []);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
        sorting,
      }),
    );
    expect(items).to.have.lengthOf(0);
  });

  it("yields a keyed instance even when no source supplies its values", async () => {
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const { imodelAccess } = createIModelAccess((query) =>
      isMultiSourceKeyQuery(query) ? [keyRow("Schema.A", "0x1", "A")] : [],
    );
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
        sorting,
      }),
    );
    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(["0x1"]);
    expect(items[0].getValue(codeField)).to.equal(undefined);
  });

  it("switches from a bounded first key page to one streaming reader and restricts value batches", async () => {
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const firstKeys = Array.from({ length: PAGE_SIZE }, (_, index) =>
      keyRow("Schema.A", `0x${index + 1}`, `C${index}`),
    );
    const { imodelAccess, queries } = createIModelAccess((query) => {
      if (isMultiSourceKeyQuery(query)) {
        return isFirstPageKeyQuery(query) ? firstKeys : [keyRow("Schema.A", "0xffff", "Z")];
      }
      return [];
    });
    const readDeclarations = vi.fn(() => []);
    const source = {
      ...createSource("Schema.A"),
      get resolvedDeclarations() {
        return readDeclarations();
      },
    };
    const unusedSource = {
      ...createSource("Schema.B"),
      get resolvedDeclarations(): never {
        throw new Error("Should not plan values for a source without matching keys.");
      },
    };
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [source, unusedSource],
        sorting,
      }),
    );
    expect(items).to.have.lengthOf(PAGE_SIZE + 1);
    const keyStreamQueries = queries.filter(isMultiSourceKeyQuery);
    expect(keyStreamQueries).to.have.lengthOf(2);
    expect(keyStreamQueries[0].ecsql).to.contain(`LIMIT ${PAGE_SIZE}`);
    expect(keyStreamQueries[1].ecsql).not.to.contain("LIMIT");
    // The streaming remainder starts after the first page's final row: its sort value, class id, then instance id.
    expect(keyStreamQueries[1].ecsql).to.contain("[pres_q].[pres_primary_class_id] > :pres_keyset_1");
    expect(keyStreamQueries[1].bindings).to.deep.include({
      ["pres_keyset_0"]: { type: "string", value: `C${PAGE_SIZE - 1}` },
      ["pres_keyset_1"]: { type: "id", value: CLASS_IDS["Schema.A"] },
      ["pres_keyset_2"]: { type: "id", value: `0x${PAGE_SIZE}` },
    });

    const valueQueries = queries.filter(isValueQuery);
    expect(readDeclarations).toHaveBeenCalledOnce();
    expect(valueQueries).to.have.lengthOf(2);
    expect(valueQueries[0].bindings).to.deep.include({
      pres_page_ids: { type: "idset", value: firstKeys.map((row) => row.pres_primary_instance_id) },
    });
    expect(valueQueries[1].bindings).to.deep.include({ pres_page_ids: { type: "idset", value: ["0xffff"] } });
  });

  it("preserves null sort values across sorted key-stream batches", async () => {
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const firstKeys: ECSqlQueryRow[] = Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({
      ...keyRow("Schema.A", `0x${index + 1}`, ""),
      pres_sort_0: null,
    }));
    const { imodelAccess, queries } = createIModelAccess((query) => {
      if (isMultiSourceKeyQuery(query)) {
        return isFirstPageKeyQuery(query) ? firstKeys.slice(0, PAGE_SIZE) : firstKeys.slice(PAGE_SIZE);
      }
      return [];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
        sorting,
      }),
    );
    expect(items.map((item) => item.primaryKey.id)).to.deep.equal(firstKeys.map((row) => row.pres_primary_instance_id));

    const keyStreamQueries = queries.filter(isMultiSourceKeyQuery);
    expect(keyStreamQueries).to.have.lengthOf(2);
    expect(keyStreamQueries[1].ecsql).toContain("IS NULL");
  });

  it.each([0, 1, PAGE_SIZE, PAGE_SIZE + 1, PAGE_SIZE * 3 + 1])(
    "streams %i single-source sorted rows in bounded batches",
    async (count) => {
      const rows = Array.from({ length: count }, (_, index) => valueRow("Schema.A", `0x${index + 1}`, "same", "same"));
      const helper = createIModelAccess((query) => {
        const ids = query.bindings && !Array.isArray(query.bindings) ? query.bindings.pres_page_ids : undefined;
        if (ids?.type === "idset") {
          const batchIds = new Set(ids.value);
          return rows.filter((row) => batchIds.has(row.pres_primary_instance_id)).reverse();
        }
        return isFirstPageKeyQuery(query) ? rows.slice(0, PAGE_SIZE) : rows.slice(PAGE_SIZE);
      });
      const getValues = vi.fn(async ({ items: batch }: { items: unknown[] }) => batch.map(() => ({ status: "ok" })));

      const items = await collect(
        getItems({
          imodelAccess: helper.imodelAccess,
          getContentDefinition: async () => createExternalStatusDefinition(getValues),
          sources: [createSource("Schema.A")],
          sorting: [{ field: codeField, direction: "desc" }],
        }),
      );
      expect(items.map((item) => item.primaryKey.id)).toEqual(rows.map((row) => row.pres_primary_instance_id));

      const keyQueries = helper.queries.filter((query) => !isValueQuery(query));
      expect(helper.queries).toHaveLength(1 + Math.ceil(count / PAGE_SIZE) + (count >= PAGE_SIZE ? 1 : 0));
      for (const keyQuery of keyQueries) {
        expect(keyQuery.ecsql).toContain(
          `ORDER BY [${ECSQL_PREFIX}q].[${ECSQL_PREFIX}sort_0] DESC, [${ECSQL_PREFIX}q].[${ECSQL_PREFIX}primary_class_id] ASC, [${ECSQL_PREFIX}q].[${ECSQL_PREFIX}primary_instance_id] ASC`,
        );
      }
      expect(keyQueries[0].ecsql).toContain(`LIMIT ${PAGE_SIZE}`);
      expect(keyQueries[0].ecsql).not.toContain("[this].$ AS [this]");
      for (const keyQuery of keyQueries.slice(1)) {
        expect(keyQuery.ecsql).not.toContain(`LIMIT`);
      }

      expect(items.map((item) => item.getValue(codeField))).toEqual(rows.map(() => "same"));
      const actualBatchSizes = getValues.mock.calls.map(([call]) => call.items.length);
      const expectedBatchSizes = Array.from({ length: Math.ceil(count / PAGE_SIZE) }, (_, index) =>
        Math.min(PAGE_SIZE, count - index * PAGE_SIZE),
      );
      expect(actualBatchSizes).toEqual(expectedBatchSizes);
      expect(helper.getClosedReaders()).toBe(helper.getOpenReaders());
    },
  );

  it.each([false, true])(
    "cancels the sorted reader once on early termination, multi-source=%s",
    async (multiSource) => {
      const rows = Array.from({ length: PAGE_SIZE * 3 }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, "same"));
      const helper = createIModelAccess((query) => {
        if (!isValueQuery(query)) {
          return isFirstPageKeyQuery(query) ? rows.slice(0, PAGE_SIZE) : rows.slice(PAGE_SIZE);
        }
        const ids = query.bindings && !Array.isArray(query.bindings) ? query.bindings.pres_page_ids : undefined;
        return ids?.type === "idset" ? Array.from(ids.value ?? [], (id) => valueRow("Schema.A", id, "same")) : [];
      });
      const iterator = getItems({
        imodelAccess: helper.imodelAccess,
        getContentDefinition: async () => createTestDefinition(descriptor),
        sources: multiSource ? [createSource("Schema.A"), createSource("Schema.B")] : [createSource("Schema.A")],
        sorting: [{ field: codeField, direction: "asc" }],
      })[Symbol.asyncIterator]();
      expect((await iterator.next()).done).toBe(false);
      await iterator.return?.();

      expect(helper.getClosedReaders()).toBe(helper.getOpenReaders());

      expect(helper.queries.filter(isValueQuery).every((query) => query.ecsql.includes("[Schema].[A]"))).toBe(true);
      const keyQueries = helper.queries.filter((query) => !isValueQuery(query));
      expect(keyQueries, "only the first-page and streaming remainder key queries should run").toHaveLength(2);
      expect(keyQueries[0].ecsql).toContain(`LIMIT ${PAGE_SIZE}`);
      expect(keyQueries[1].ecsql).not.toContain("LIMIT");
    },
  );

  it.each([false, true])("propagates sorted reader failures and closes it once, streaming=%s", async (streaming) => {
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, "same"));
    const helper = createIModelAccess((query) => (isFirstPageKeyQuery(query) ? firstPage : []));
    const failed = Promise.withResolvers<void>();
    const close = vi.fn(async () => ({ done: true as const, value: undefined }));
    const imodelAccess = {
      ...helper.imodelAccess,
      createQueryReader: (query: ECSqlQueryDef) =>
        streaming && !isRemainderKeyQuery(query)
          ? helper.imodelAccess.createQueryReader(query)
          : {
              [Symbol.asyncIterator]() {
                return this;
              },
              next: async () => {
                failed.resolve();
                throw new Error("reader failed");
              },
              return: close,
            },
    };
    await expect(
      collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () =>
            createExternalStatusDefinition(async ({ items: batch }) => {
              await failed.promise;
              return batch.map(() => ({ status: "ok" }));
            }),
          sources: [createSource("Schema.A")],
          sorting: [{ field: codeField, direction: "asc" }],
        }),
      ),
    ).rejects.toThrow("reader failed");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("prefetches during first-page enrichment without making the first items wait for the pending reader", async () => {
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, "same"));
    const helper = createIModelAccess((query) => (isFirstPageKeyQuery(query) ? firstPage : []));
    // The remainder read never completes until after cancellation.
    const pending = Promise.withResolvers<IteratorResult<ECSqlQueryRow>>();
    const next = vi.fn(async () => pending.promise);
    const close = vi.fn(async () => ({ done: true as const, value: undefined }));
    const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) =>
      !isRemainderKeyQuery(query)
        ? helper.imodelAccess.createQueryReader(query)
        : {
            [Symbol.asyncIterator]() {
              return this;
            },
            next,
            return: close,
          };
    let remainderReadsWhenEnrichmentStarted: number | undefined;
    const iterator = getItems({
      imodelAccess: { ...helper.imodelAccess, createQueryReader },
      getContentDefinition: async () =>
        createExternalStatusDefinition(async ({ items: batch }) => {
          remainderReadsWhenEnrichmentStarted ??= next.mock.calls.length;
          return batch.map(() => ({ status: "ok" }));
        }),
      sources: [createSource("Schema.A")],
      sorting: [{ field: codeField, direction: "asc" }],
    })[Symbol.asyncIterator]();

    // Getting an item while the remainder read is still pending shows the first page doesn't wait for it.
    expect((await iterator.next()).done).toBe(false);
    expect(remainderReadsWhenEnrichmentStarted, "remainder read should start before first-page enrichment").toBe(1);

    await iterator.return?.();
    expect(close).toHaveBeenCalledTimes(1);

    // A read that completes after cancellation must not start another one.
    pending.resolve({ done: false, value: keyRow("Schema.A", "0xffff", "same") });
    // The reader awaited this promise first, so its continuation runs before ours.
    await next.mock.results[0].value;
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("reads one key batch ahead while each batch loads values", async () => {
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, "same"));
    const helper = createIModelAccess((query) => (isFirstPageKeyQuery(query) ? firstPage : []));
    // Resolved when the remainder reader finishes reading the batch that follows each value batch.
    const nextBatchRead = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let remainderRowsRead = 0;
    const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) =>
      !isRemainderKeyQuery(query)
        ? helper.imodelAccess.createQueryReader(query)
        : (async function* () {
            for (let index = 0; index < PAGE_SIZE * 2; ++index) {
              if (++remainderRowsRead % PAGE_SIZE === 0) {
                nextBatchRead[remainderRowsRead / PAGE_SIZE - 1].resolve();
              }
              yield keyRow("Schema.A", `0x${PAGE_SIZE + index + 1}`, "same");
            }
            nextBatchRead[2].resolve();
          })();
    const progressAtValuesCall: Array<{ remainderRowsRead: number; valueQueries: number }> = [];
    const getValues = vi.fn(async ({ items: batch }: { items: unknown[] }) => {
      // Keep each batch's values pending until the next key batch has been read alongside them.
      await nextBatchRead[progressAtValuesCall.length].promise;
      progressAtValuesCall.push({ remainderRowsRead, valueQueries: helper.queries.filter(isValueQuery).length });
      return batch.map(() => ({ status: "ok" }));
    });
    const items = await collect(
      getItems({
        imodelAccess: { ...helper.imodelAccess, createQueryReader },
        getContentDefinition: async () => createExternalStatusDefinition(getValues),
        sources: [createSource("Schema.A")],
        sorting: [{ field: codeField, direction: "asc" }],
      }),
    );
    expect(items.map((item) => item.primaryKey.id)).toEqual(
      Array.from({ length: PAGE_SIZE * 3 }, (_, index) => `0x${index + 1}`),
    );
    // Each batch's values see exactly the next key batch read, and the next value query only starts after them.
    expect(progressAtValuesCall).toEqual([
      { remainderRowsRead: PAGE_SIZE, valueQueries: 1 },
      { remainderRowsRead: PAGE_SIZE * 2, valueQueries: 2 },
      { remainderRowsRead: PAGE_SIZE * 2, valueQueries: 3 },
    ]);
  });

  it.each([false, true])("supports sorted readers without a return method, streaming=%s", async (streaming) => {
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) => keyRow("Schema.A", `0x${index + 1}`, "same"));
    const helper = createIModelAccess((query) => (isFirstPageKeyQuery(query) ? firstPage : []));
    const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) =>
      streaming && !isRemainderKeyQuery(query)
        ? helper.imodelAccess.createQueryReader(query)
        : {
            [Symbol.asyncIterator]() {
              return this;
            },
            next: async () => ({ done: true, value: undefined }),
          };
    expect(
      await collect(
        getItems({
          imodelAccess: { ...helper.imodelAccess, createQueryReader },
          getContentDefinition: async () => createTestDefinition(descriptor),
          sources: [createSource("Schema.A")],
          sorting: [{ field: codeField, direction: "asc" }],
        }),
      ),
    ).toHaveLength(streaming ? PAGE_SIZE : 0);
  });

  it("keeps values separate for an id shared by two different-class sorted sources", async () => {
    // A `bis.Model` and its modeled `bis.Element` can share an `ECInstanceId`; stitching must key by
    // class+id, not id alone, or one class's values would leak into the other's item.
    const labelField: PropertyField = {
      ...codeField,
      id: "Schema.B.Label",
      label: "Label",
      propertyClassName: "Schema.B",
      propertyName: "Label",
      valueClassNames: ["Schema.B"],
    };
    const twoFieldDescriptor = {
      sources: [],
      categories: {},
      fields: { "Schema.A.Code": { ...codeField, valueClassNames: ["Schema.A"] }, "Schema.B.Label": labelField },
    } as unknown as ContentDescriptor;
    const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];
    const { imodelAccess } = createIModelAccess((query) => {
      if (isMultiSourceKeyQuery(query)) {
        return [keyRow("Schema.A", "0x1", "A"), keyRow("Schema.B", "0x1", "B", 1)];
      }
      if (query.ecsql.includes("[Schema].[A]")) {
        return [
          {
            ["pres_primary_class_name"]: "Schema.A",
            ["pres_primary_instance_id"]: "0x1",
            ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
          },
        ];
      }
      if (query.ecsql.includes("[Schema].[B]")) {
        return [
          {
            ["pres_primary_class_name"]: "Schema.B",
            ["pres_primary_instance_id"]: "0x1",
            ["this"]: JSON.stringify({ ["Label"]: "label-1" }),
          },
        ];
      }
      return [];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () =>
          createTestDefinition(twoFieldDescriptor, {
            selectors: {
              "Schema.A.Code": propertySelector({
                id: "Schema.A.Code",
                propertyClassName: "Schema.A",
                propertyName: "Code",
              }),
              "Schema.B.Label": propertySelector({
                id: "Schema.B.Label",
                propertyClassName: "Schema.B",
                propertyName: "Label",
              }),
            },
            fieldSelectorIds: { "Schema.A.Code": "Schema.A.Code", "Schema.B.Label": "Schema.B.Label" },
          }),
        sources: [createSource("Schema.A"), createSource("Schema.B")],
        sorting,
      }),
    );
    expect(items).to.have.lengthOf(2);
    const aItem = items.find((item) => item.primaryKey.className === "Schema.A")!;
    const bItem = items.find((item) => item.primaryKey.className === "Schema.B")!;
    expect(aItem.getValue(codeField)).to.equal("code-1");
    expect(aItem.getValue(labelField)).to.equal(undefined);
    expect(bItem.getValue(labelField)).to.equal("label-1");
    expect(bItem.getValue(codeField)).to.equal(undefined);
  });

  it("stitches a 1:many related group's values into the anchor page item", async () => {
    const { imodelAccess } = createRelationalIModelAccess((query) => {
      if (query.ecsql.includes("pres_t0")) {
        // Additional (1:many) group value query — carries only the related `Name` blob.
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "name-1" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      // Anchor page query — carries only the primary `Code` blob.
      return [
        {
          ["pres_primary_class_name"]: "TestSchema.Primary",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
        },
      ];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(relDescriptor, relatedRequirements),
        sources: [createRelationalSource("TestSchema.Primary", true)],
      }),
    );
    expect(items).to.have.lengthOf(1);
    expect(items[0].getValue(relCodeField)).to.equal("code-1");
    expect(items[0].getValue(relNameField)).to.deep.equal(["name-1"]);
  });

  it("doesn't query a related group when the anchor page is empty", async () => {
    const { imodelAccess, queries } = createRelationalIModelAccess(() => []);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(relDescriptor, relatedRequirements),
        sources: [createRelationalSource("TestSchema.Primary", true)],
      }),
    );
    expect(items).to.have.lengthOf(0);
    expect(queries).to.have.lengthOf(1);
  });

  it("loads the same related property separately through differently filtered paths", async () => {
    const filteredManyPathA: NonEmptyRelationshipPath = [
      { ...manyPath[0], instanceFilter: { expression: "this.Kind = 1" } },
    ];
    const filteredManyPathB: NonEmptyRelationshipPath = [
      { ...manyPath[0], instanceFilter: { expression: "this.Kind = 2" } },
    ];
    const filteredNameFieldA: PropertyField = {
      ...relNameField,
      id: PropertyField.computeId({
        propertyClassName: "TestSchema.Many",
        propertyName: "Name",
        pathFromTarget: filteredManyPathA,
      }),
      related: { pathFromTarget: filteredManyPathA, pathCardinality: "many", propertyClassKind: "target" },
    };
    const filteredNameFieldB: PropertyField = {
      ...relNameField,
      id: PropertyField.computeId({
        propertyClassName: "TestSchema.Many",
        propertyName: "Name",
        pathFromTarget: filteredManyPathB,
      }),
      related: { pathFromTarget: filteredManyPathB, pathCardinality: "many", propertyClassKind: "target" },
    };
    const filteredPathsDescriptor = {
      sources: [],
      categories: {},
      fields: { code: relCodeField, filteredNameA: filteredNameFieldA, filteredNameB: filteredNameFieldB },
    } as unknown as ContentDescriptor;
    function createFilteredPathsSource(primaryClass: EC.FullClassNameDotNotation): ContentSource {
      return {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedDeclarations: [
          {
            providerId: "provider_v1",
            declarationIndex: 0,
            paths: [
              { path: filteredManyPathA, targetClassNames: ["TestSchema.Many"] },
              { path: filteredManyPathB, targetClassNames: ["TestSchema.Many"] },
            ],
          },
        ],
        resolvedExternalInputs: [],
      };
    }

    const { imodelAccess, queries } = createRelationalIModelAccess((query) => {
      if (query.ecsql.includes("Kind = 1")) {
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "first" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      if (query.ecsql.includes("Kind = 2")) {
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t1"]: JSON.stringify({ ["ECInstanceId"]: "0x3", ["Name"]: "second" }),
            ["pres_t1_cls"]: "TestSchema.Many",
          },
        ];
      }
      return [
        {
          ["pres_primary_class_name"]: "TestSchema.Primary",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
        },
      ];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () =>
          createTestDefinition(filteredPathsDescriptor, {
            selectors: {
              code: relatedRequirements.selectors.code,
              filteredNameA: {
                ...relatedRequirements.selectors.name,
                id: "filteredNameA",
                pathFromTarget: filteredManyPathA,
              },
              filteredNameB: {
                ...relatedRequirements.selectors.name,
                id: "filteredNameB",
                pathFromTarget: filteredManyPathB,
              },
            },
            fieldSelectorIds: {
              [relCodeField.id]: "code",
              [filteredNameFieldA.id]: "filteredNameA",
              [filteredNameFieldB.id]: "filteredNameB",
            },
          }),
        sources: [createFilteredPathsSource("TestSchema.Primary")],
      }),
    );

    expect(filteredNameFieldA.id).to.not.equal(filteredNameFieldB.id);
    expect(items).to.have.lengthOf(1);
    expect(items[0].getValue(filteredNameFieldA)).to.deep.equal(["first"]);
    expect(items[0].getValue(filteredNameFieldB)).to.deep.equal(["second"]);
    expect(queries.filter((query) => query.ecsql.includes("Kind"))).to.have.lengthOf(2);
  });

  it("aligns index-i field values with index-i related instances across multiple rows of a 1:many group", async () => {
    const { imodelAccess } = createRelationalIModelAccess((query) => {
      if (query.ecsql.includes("pres_t0")) {
        // Additional (1:many) group value query — two rows for the same primary, one missing `Name`.
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "name-1" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x3" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      return [
        {
          ["pres_primary_class_name"]: "TestSchema.Primary",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
        },
      ];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(relDescriptor, relatedRequirements),
        sources: [createRelationalSource("TestSchema.Primary", true)],
      }),
    );
    expect(items).to.have.lengthOf(1);
    expect(items[0].getValue(relNameField)).to.deep.equal(["name-1", undefined]);

    const relatedInstances = items[0].getRelatedInstances({ pathFromTarget: manyPath });
    expect(relatedInstances.map((entry) => entry.key.id)).to.deep.equal(["0x2", "0x3"]);
    // Index alignment holds end to end: each related instance's own `getValue` sees only its row's hole.
    expect(relatedInstances[0].getValue(relNameField)).to.equal("name-1");
    expect(relatedInstances[1].getValue(relNameField)).to.equal(undefined);
  });

  it("populates an external field whose inputs span the anchor query and an additional related group", async () => {
    // Input-only requirements (no backing field) for an external field whose inputs span the anchor's direct
    // `Code` and the 1:many related group's `Name`.
    const relExternalDescriptor = {
      sources: [],
      categories: {},
      fields: {
        "ext_v1:combined": {
          kind: "external",
          id: "ext_v1:combined",
          label: "Combined",
          type: { kind: "primitive", type: "String" },
          providerId: "ext_v1",
        },
      },
    } as unknown as ContentDescriptor;
    const getValues = vi.fn(
      async ({ items: batch }: { items: Array<{ inputValues: { code: string; name: string[] } }> }) =>
        batch.map((item) => ({ combined: `${item.inputValues.code}+${item.inputValues.name.join(",")}` })),
    );
    const { imodelAccess } = createRelationalIModelAccess((query) => {
      if (query.ecsql.includes("pres_t0")) {
        // Additional (1:many) group value query — the provider's "name" input is read from here.
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "name-1" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      // Anchor page query — the provider's "code" input is read from here.
      return [
        {
          ["pres_primary_class_name"]: "TestSchema.Primary",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
        },
      ];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () =>
          createTestDefinition(relExternalDescriptor, {
            ...relatedRequirements,
            fieldSelectorIds: {},
            externalInputs: [
              { propertyClassName: "TestSchema.Primary", propertyName: "Code", cardinality: "one" },
              {
                propertyClassName: "TestSchema.Many",
                propertyName: "Name",
                pathFromTarget: manyPath,
                cardinality: "many",
              },
            ],
            externalProviders: [
              {
                provider: {
                  id: "ext_v1",
                  fields: [{ id: "combined", label: "Combined", type: { kind: "primitive", type: "String" } }],
                  getValues,
                },
                inputs: [
                  { key: "code", cardinality: "one", selectors: [{ selectorId: "code" }] },
                  {
                    key: "name",
                    cardinality: "many",
                    selectors: [{ selectorId: "name", pathKey: serializeRelationshipPath({ path: manyPath }) }],
                  },
                ],
                outputs: [{ localId: "combined", fieldId: "ext_v1:combined" }],
              },
            ],
          }),
        sources: [createRelationalSource("TestSchema.Primary", true)],
      }),
    );

    expect(getValues).toHaveBeenCalledWith({ items: [{ inputValues: { code: "code-1", name: ["name-1"] } }] });
    expect(items[0].getValue(relExternalDescriptor.fields["ext_v1:combined"])).to.equal("code-1+name-1");
  });

  it("merges anchor and additional group values for a sorted key without querying unmatched ID targets", async () => {
    const sorting: ContentQuerySort[] = [{ field: relCodeField, direction: "asc" }];
    const { imodelAccess, queries } = createRelationalIModelAccess((query) => {
      if (isMultiSourceKeyQuery(query)) {
        return [
          {
            ["pres_source_index"]: 0,
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_sort_0"]: "A",
          },
        ];
      }
      if (query.ecsql.includes("pres_t0")) {
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "name-1" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      if (query.ecsql.includes("[TestSchema].[Primary]")) {
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
          },
        ];
      }
      return [];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(relDescriptor, relatedRequirements),
        sources: [
          {
            ...createRelationalSource("TestSchema.Primary", true),
            target: { primaryClass: "TestSchema.Primary", instanceIds: ["0x1", "0x3"] },
          },
          {
            ...createRelationalSource("TestSchema.Other", false),
            target: { primaryClass: "TestSchema.Other", instanceIds: ["0x2"] },
          },
        ],
        sorting,
      }),
    );
    expect(items).to.have.lengthOf(1);
    expect(items[0].getValue(relCodeField)).to.equal("code-1");
    expect(items[0].getValue(relNameField)).to.deep.equal(["name-1"]);

    const valueQueries = queries.filter((query) => !isMultiSourceKeyQuery(query));
    expect(valueQueries).toHaveLength(2);
    for (const query of valueQueries) {
      expect(query.ecsql).not.toContain("pres_page");
      expect(query.bindings).toMatchObject({ pres_TargetInstanceIds: { type: "idset", value: ["0x1"] } });
    }
  });

  it("joins a sort-only related path in the key query but not in value queries", async () => {
    const sortOnlyPath: NonEmptyRelationshipPath = [
      {
        sourceClassName: "TestSchema.Primary",
        relationshipName: "TestSchema.RelSort",
        targetClassName: "TestSchema.Sort",
      },
    ];
    const sortField: PropertyField = {
      category: { type: "target" },
      kind: "property",
      id: "sortOnly",
      label: "SortOnly",
      type: { kind: "primitive", type: "String" },
      propertyClassName: "TestSchema.Sort",
      propertyName: "Name",
      related: { pathFromTarget: sortOnlyPath, pathCardinality: "one", propertyClassKind: "target" },
      valueClassNames: ["TestSchema.Sort"],
      primaryClassNames: ["TestSchema.Primary"],
    };
    const { imodelAccess, queries } = createRelationalIModelAccess((query) => {
      if (!isValueQuery(query)) {
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_sort_0"]: "sort-value",
          },
        ];
      }
      if (query.ecsql.includes("pres_t0")) {
        // Additional (1:many) group value query — carries only the related `Name` blob.
        return [
          {
            ["pres_primary_class_name"]: "TestSchema.Primary",
            ["pres_primary_instance_id"]: "0x1",
            ["pres_t0"]: JSON.stringify({ ["ECInstanceId"]: "0x2", ["Name"]: "name-1" }),
            ["pres_t0_cls"]: "TestSchema.Many",
          },
        ];
      }
      return [
        {
          ["pres_primary_class_name"]: "TestSchema.Primary",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "code-1" }),
        },
      ];
    });
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createTestDefinition(relDescriptor, relatedRequirements),
        sources: [createRelationalSource("TestSchema.Primary", true)],
        sorting: [{ field: sortField, direction: "asc" }],
      }),
    );
    expect(items).to.have.lengthOf(1);
    expect(items[0].getValue(relCodeField)).to.equal("code-1");
    expect(items[0].getValue(relNameField)).to.deep.equal(["name-1"]);

    const [keyQuery, ...valueQueries] = queries;
    expect(keyQuery.ecsql).to.contain("[TestSchema].[Sort]");
    expect(keyQuery.ecsql).not.to.contain("[TestSchema].[Many]");
    expect(valueQueries).to.have.lengthOf(2);
    for (const query of valueQueries) {
      expect(query.ecsql).not.to.contain("[TestSchema].[Sort]");
    }
  });

  it("populates external field values from the page's decoded input selectors", async () => {
    const getValues = vi.fn(async ({ items: batch }: { items: Array<{ inputValues: { code: string } }> }) =>
      batch.map((item) => ({ status: `${item.inputValues.code}!` })),
    );
    const { imodelAccess } = createIModelAccess(() => [
      valueRow("Schema.A", "0x1", "A1"),
      valueRow("Schema.A", "0x2", "A2"),
    ]);
    const items = await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createExternalStatusDefinition(getValues),
        sources: [createSource("Schema.A")],
      }),
    );

    expect(getValues).toHaveBeenCalledTimes(1);
    expect(items.map((item) => item.getValue(externalDescriptor.fields["ext_v1:status"]))).to.deep.equal([
      "A1!",
      "A2!",
    ]);
  });

  it("projects and decodes private prepared selectors absent from the public descriptor", async () => {
    const getValues = vi.fn(async ({ items: batch }: { items: Array<{ inputValues: { code: string } }> }) =>
      batch.map((item) => ({ status: `${item.inputValues.code}!` })),
    );
    const publicDescriptor: ContentDescriptor = {
      ...externalDescriptor,
      fields: { "ext_v1:status": externalDescriptor.fields["ext_v1:status"] },
    };
    const readCode = vi.fn(readProperty);
    const definition = {
      ...createExternalStatusDefinition(getValues),
      descriptor: publicDescriptor,
      selectors: {
        "Schema.A.Code": propertySelector({
          id: "Schema.A.Code",
          propertyClassName: "Schema.A",
          propertyName: "Code",
          read: readCode,
        }),
      },
      fieldSelectorIds: {},
    } satisfies ContentDefinition;
    const { imodelAccess, queries } = createIModelAccess(() => [valueRow("Schema.A", "0x1", "A1")]);

    const items = await collect(
      getItems({ imodelAccess, getContentDefinition: async () => definition, sources: [createSource("Schema.A")] }),
    );

    expect(queries[0].ecsql).to.contain("[this].$ AS [this]");
    expect(readCode).toHaveBeenCalledWith("Schema.A", "A1");
    expect(getValues).toHaveBeenCalledWith({ items: [{ inputValues: { code: "A1" } }] });
    expect(items[0].getValue(publicDescriptor.fields["ext_v1:status"])).to.equal("A1!");
  });

  it("calls an external fields provider once per loaded page", async () => {
    const getValues = vi.fn(async ({ items: batch }: { items: Array<unknown> }) => batch.map(() => ({ status: "ok" })));
    const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) =>
      valueRow("Schema.A", `0x${index + 1}`, `C${index}`),
    );
    const { imodelAccess } = createIModelAccess((query) =>
      isNextPageQuery(query) ? [valueRow("Schema.A", "0xffff", "last")] : firstPage,
    );
    await collect(
      getItems({
        imodelAccess,
        getContentDefinition: async () => createExternalStatusDefinition(getValues),
        sources: [createSource("Schema.A")],
      }),
    );

    expect(getValues).toHaveBeenCalledTimes(2);
  });

  it("propagates a rejection from an external fields provider", async () => {
    const definition = createExternalStatusDefinition(async () => Promise.reject(new Error("external service down")));
    const { imodelAccess } = createIModelAccess(() => [valueRow("Schema.A", "0x1", "A1")]);

    await expect(
      collect(
        getItems({ imodelAccess, getContentDefinition: async () => definition, sources: [createSource("Schema.A")] }),
      ),
    ).rejects.toThrow(/external service down/);
  });

  describe("navigation values", () => {
    it("loads a navigation field's target key and label", async () => {
      const { imodelAccess, queries } = createIModelAccess((query) =>
        isNavLookup(query)
          ? [navTargetRow("0x10", "Schema.TargetSub", "Target label")]
          : [navValueRow("0x1", "0x10"), navValueRow("0x2", undefined)],
      );
      const items = await collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(navDescriptor, navRequirements),
          sources: [createSource("Schema.A")],
        }),
      );

      expect(items.map((item) => item.getValue(navField))).to.deep.equal([
        { key: { className: "Schema.TargetSub", id: "0x10" }, label: "Target label" },
        undefined,
      ]);
      // One primary query plus one target lookup — the target is not joined into the value query.
      expect(queries).to.have.lengthOf(2);
      expect(queries[1].bindings).to.deep.equal({
        [`${ECSQL_PREFIX}nav_ids`]: { type: "idset", value: new Set(["0x10"]) },
      });
    });

    it("loads no targets and runs no lookup when a page references none", async () => {
      const { imodelAccess, queries } = createIModelAccess(() => [navValueRow("0x1", undefined)]);
      const items = await collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(navDescriptor, navRequirements),
          sources: [createSource("Schema.A")],
        }),
      );

      expect(items.map((item) => item.getValue(navField))).to.deep.equal([undefined]);
      expect(queries).to.have.lengthOf(1);
    });

    it("gives an external fields provider loaded navigation values rather than target ids", async () => {
      const getValues = vi.fn(async ({ items: batch }: { items: Array<unknown> }) => batch.map(() => ({ status: "" })));
      const definition = createTestDefinition(externalDescriptor, {
        ...navRequirements,
        externalInputs: [{ propertyClassName: "Schema.A", propertyName: "Nav", cardinality: "one" }],
        externalProviders: [
          {
            provider: {
              id: "ext_v1",
              fields: [{ id: "status", label: "Status", type: { kind: "primitive", type: "String" } }],
              getValues,
            },
            inputs: [{ key: "nav", cardinality: "one", selectors: [{ selectorId: "Schema.A.Nav" }] }],
            outputs: [{ localId: "status", fieldId: "ext_v1:status" }],
          },
        ],
      });
      const { imodelAccess } = createIModelAccess((query) =>
        isNavLookup(query) ? [navTargetRow("0x10", "Schema.Target", "Target label")] : [navValueRow("0x1", "0x10")],
      );

      await collect(
        getItems({ imodelAccess, getContentDefinition: async () => definition, sources: [createSource("Schema.A")] }),
      );

      expect(getValues).toHaveBeenCalledExactlyOnceWith({
        items: [{ inputValues: { nav: { key: { className: "Schema.Target", id: "0x10" }, label: "Target label" } } }],
      });
    });

    it("looks targets up once per page", async () => {
      const firstPage = Array.from({ length: PAGE_SIZE }, (_, index) => navValueRow(`0x${index + 1}`, "0x10"));
      const { imodelAccess, queries } = createIModelAccess((query) => {
        if (isNavLookup(query)) {
          return [navTargetRow("0x10", "Schema.Target", "Target label")];
        }
        return isNextPageQuery(query) ? [navValueRow("0xffff", "0x10")] : firstPage;
      });
      const items = await collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(navDescriptor, navRequirements),
          sources: [createSource("Schema.A")],
        }),
      );

      expect(items).to.have.lengthOf(PAGE_SIZE + 1);
      const expected = { key: { className: "Schema.Target", id: "0x10" }, label: "Target label" };
      expect(items[0].getValue(navField)).to.deep.equal(expected);
      expect(items[items.length - 1].getValue(navField)).to.deep.equal(expected);
      // The whole page's references share one lookup, so the two pages add two lookups in total.
      expect(queries.filter(isNavLookup)).to.have.lengthOf(2);
    });

    it("loads navigation values for globally sorted multi-source pages", async () => {
      const sortField: PropertyField = { ...navField, id: "Schema.A.Sort", propertyName: "Sort" };
      const { imodelAccess } = createIModelAccess((query) => {
        if (isNavLookup(query)) {
          return [navTargetRow("0x10", "Schema.Target", "Target label")];
        }
        if (isMultiSourceKeyQuery(query)) {
          return [keyRow("Schema.A", "0x1", "A"), keyRow("Schema.A", "0x2", "B")];
        }
        // Both primaries belong to the `Schema.A` source, so only its value query returns rows.
        return query.ecsql.includes("[Schema].[A]") ? [navValueRow("0x1", "0x10"), navValueRow("0x2", undefined)] : [];
      });
      const items = await collect(
        getItems({
          imodelAccess,
          getContentDefinition: async () => createTestDefinition(navDescriptor, navRequirements),
          sources: [createSource("Schema.A"), createSource("Schema.B")],
          sorting: [{ field: sortField, direction: "asc" }],
        }),
      );

      expect(items.map((item) => item.getValue(navField))).to.deep.equal([
        { key: { className: "Schema.Target", id: "0x10" }, label: "Target label" },
        undefined,
      ]);
    });

    it("propagates a target lookup failure", async () => {
      const { imodelAccess } = createIModelAccess((query) => {
        if (isNavLookup(query)) {
          throw new Error("target lookup failed");
        }
        return [navValueRow("0x1", "0x10")];
      });

      await expect(
        collect(
          getItems({
            imodelAccess,
            getContentDefinition: async () => createTestDefinition(navDescriptor, navRequirements),
            sources: [createSource("Schema.A")],
          }),
        ),
      ).rejects.toThrow(/target lookup failed/);
    });
  });
});
