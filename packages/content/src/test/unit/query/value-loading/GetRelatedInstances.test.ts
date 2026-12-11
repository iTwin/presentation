/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { describe, expect, it, vi } from "vitest";
import {
  getRelatedInstances,
  getRelatedInstancesSize,
  getRelatedInstancesSizes,
} from "../../../../content/query/value-loading/GetRelatedInstances.js";
import {
  createEntityClass,
  createPrimitiveProperty,
  createRelationshipClass,
  createSchemaAccess,
} from "../../MetadataStubs.js";

import type { ECSqlQueryExecutor, ECSqlQueryRow, IInstanceLabelSelectClauseFactory } from "@itwin/presentation-shared";
import type { NonEmptyRelationshipPath } from "../../../../content/ContentTarget.js";
import type { ContentDefinition } from "../../../../content/definition-building/BuildContentDefinition.js";
import type { PropertyField } from "../../../../content/model/Field.js";

const relClass = createRelationshipClass({
  fullName: "TestSchema.LinkRel",
  cardinality: "many",
  properties: [
    createPrimitiveProperty({ name: "Weight", declaringClass: "TestSchema.LinkRel", primitiveType: "Double" }),
  ],
});
const navRelClass = createRelationshipClass({ fullName: "TestSchema.NavRel", cardinality: "one" });
const primaryClass = createEntityClass({
  fullName: "TestSchema.Primary",
  properties: [
    {
      name: "Target",
      label: "Target",
      class: { fullName: "TestSchema.Primary" },
      kind: "navigation",
      isNavigation: () => true,
      relationshipClass: navRelClass,
      direction: "Forward",
      isReadOnly: false,
    } as unknown as ReturnType<typeof createPrimitiveProperty>,
  ],
});
const targetClass = createEntityClass({
  fullName: "TestSchema.Target",
  properties: [createPrimitiveProperty({ name: "Name", declaringClass: "TestSchema.Target" })],
});
const navTargetClass = createEntityClass({ fullName: "TestSchema.NavTarget" });

const linkPath: NonEmptyRelationshipPath = [
  {
    sourceClassName: "TestSchema.Primary",
    relationshipName: "TestSchema.LinkRel",
    targetClassName: "TestSchema.Target",
  },
];

const navPath: NonEmptyRelationshipPath = [
  {
    sourceClassName: "TestSchema.Primary",
    relationshipName: "TestSchema.NavRel",
    targetClassName: "TestSchema.Target",
  },
];

const labelsFactory: IInstanceLabelSelectClauseFactory = {
  createSelectClause: async ({ classAlias }) => `[${classAlias}].[Label]`,
};

function createTestAccess(
  rowsByQuery: (query: { ecsql: string; bindings?: Record<string, unknown> }) => ECSqlQueryRow[],
  options?: { hiddenTargetSubclasses?: Array<{ fullName: `${string}.${string}` }> },
) {
  const schemaAccess = createSchemaAccess([primaryClass, targetClass, navTargetClass, relClass, navRelClass]);
  const queries: Array<{ ecsql: string; bindings?: Record<string, unknown> }> = [];
  const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) => {
    queries.push({ ecsql: query.ecsql, bindings: query.bindings as Record<string, unknown> | undefined });
    const rows = rowsByQuery({ ecsql: query.ecsql, bindings: query.bindings as Record<string, unknown> | undefined });
    return (async function* () {
      for (const row of rows) {
        yield row;
      }
    })();
  };
  return {
    queries,
    imodelAccess: {
      ...schemaAccess,
      getHiddenClassesTree: async () =>
        (options?.hiddenTargetSubclasses ?? []).map(({ fullName }) => ({
          fullName,
          state: "hide" as const,
          children: [],
        })),
      createQueryReader,
    },
  };
}

function createDefinition(fields: PropertyField[]): ContentDefinition {
  return {
    descriptor: { sources: [], fields: Object.fromEntries(fields.map((field) => [field.id, field])), categories: {} },
    selectors: {},
    fieldSelectorIds: {},
    externalInputs: [],
    externalProviders: [],
  };
}

describe("getRelatedInstancesSize", () => {
  it("returns 0 without querying when primaryKey class does not derive from path source class", async () => {
    const { imodelAccess, queries } = createTestAccess(() => [{ count: 5 }]);
    const count = await getRelatedInstancesSize({
      imodelAccess,
      primaryKey: { className: "TestSchema.Target", id: "0x1" },
      pathFromTarget: linkPath,
    });
    expect(count).toBe(0);
    expect(queries).toHaveLength(0);
  });

  it("returns the count from the query and handles empty result sets", async () => {
    const { imodelAccess } = createTestAccess(() => [{ pathIndex: 0, count: 7 }]);
    await expect(
      getRelatedInstancesSize({
        imodelAccess,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: linkPath,
      }),
    ).resolves.toBe(7);

    const { imodelAccess: emptyAccess } = createTestAccess(() => []);
    await expect(
      getRelatedInstancesSize({
        imodelAccess: emptyAccess,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: linkPath,
      }),
    ).resolves.toBe(0);
  });
});

