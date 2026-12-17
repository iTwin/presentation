/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import { trimWhitespace } from "@itwin/presentation-shared";
import { PAGE_SIZE, SQLITE_MAX_COMPOUND_SELECT_TERMS } from "../../../../content/query/QueryLimits.js";
import {
  buildAnchorPageQuery,
  buildKeyStreamQuery,
  buildValueQuery,
  QUERY_ALIAS,
} from "../../../../content/query/value-loading/PageQueries.js";

import type { PropertyField } from "../../../../content/model/Field.js";
import type { BaseQueryGroup } from "../../../../content/query/BaseQuery.js";
import type { ContentQuerySort, SelectProjection } from "../../../../content/query/SelectBuilder.js";
import type { Cursor, SourcePlan } from "../../../../content/query/value-loading/PageQueries.js";

const codeField: PropertyField = {
  category: { type: "target" },
  kind: "property",
  id: "Schema.A.Code",
  label: "Code",
  type: { kind: "primitive", type: "String" },
  propertyClassName: "Schema.A",
  propertyName: "Code",
  valueClassNames: ["Schema.A"],
  primaryClassNames: ["Schema.A"],
};

function createBaseQueryGroup(overrides?: Partial<BaseQueryGroup["parts"]>): BaseQueryGroup {
  return {
    paths: [],
    cardinality: "one",
    parts: {
      source: { primaryClassName: "Schema.A", only: false, primaryClassAlias: "this" },
      joins: "",
      relatedClassAliases: new Map(),
      calculatedFieldAliases: new Map(),
      ...overrides,
    },
  };
}

function createProjection(overrides?: {
  primaryKey?: SelectProjection["columnNames"]["primaryKey"];
  propertyBlobs?: Record<string, string>;
  calculatedValues?: SelectProjection["columnNames"]["calculatedValues"];
  sort?: SelectProjection["sort"];
  bindings?: SelectProjection["bindings"];
}): SelectProjection {
  const primaryKey = overrides?.primaryKey ?? {
    className: "pres_primary_class_name",
    classId: "pres_primary_class_id",
    id: "pres_primary_instance_id",
  };
  const propertyBlobs = overrides?.propertyBlobs ?? { "Schema.A.Code": "this" };
  const calculatedValues = overrides?.calculatedValues ?? {};
  const sort = overrides?.sort ?? [];
  const select = [
    `ec_classname([this].[ECClassId], 's.c') AS [${primaryKey.className}]`,
    `[this].[ECClassId] AS [${primaryKey.classId}]`,
    `[this].[ECInstanceId] AS [${primaryKey.id}]`,
    ...[...new Set(Object.values(propertyBlobs))].map((alias) => `[${alias}].$ AS [${alias}]`),
    ...sort.map((entry) => `[this].$->[${entry.fieldId.split(".").pop() ?? entry.fieldId}] AS [${entry.column}]`),
  ];
  return {
    clauses: { select: `SELECT ${select.join(", ")}` },
    columnNames: { primaryKey, propertyBlobs, calculatedValues, relatedBlobs: {} },
    sort,
    ...(overrides?.bindings ? { bindings: overrides.bindings } : undefined),
  };
}

const sortColumn = { fieldId: "Schema.A.Code", column: "pres_sort_0", direction: "asc" } as const;
const sorting: ContentQuerySort[] = [{ field: codeField, direction: "asc" }];

// Number of terms in the largest compound SELECT of the given query, counting each nesting level separately.
function maxCompoundTerms(ecsql: string): number {
  const termsPerDepth = [1];
  let max = 1;
  for (let i = 0; i < ecsql.length; ++i) {
    if (ecsql[i] === "(") {
      termsPerDepth.push(1);
    } else if (ecsql[i] === ")") {
      termsPerDepth.pop();
    } else if (ecsql.startsWith("UNION ALL", i)) {
      const terms = ++termsPerDepth[termsPerDepth.length - 1];
      max = Math.max(max, terms);
    }
  }
  return max;
}