describe("getRelatedInstancesSizes", () => {
  it("returns an empty array without querying when pathsFromTarget is empty", async () => {
    const { imodelAccess, queries } = createTestAccess(() => []);
    await expect(
      getRelatedInstancesSizes({
        imodelAccess,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathsFromTarget: [],
      }),
    ).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it("batches single-step paths sharing a relationship into one GROUP BY query", async () => {
    const targetSubA = createEntityClass({ fullName: "TestSchema.TargetSubA", baseClass: targetClass });
    const targetSubB = createEntityClass({ fullName: "TestSchema.TargetSubB", baseClass: targetClass });
    const groupedRel = createRelationshipClass({ fullName: "TestSchema.GroupedRel", cardinality: "many" });
    (groupedRel.target as { abstractConstraint?: unknown }).abstractConstraint = targetClass;
    (groupedRel.source as { constraintClasses?: unknown }).constraintClasses = [primaryClass];

    const schemaAccess = createSchemaAccess([primaryClass, targetClass, targetSubA, targetSubB, groupedRel]);
    const queries: Array<{ ecsql: string }> = [];
    const imodelAccess = {
      ...schemaAccess,
      createQueryReader: (query: { ecsql: string }) => {
        queries.push({ ecsql: query.ecsql });
        return (async function* () {
          yield { targetClass: "TestSchema.TargetSubA", count: 3 };
          yield { targetClass: "TestSchema.TargetSubB", count: 5 };
        })();
      },
    };

    const counts = await getRelatedInstancesSizes({
      imodelAccess,
      primaryKey: { className: "TestSchema.Primary", id: "0x1" },
      pathsFromTarget: [
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.GroupedRel",
            targetClassName: "TestSchema.TargetSubA",
          },
        ],
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.GroupedRel",
            targetClassName: "TestSchema.TargetSubB",
          },
        ],
      ],
    });

    expect(queries).toHaveLength(1);
    expect(queries[0].ecsql).toContain("GROUP BY");
    expect(counts).toEqual([3, 5]);
  });

  it("batches filtered, reverse, and non-groupable paths into UNION ALL with namespaced bindings", async () => {
    const targetSubA = createEntityClass({ fullName: "TestSchema.TargetSubA", baseClass: targetClass });
    const targetSubB = createEntityClass({ fullName: "TestSchema.TargetSubB", baseClass: targetClass });
    const reverseRel = createRelationshipClass({ fullName: "TestSchema.ReverseRel", cardinality: "many" });
    (reverseRel.source as { constraintClasses?: unknown }).constraintClasses = [targetClass];

    const schemaAccess = createSchemaAccess([primaryClass, targetClass, targetSubA, targetSubB, relClass, reverseRel]);
    const queries: Array<{ ecsql: string; bindings?: Record<string, unknown> }> = [];
    const createQueryReader: ECSqlQueryExecutor["createQueryReader"] = (query) => {
      queries.push({ ecsql: query.ecsql, bindings: query.bindings as Record<string, unknown> | undefined });
      if (query.ecsql.includes("GROUP BY")) {
        return (async function* () {
          yield { targetClass: "TestSchema.TargetSubA", count: 2 };
        })();
      }
      return (async function* () {
        yield { pathIndex: 2, count: 4 };
        yield { pathIndex: 3, count: 6 };
        yield { pathIndex: 4, count: 8 };
      })();
    };
    const imodelAccess = { ...schemaAccess, createQueryReader };

    const counts = await getRelatedInstancesSizes({
      imodelAccess,
      primaryKey: { className: "TestSchema.Primary", id: "0x1" },
      pathsFromTarget: [
        // 0 & 1: grouped reverse paths via single constraintClass
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.ReverseRel",
            targetClassName: "TestSchema.TargetSubA",
            relationshipReverse: true,
          },
        ],
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.ReverseRel",
            targetClassName: "TestSchema.TargetSubB",
            relationshipReverse: true,
          },
        ],
        // 2 & 3: same relationship with no abstractConstraint/constraintClasses -> falls back to UNION ALL
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.LinkRel",
            targetClassName: "TestSchema.TargetSubA",
          },
        ],
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.LinkRel",
            targetClassName: "TestSchema.TargetSubB",
          },
        ],
        // 4: filtered path with binding -> UNION ALL with namespaced binding
        [
          {
            sourceClassName: "TestSchema.Primary",
            relationshipName: "TestSchema.LinkRel",
            targetClassName: "TestSchema.Target",
            instanceFilter: { expression: "this.Name = :name", bindings: { name: { type: "string", value: "x" } } },
          },
        ],
      ],
    });

    expect(queries).toHaveLength(2);
    expect(queries[0].ecsql).toContain("GROUP BY");
    expect(queries[1].ecsql).toContain("UNION ALL");
    expect(queries[1].bindings).toMatchObject({ ["p0_name"]: { type: "string", value: "x" } });
    expect(counts).toEqual([2, 0, 4, 6, 8]);
  });
});