function createPlan(overrides?: {
  anchor?: { baseQuery?: BaseQueryGroup; projection?: SelectProjection; keyProjection?: SelectProjection };
  additional?: SourcePlan["additional"];
}): SourcePlan {
  return {
    anchor: {
      baseQuery: overrides?.anchor?.baseQuery ?? createBaseQueryGroup(),
      projection: overrides?.anchor?.projection ?? createProjection(),
      rowDecoder: () => ({ selectorValues: new Map(), relatedInstances: new Map() }),
      keyProjection: overrides?.anchor?.keyProjection ?? createProjection({ propertyBlobs: {} }),
    },
    additional: overrides?.additional ?? [],
  };
}

describe("buildAnchorPageQuery", () => {
  it("wraps the projection in a derived table with tie-breaker ordering and a page limit", () => {
    const query = buildAnchorPageQuery({ plan: createPlan() });
    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT [${QUERY_ALIAS}].*
        FROM (
          SELECT
            ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
            [this].[ECClassId] AS [pres_primary_class_id],
            [this].[ECInstanceId] AS [pres_primary_instance_id],
            [this].$ AS [this]
          FROM [Schema].[A] [this]
        ) [${QUERY_ALIAS}]
        ORDER BY [${QUERY_ALIAS}].[pres_primary_class_id] ASC, [${QUERY_ALIAS}].[pres_primary_instance_id] ASC
        LIMIT ${PAGE_SIZE}
      `),
    );
  });

  it("merges group and projection bindings", () => {
    const baseQuery = createBaseQueryGroup({ bindings: { a: { type: "int", value: 1 } } });
    const projection = createProjection({ bindings: { b: { type: "int", value: 2 } } });
    const query = buildAnchorPageQuery({ plan: createPlan({ anchor: { baseQuery, projection } }) });
    expect(query.bindings).to.deep.equal({ a: { type: "int", value: 1 }, b: { type: "int", value: 2 } });
  });

  it("continues unsorted keyset paging from the last primary key", () => {
    const cursor: Cursor = { sortValues: [], primaryKey: { classId: "0x10", id: "0x1" } };
    const query = buildAnchorPageQuery({ plan: createPlan(), cursor });
    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT [${QUERY_ALIAS}].*
        FROM (
          SELECT
            ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
            [this].[ECClassId] AS [pres_primary_class_id],
            [this].[ECInstanceId] AS [pres_primary_instance_id],
            [this].$ AS [this]
          FROM [Schema].[A] [this]
        ) [${QUERY_ALIAS}]
        WHERE
          [${QUERY_ALIAS}].[pres_primary_class_id] > :pres_keyset_0
          OR ([${QUERY_ALIAS}].[pres_primary_class_id] = :pres_keyset_0 AND [${QUERY_ALIAS}].[pres_primary_instance_id] > :pres_keyset_1)
        ORDER BY [${QUERY_ALIAS}].[pres_primary_class_id] ASC, [${QUERY_ALIAS}].[pres_primary_instance_id] ASC
        LIMIT ${PAGE_SIZE}
      `),
    );
    expect(query.bindings).toEqual({
      pres_keyset_0: { type: "id", value: "0x10" },
      pres_keyset_1: { type: "id", value: "0x1" },
    });
  });
});

describe("buildKeyStreamQuery", () => {
  it("rejects an empty plan list", () => {
    expect(() => buildKeyStreamQuery({ plans: [], sorting })).to.throw(
      "Cannot build a key stream query without source plans.",
    );
  });

  it("unions the sources' key streams under a single ordering without a page limit", () => {
    const query = buildKeyStreamQuery({ plans: [createPlan(), createPlan()], sorting });
    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT [${QUERY_ALIAS}].*
        FROM (
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id]
            FROM [Schema].[A] [this]
          )
          UNION ALL
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id]
            FROM [Schema].[A] [this]
          )
        ) [${QUERY_ALIAS}]
        ORDER BY [${QUERY_ALIAS}].[pres_primary_class_id] ASC, [${QUERY_ALIAS}].[pres_primary_instance_id] ASC
      `),
    );
  });

  it("namespaces each source's bindings by source index so shared names cannot collide", () => {
    const makeFilteredPlan = () =>
      createPlan({
        anchor: {
          baseQuery: createBaseQueryGroup({
            where: "WHERE [this].Code > :minCode",
            bindings: { minCode: { type: "string", value: "A" } },
          }),
        },
      });
    const query = buildKeyStreamQuery({ plans: [makeFilteredPlan(), makeFilteredPlan()], sorting });
    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT [${QUERY_ALIAS}].*
        FROM (
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id]
            FROM [Schema].[A] [this]
            WHERE [this].Code > :s0_minCode
          )
          UNION ALL
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id]
            FROM [Schema].[A] [this]
            WHERE [this].Code > :s1_minCode
          )
        ) [${QUERY_ALIAS}]
        ORDER BY [${QUERY_ALIAS}].[pres_primary_class_id] ASC, [${QUERY_ALIAS}].[pres_primary_instance_id] ASC
      `),
    );
    expect(Object.keys(query.bindings ?? {})).to.have.members(["s0_minCode", "s1_minCode"]);
  });

  it.each([false, true])(
    "does not cascade parameter namespacing for prefix-overlapping bindings (reversed order: %s)",
    (reverse) => {
      const bindings = Object.fromEntries(
        (reverse ? ["s0_x", "x"] : ["x", "s0_x"]).map((name) => [name, { type: "string" as const, value: name }]),
      );
      const plan = createPlan({
        anchor: {
          baseQuery: createBaseQueryGroup({
            where: "WHERE [this].Code = :x OR [this].Code = :s0_x OR [this].Code = :x_suffix OR [this].Note = ':x'",
            bindings,
          }),
        },
      });

      const query = buildKeyStreamQuery({ plans: [plan], sorting: [] });

      expect(query.ecsql).toContain(
        "WHERE [this].Code = :s0_x OR [this].Code = :s0_s0_x OR [this].Code = :x_suffix OR [this].Note = ':x'",
      );
      expect(query.bindings).toEqual({
        ["s0_x"]: { type: "string", value: "x" },
        ["s0_s0_x"]: { type: "string", value: "s0_x" },
      });
    },
  );

  it("orders the stream by sort values followed by numeric class and instance ids", () => {
    const makePlan = () =>
      createPlan({ anchor: { keyProjection: createProjection({ propertyBlobs: {}, sort: [sortColumn] }) } });
    const query = buildKeyStreamQuery({ plans: [makePlan(), makePlan()], sorting });
    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT [${QUERY_ALIAS}].*
        FROM (
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id],
              [this].$->[Code] AS [pres_sort_0]
            FROM [Schema].[A] [this]
          )
          UNION ALL
          SELECT * FROM (
            SELECT
              ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
              [this].[ECClassId] AS [pres_primary_class_id],
              [this].[ECInstanceId] AS [pres_primary_instance_id],
              [this].$->[Code] AS [pres_sort_0]
            FROM [Schema].[A] [this]
          )
        ) [${QUERY_ALIAS}]
        ORDER BY [${QUERY_ALIAS}].[pres_sort_0] ASC, [${QUERY_ALIAS}].[pres_primary_class_id] ASC, [${QUERY_ALIAS}].[pres_primary_instance_id] ASC
      `),
    );
    expect(query.bindings).toEqual({});
  });

  it("nests the union into groups when there are more sources than a compound SELECT allows", () => {
    const plans = Array.from({ length: SQLITE_MAX_COMPOUND_SELECT_TERMS * 2 + 1 }, () => createPlan());
    const query = buildKeyStreamQuery({ plans, sorting });

    // Every source is still a branch of the union...
    expect(query.ecsql.match(/FROM \[Schema\]\.\[A\] \[this\]/g)).to.have.lengthOf(plans.length);
    // ...but no single compound SELECT has more terms than the limit.
    expect(maxCompoundTerms(query.ecsql)).to.be.at.most(SQLITE_MAX_COMPOUND_SELECT_TERMS);
  });

  it("limits the first batch and resumes the remainder after its last key", () => {
    const plans = [
      createPlan({ anchor: { keyProjection: createProjection({ propertyBlobs: {}, sort: [sortColumn] }) } }),
    ];
    expect(buildKeyStreamQuery({ plans, sorting, limit: PAGE_SIZE }).ecsql).toContain(`LIMIT ${PAGE_SIZE}`);
    const query = buildKeyStreamQuery({
      plans,
      sorting,
      cursor: { sortValues: ["A"], primaryKey: { classId: "0x10", id: "0x1" } },
    });
    expect(query.ecsql).not.toContain("LIMIT");
    expect(query.ecsql).toContain("WHERE");
    expect(query.bindings).toEqual({
      pres_keyset_0: { type: "string", value: "A" },
      pres_keyset_1: { type: "id", value: "0x10" },
      pres_keyset_2: { type: "id", value: "0x1" },
    });
    expect(query.ecsql).toContain("[pres_q].[pres_sort_0] > :pres_keyset_0");
    expect(query.ecsql).toContain("ORDER BY [pres_q].[pres_sort_0] ASC");
  });

  it("throws when a cursor references a non-primitive sort field", () => {
    const structSorting: ContentQuerySort[] = [
      {
        field: { ...codeField, type: { kind: "struct", className: "TestSchema.TestStruct", members: [] } },
        direction: "asc",
      },
    ];
    expect(() =>
      buildKeyStreamQuery({
        plans: [createPlan({ anchor: { keyProjection: createProjection({ propertyBlobs: {}, sort: [sortColumn] }) } })],
        sorting: structSorting,
        cursor: { sortValues: ["A"], primaryKey: { classId: "0x10", id: "0x1" } },
      }),
    ).toThrow(/not a primitive/);
  });
});

describe("buildValueQuery", () => {
  it("restricts the group to a page of ids, looked up from an IdSet", () => {
    const baseQuery = createBaseQueryGroup({
      joins: "LEFT JOIN [Schema].[B] [pres_t0] ON [pres_t0].[Id] = [this].[B].[Id]",
    });
    const projection = createProjection();
    const query = buildValueQuery({ baseQuery, projection, pageIds: ["0x1", "0x2"] });

    expect(trimWhitespace(query.ecsql)).to.equal(
      trimWhitespace(`
        SELECT
          ec_classname([this].[ECClassId], 's.c') AS [pres_primary_class_name],
          [this].[ECClassId] AS [pres_primary_class_id],
          [this].[ECInstanceId] AS [pres_primary_instance_id],
          [this].$ AS [this]
        FROM IdSet(:pres_page_ids) [pres_page_ids]
        CROSS JOIN [Schema].[A] [this] ON [this].[ECInstanceId] = [pres_page_ids].[id]
        LEFT JOIN [Schema].[B] [pres_t0] ON [pres_t0].[Id] = [this].[B].[Id]
      `),
    );
    expect(query.bindings).to.deep.equal({ ["pres_page_ids"]: { type: "idset", value: ["0x1", "0x2"] } });
  });

  it("rejects a page ID binding that conflicts with an instance filter", () => {
    const baseQuery = createBaseQueryGroup({
      where: "WHERE [this].[Code] = :pres_page_ids",
      bindings: { pres_page_ids: { type: "string", value: "A" } },
    });
    expect(() => buildValueQuery({ baseQuery, projection: createProjection(), pageIds: ["0x1"] })).to.throw(
      'Duplicate ECSQL binding name "pres_page_ids" with different values.',
    );
  });

  it("reuses the target IdSet for the supplied page IDs", () => {
    const baseQuery = createBaseQueryGroup({
      where: "WHERE [this].[Code] = :code",
      bindings: {
        pres_TargetInstanceIds: { type: "idset", value: ["0x1", "0x2"] },
        code: { type: "string", value: "A" },
      },
      source: {
        primaryClassName: "Schema.A",
        only: false,
        primaryClassAlias: "this",
        instanceIds: { binding: "pres_TargetInstanceIds", ids: new Set(["0x1", "0x2"]) },
      },
    });
    const projection = createProjection();
    const query = buildValueQuery({ baseQuery, projection, pageIds: ["0x2"] });

    expect(trimWhitespace(query.ecsql)).toBe(
      trimWhitespace(`
        ${projection.clauses.select}
        FROM IdSet(:pres_TargetInstanceIds) [pres_TargetInstanceIds]
        CROSS JOIN [Schema].[A] [this] ON [this].[ECInstanceId] = [pres_TargetInstanceIds].[id]
        WHERE [this].[Code] = :code
      `),
    );
    expect(query.bindings).toEqual({
      pres_TargetInstanceIds: { type: "idset", value: ["0x2"] },
      code: { type: "string", value: "A" },
    });
  });
});