describe("getRelatedInstances", () => {
  it("returns empty without querying when primaryKey class does not derive from path source class", async () => {
    const { imodelAccess, queries } = createTestAccess(() => []);
    const items = await collect(
      getRelatedInstances({
        imodelAccess,
        getContentDefinition: async () => createDefinition([]),
        labelsFactory,
        primaryKey: { className: "TestSchema.Target", id: "0x1" },
        pathFromTarget: linkPath,
      }),
    );
    expect(items).toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it("projects identity columns without $ blobs when no descriptor fields match the path, supports paging and labels", async () => {
    const { imodelAccess, queries } = createTestAccess(() => [
      {
        ["pres_target_id"]: "0x2",
        ["pres_target_cls"]: "TestSchema.Target",
        ["pres_rel_id"]: "0x10",
        ["pres_rel_cls"]: "TestSchema.LinkRel",
        ["pres_label"]: "Target Two",
      },
    ]);
    const otherField: PropertyField = {
      kind: "property",
      id: "TestSchema.Primary.Code",
      label: "Code",
      type: { kind: "primitive", type: "String" },
      category: { type: "target" },
      propertyClassName: "TestSchema.Primary",
      propertyName: "Code",
      valueClassNames: ["TestSchema.Primary"],
      primaryClassNames: ["TestSchema.Primary"],
    };

    const items = await collect(
      getRelatedInstances({
        imodelAccess,
        getContentDefinition: async () => createDefinition([]),
        labelsFactory,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: linkPath,
        page: { start: 5, size: 10 },
        includeLabels: true,
      }),
    );

    expect(queries).toHaveLength(1);
    expect(queries[0].ecsql).not.toContain(".$");
    expect(queries[0].ecsql).toContain("LIMIT :pres_limit OFFSET :pres_offset");
    expect(queries[0].bindings).toMatchObject({
      ["pres_primary_id"]: { type: "id", value: "0x1" },
      ["pres_limit"]: { type: "int", value: 10 },
      ["pres_offset"]: { type: "int", value: 5 },
    });
    expect(items).toHaveLength(1);
    expect(items[0].key).toEqual({ className: "TestSchema.Target", id: "0x2" });
    expect(items[0].relationshipKey).toEqual({ className: "TestSchema.LinkRel", id: "0x10" });
    expect(items[0].label).toBe("Target Two");
    expect(items[0].getValue(otherField)).toBeUndefined();
  });

  it("decodes target, relationship, and navigation property fields on deferred paths", async () => {
    const nameField: PropertyField = {
      kind: "property",
      id: "name-field",
      label: "Name",
      type: { kind: "primitive", type: "String" },
      category: { type: "target" },
      propertyClassName: "TestSchema.Target",
      propertyName: "Name",
      valueClassNames: ["TestSchema.Target"],
      primaryClassNames: ["TestSchema.Primary"],
      related: { pathFromTarget: linkPath, pathCardinality: "many", propertyClassKind: "target", deferred: true },
    };
    const navField: PropertyField = {
      kind: "property",
      id: "nav-field",
      label: "Ref",
      type: { kind: "navigation", targetClassName: "TestSchema.NavTarget" },
      category: { type: "target" },
      propertyClassName: "TestSchema.Target",
      propertyName: "Ref",
      valueClassNames: ["TestSchema.Target"],
      primaryClassNames: ["TestSchema.Primary"],
      related: { pathFromTarget: linkPath, pathCardinality: "many", propertyClassKind: "target", deferred: true },
    };
    const weightField: PropertyField = {
      kind: "property",
      id: "weight-field",
      label: "Weight",
      type: { kind: "primitive", type: "Double" },
      category: { type: "target" },
      propertyClassName: "TestSchema.LinkRel",
      propertyName: "Weight",
      valueClassNames: ["TestSchema.LinkRel"],
      primaryClassNames: ["TestSchema.Primary"],
      related: { pathFromTarget: linkPath, pathCardinality: "many", propertyClassKind: "relationship", deferred: true },
    };

    const { imodelAccess } = createTestAccess((query) => {
      if (query.ecsql.includes("pres_nav_target")) {
        return [["0x99", "TestSchema.NavTarget", "Nav Label"]];
      }
      return [
        {
          ["pres_target_cls"]: "TestSchema.Target",
          ["pres_target_blob"]: JSON.stringify({
            ["ECInstanceId"]: "0x2",
            ["Name"]: "Alpha",
            ["Ref"]: { ["Id"]: "0x99" },
          }),
          ["pres_rel_cls"]: "TestSchema.LinkRel",
          ["pres_rel_blob"]: JSON.stringify({ ["ECInstanceId"]: "0x10", ["Weight"]: 4.5 }),
        },
      ];
    });

    const items = await collect(
      getRelatedInstances({
        imodelAccess,
        getContentDefinition: async () => createDefinition([nameField, navField, weightField]),
        labelsFactory,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: linkPath,
      }),
    );

    expect(items).toHaveLength(1);
    expect(items[0].key).toEqual({ className: "TestSchema.Target", id: "0x2" });
    expect(items[0].relationshipKey).toEqual({ className: "TestSchema.LinkRel", id: "0x10" });
    expect(items[0].getValue(nameField)).toBe("Alpha");
    expect(items[0].getValue(weightField)).toBe(4.5);
    expect(items[0].getValue(navField)).toEqual({
      key: { className: "TestSchema.NavTarget", id: "0x99" },
      label: "Nav Label",
    });
  });

  it("handles navigation-property relationships (no relationship table alias) and hidden class filters", async () => {
    const filteredNavPath: NonEmptyRelationshipPath = [
      { ...navPath[0], instanceFilter: { expression: "this.Name <> ''" } },
    ];
    const { imodelAccess, queries } = createTestAccess(
      () => [{ ["pres_target_id"]: "0x5", ["pres_target_cls"]: "TestSchema.Target" }],
      { hiddenTargetSubclasses: [{ fullName: "TestSchema.HiddenTarget" }] },
    );

    const items = await collect(
      getRelatedInstances({
        imodelAccess,
        getContentDefinition: async () => createDefinition([]),
        labelsFactory,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: filteredNavPath,
      }),
    );

    expect(items).toHaveLength(1);
    expect(items[0].key).toEqual({ className: "TestSchema.Target", id: "0x5" });
    expect(items[0].relationshipKey).toBeUndefined();
    expect(queries[0].ecsql).toContain("TestSchema].[HiddenTarget");

    // Multi-step path + hidden class filter without an existing instanceFilter + null label
    const twoStepPath: NonEmptyRelationshipPath = [
      linkPath[0],
      {
        sourceClassName: "TestSchema.Target",
        relationshipName: "TestSchema.LinkRel",
        targetClassName: "TestSchema.Target",
      },
    ];
    const { imodelAccess: twoStepAccess, queries: twoStepQueries } = createTestAccess(
      () => [
        {
          ["pres_target_id"]: "0x6",
          ["pres_target_cls"]: "TestSchema.Target",
          ["pres_rel_id"]: "0x12",
          ["pres_rel_cls"]: "TestSchema.LinkRel",
          ["pres_label"]: null,
        },
      ],
      { hiddenTargetSubclasses: [{ fullName: "TestSchema.HiddenTarget" }] },
    );
    const twoStepItems = await collect(
      getRelatedInstances({
        imodelAccess: twoStepAccess,
        getContentDefinition: async () => createDefinition([]),
        labelsFactory,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: twoStepPath,
        includeLabels: true,
      }),
    );
    expect(twoStepItems).toHaveLength(1);
    expect(twoStepItems[0].label).toBe("");
    expect(twoStepQueries[0].ecsql).toContain("[pres_t0]");
    expect(twoStepQueries[0].ecsql).toContain("[pres_t1]");

    // Also test empty rows returned from query
    const { imodelAccess: emptyRowsAccess } = createTestAccess(() => []);
    const getDef = vi.fn(async () => createDefinition([]));
    const emptyItems = await collect(
      getRelatedInstances({
        imodelAccess: emptyRowsAccess,
        getContentDefinition: getDef,
        labelsFactory,
        primaryKey: { className: "TestSchema.Primary", id: "0x1" },
        pathFromTarget: navPath,
      }),
    );
    expect(emptyItems).toEqual([]);
  });
});
