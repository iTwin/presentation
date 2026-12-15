/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from "vitest";
import { ECSql, trimWhitespace } from "@itwin/presentation-shared";
import { ECSQL_PREFIX, toNonEmptyRelationshipPath } from "../../../content/InternalUtils.js";
import { serializeRelationshipPath } from "../../../content/model/Utils.js";
import { buildBaseQuery, buildTargetScopedQuery } from "../../../content/query/BaseQuery.js";
import { SOURCE_CLASS_ALIAS_PREFIX } from "../../../content/query/CalculatedFieldSources.js";
import { createTargetFromClause } from "../../../content/query/TargetQuery.js";

import type { EC, ECSchemaProvider, RelationshipPath } from "@itwin/presentation-shared";
import type { ContentValueFilter } from "../../../content/Content.js";
import type {
  CardinalityHint,
  ContentSource,
  ContentTarget,
  NonEmptyRelationshipPath,
} from "../../../content/ContentTarget.js";
import type { CalculatedField, PropertyField } from "../../../content/model/Field.js";

// A schema provider whose classes expose no navigation properties (except `NavTarget<N>`, see below), so
// the real `createRelationshipPathJoinClause` renders every relationship step as a link-table join. Classes
// named `Rel*` are relationship classes (used to classify value-filter property fields); a relationship
// whose name contains `Many` traverses to a 1:many constraint, everything else is 1:1. A `NavTarget<N>`
// class holds a backward `Owner` navigation property for `RelNav<N>`, so that step joins only the target.
const schemaProvider = {
  getSchema: async (schemaName: string) => ({
    getClass: (className: string) => ({
      fullName: `${schemaName}.${className}`,
      getProperties: () =>
        className.startsWith("NavTarget")
          ? [
              {
                isNavigation: () => true,
                direction: "Backward",
                name: "Owner",
                relationshipClass: { fullName: `${schemaName}.RelNav${className.slice("NavTarget".length)}` },
              },
            ]
          : [],
      isRelationshipClass: () => className.startsWith("Rel"),
      source: { multiplicity: { lowerLimit: 0, upperLimit: 1 } },
      target: { multiplicity: { lowerLimit: 0, upperLimit: className.includes("Many") ? 2 : 1 } },
    }),
  }),
  // Costs every test class like an aspect (3 tables); the join-budget arithmetic in the tests below assumes it.
  classDerivesFrom: (derived: string, base: string) => derived === base || base === "BisCore.ElementAspect",
  getHiddenClassesTree: async () => [],
} as unknown as ECSchemaProvider;
const primaryClass: EC.FullClassNameDotNotation = "TestSchema.Primary";

function makeStep(
  sourceClassName: EC.FullClassNameDotNotation,
  relationshipName: EC.FullClassNameDotNotation,
  targetClassName: EC.FullClassNameDotNotation,
  extra?: Partial<RelationshipPath[number]>,
): RelationshipPath[number] {
  return { sourceClassName, relationshipName, targetClassName, ...extra };
}

function makeSource(paths: NonEmptyRelationshipPath[], target: ContentTarget = { primaryClass }): ContentSource {
  return {
    target,
    resolvedPrimaryClasses: [primaryClass],
    resolvedExternalInputs: [],
    resolvedDeclarations:
      paths.length > 0
        ? [
            {
              providerId: "provider_v1",
              declarationIndex: 0,
              paths: paths.map((path) => ({
                path,
                targetClassNames: [path.length > 0 ? path[path.length - 1].targetClassName : primaryClass],
              })),
            },
          ]
        : [],
  };
}

function makePropertyField(props: Partial<PropertyField> & Pick<PropertyField, "propertyName">): PropertyField {
  return {
    category: { type: "target" },
    kind: "property",
    id: props.id ?? `field-${props.propertyName}`,
    label: props.propertyName,
    type: props.type ?? { kind: "primitive", type: "String" },
    propertyClassName: props.propertyClassName ?? primaryClass,
    propertyName: props.propertyName,
    ...(props.related ? { related: props.related } : {}),
    valueClassNames: props.valueClassNames ?? [primaryClass],
    primaryClassNames: props.primaryClassNames ?? [primaryClass],
  };
}

// Shared 1:1 and 1:many related paths + a `Name` field on each, reused by the value-filter tests below
// (which only vary the filter operator/expected clause) to avoid repeating the same path/field setup.
function makeOneToOnePath(): NonEmptyRelationshipPath {
  return [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
}
function makeOneToOneNameField(path: NonEmptyRelationshipPath = makeOneToOnePath()): PropertyField {
  return makePropertyField({
    propertyName: "Name",
    propertyClassName: "TestSchema.Target",
    related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
    valueClassNames: ["TestSchema.Target"],
    primaryClassNames: [primaryClass],
  });
}
function makeOneToManyPath(): NonEmptyRelationshipPath {
  return [makeStep(primaryClass, "TestSchema.RelMany", "TestSchema.Many")];
}
function makeOneToManyNameField(path: NonEmptyRelationshipPath = makeOneToManyPath()): PropertyField {
  return makePropertyField({
    propertyName: "Name",
    propertyClassName: "TestSchema.Many",
    related: { pathFromTarget: path, pathCardinality: "many", propertyClassKind: "target" },
    valueClassNames: ["TestSchema.Many"],
    primaryClassNames: [primaryClass],
  });
}

function makeMultiStepPath(length: number, relationshipPrefix: string): NonEmptyRelationshipPath {
  let sourceClassName = primaryClass;
  return toNonEmptyRelationshipPath(
    Array.from({ length }, (_, index) => {
      const targetClassName = `TestSchema.Target${index}` as EC.FullClassNameDotNotation;
      const step = makeStep(sourceClassName, `TestSchema.${relationshipPrefix}${index}`, targetClassName);
      sourceClassName = targetClassName;
      return step;
    }),
  );
}

describe("buildBaseQuery", () => {
  describe("FROM + related JOINs", () => {
    it("builds a direct-only query with no related joins", async () => {
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
      });

      expect(result.additional).toBeUndefined();
      expect(result.anchor.paths).to.deep.equal([]);
      expect(createTargetFromClause(result.anchor.parts)).to.equal(`FROM [TestSchema].[Primary] [this]`);
      expect(result.anchor.parts.joins).to.equal("");
      expect(result.anchor.parts.where).toBeUndefined();
      expect(result.anchor.parts.bindings).toBeUndefined();
      expect(result.anchor.parts.primaryClassAlias).to.equal("this");
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(0);
    });

    it("builds a single related-path join with prefixed outer-join aliases", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path, path],
      });

      const key = "TestSchema.Primary-[TestSchema.Rel]->TestSchema.Target";
      expect(result.anchor.parts.relatedClassAliases.get(key)).to.deep.equal({
        target: `${ECSQL_PREFIX}t0`,
        relationship: `${ECSQL_PREFIX}r0`,
      });
      expect(trimWhitespace(result.anchor.parts.joins)).to.equal(
        trimWhitespace(`
          LEFT OUTER JOIN (
            SELECT [${ECSQL_PREFIX}r0].*
            FROM [TestSchema].[Rel] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
          ) [${ECSQL_PREFIX}r0] ON [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId]
          LEFT OUTER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
        `),
      );
      // Duplicate selectors for the same path still produce one query group and one join.
      expect(result.anchor.paths).to.have.length(1);
    });

    it("chains joins for a multi-step path with intermediate prefixes", async () => {
      const path: NonEmptyRelationshipPath = [
        makeStep(primaryClass, "TestSchema.Rel1", "TestSchema.Mid"),
        makeStep("TestSchema.Mid", "TestSchema.Rel2", "TestSchema.Target"),
      ];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      const midKey = "TestSchema.Primary-[TestSchema.Rel1]->TestSchema.Mid";
      const fullKey = `${midKey}-[TestSchema.Rel2]->TestSchema.Target`;
      // Aliases are assigned in sorted-key order: the shorter (prefix) key sorts first → index 0.
      expect(result.anchor.parts.relatedClassAliases.get(midKey)).to.deep.equal({
        target: `${ECSQL_PREFIX}t0`,
        relationship: `${ECSQL_PREFIX}r0`,
      });
      expect(result.anchor.parts.relatedClassAliases.get(fullKey)).to.deep.equal({
        target: `${ECSQL_PREFIX}t1`,
        relationship: `${ECSQL_PREFIX}r1`,
      });
      // Emitted parents-before-children; the second join sources from the first prefix's target alias.
      expect(trimWhitespace(result.anchor.parts.joins)).to.equal(
        trimWhitespace(`
          LEFT OUTER JOIN (
            SELECT [${ECSQL_PREFIX}r0].*
            FROM [TestSchema].[Rel1] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Mid] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
          ) [${ECSQL_PREFIX}r0] ON [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId]
          LEFT OUTER JOIN [TestSchema].[Mid] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
          LEFT OUTER JOIN (
            SELECT [${ECSQL_PREFIX}r1].*
            FROM [TestSchema].[Rel2] [${ECSQL_PREFIX}r1]
            INNER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t1] ON [${ECSQL_PREFIX}t1].[ECInstanceId] = [${ECSQL_PREFIX}r1].[TargetECInstanceId]
          ) [${ECSQL_PREFIX}r1] ON [${ECSQL_PREFIX}r1].[SourceECInstanceId] = [${ECSQL_PREFIX}t0].[ECInstanceId]
          LEFT OUTER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t1] ON [${ECSQL_PREFIX}t1].[ECInstanceId] = [${ECSQL_PREFIX}r1].[TargetECInstanceId]
        `),
      );
    });

    it("emits a shared prefix step only once across paths", async () => {
      const shared = makeStep(primaryClass, "TestSchema.Rel1", "TestSchema.Mid");
      const pathB: NonEmptyRelationshipPath = [
        shared,
        makeStep("TestSchema.Mid", "TestSchema.Rel2", "TestSchema.TargetB"),
      ];
      const pathC: NonEmptyRelationshipPath = [
        shared,
        makeStep("TestSchema.Mid", "TestSchema.Rel3", "TestSchema.TargetC"),
      ];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([pathB, pathC]),
        includeRelatedJoins: true,
        propertySelectorPaths: [pathB, pathC],
      });

      // The shared prefix step (joining to `Mid`) is emitted exactly once, even though two paths use it.
      const sharedJoinCount =
        trimWhitespace(result.anchor.parts.joins).split(
          `LEFT OUTER JOIN ${ECSql.createClassSelector("TestSchema.Mid")}`,
        ).length - 1;
      expect(sharedJoinCount).to.equal(1);
    });

    it("keeps paths that differ only by a step instance filter as distinct joins", async () => {
      const base = makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target");
      const pathA: NonEmptyRelationshipPath = [
        { ...base, instanceFilter: { expression: "this.A > 0", bindings: { fa: { type: "int" as const, value: 1 } } } },
      ];
      const pathB: NonEmptyRelationshipPath = [
        { ...base, instanceFilter: { expression: "this.B > 0", bindings: { fb: { type: "int" as const, value: 2 } } } },
      ];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([pathA, pathB]),
        includeRelatedJoins: true,
        propertySelectorPaths: [pathA, pathB],
      });

      // Same classes but different filters => two distinct paths, aliases, and joins (not merged).
      expect(result.anchor.paths).to.have.length(2);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(2);
      expect(result.anchor.parts.bindings).to.deep.equal({
        fa: { type: "int", value: 1 },
        fb: { type: "int", value: 2 },
      });
    });

    it("de-duplicates identical paths across declaration groups", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          { providerId: "a_v1", declarationIndex: 0, paths: [{ path, targetClassNames: ["TestSchema.Target"] }] },
          { providerId: "b_v1", declarationIndex: 0, paths: [{ path, targetClassNames: ["TestSchema.Target"] }] },
        ],
      };
      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      expect(result.anchor.paths).to.have.length(1);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
    });

    it("throws when identical paths across declaration groups uses same bindings with different values", async () => {
      const step = makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target");
      const pathA: NonEmptyRelationshipPath = [
        { ...step, instanceFilter: { expression: "this.X > :p", bindings: { p: { type: "int", value: 1 } } } },
      ];
      const pathB: NonEmptyRelationshipPath = [
        { ...step, instanceFilter: { expression: "this.X > :p", bindings: { p: { type: "int", value: 2 } } } },
      ];
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          {
            providerId: "a_v1",
            declarationIndex: 0,
            paths: [{ path: pathA, targetClassNames: ["TestSchema.Target"] }],
          },
          {
            providerId: "b_v1",
            declarationIndex: 0,
            paths: [{ path: pathB, targetClassNames: ["TestSchema.Target"] }],
          },
        ],
      };
      // A differing binding *value* still serializes to a distinct join-path key (so both are joined,
      // each under its own alias) — the conflict is the reused literal SQL parameter name "p", surfaced
      // only once both variants are actually selected and joined.
      await expect(
        buildBaseQuery({ schemaProvider, source, includeRelatedJoins: true, propertySelectorPaths: [pathA, pathB] }),
      ).rejects.toThrow(`Duplicate ECSQL binding name "p" with different values.`);
    });

    it("collects instance-filter bindings from joined steps", async () => {
      const path: NonEmptyRelationshipPath = [
        makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target", {
          instanceFilter: { expression: "this.Prop > 0", bindings: { stepBinding: { type: "int", value: 1 } } },
        }),
      ];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      expect(result.anchor.parts.bindings).to.deep.equal({ stepBinding: { type: "int", value: 1 } });
    });

    it("excludes hidden subclasses of every step's target class from its join", async () => {
      const path: NonEmptyRelationshipPath = [
        makeStep(primaryClass, "TestSchema.Rel1", "TestSchema.Mid"),
        makeStep("TestSchema.Mid", "TestSchema.Rel2", "TestSchema.Target"),
      ];
      const hiddenProvider = {
        ...schemaProvider,
        getHiddenClassesTree: async (className: string) => [
          { fullName: `${className}Hidden`, state: "hide" as const, children: [] },
        ],
      } as ECSchemaProvider;

      const result = await buildBaseQuery({
        schemaProvider: hiddenProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      const joins = result.anchor.parts.joins.replace(/\s+/g, " ");
      expect(joins).toContain("[ECClassId] IS NOT ([TestSchema].[MidHidden])");
      expect(joins).toContain("[ECClassId] IS NOT ([TestSchema].[TargetHidden])");
    });

    it("combines the exclusion of hidden subclasses with the step's own instance filter", async () => {
      const path: NonEmptyRelationshipPath = [
        makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target", {
          instanceFilter: { expression: "x.Prop = 1 OR x.Prop = 2", targetAlias: "x" },
        }),
      ];
      const hiddenProvider = {
        ...schemaProvider,
        getHiddenClassesTree: async () => [{ fullName: "TestSchema.Hidden", state: "hide" as const, children: [] }],
      } as ECSchemaProvider;

      const result = await buildBaseQuery({
        schemaProvider: hiddenProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      const target = result.anchor.parts.relatedClassAliases.values().next().value!.target;
      expect(result.anchor.parts.joins.replace(/\s+/g, " ")).toContain(
        `AND (([${target}].Prop = 1 OR [${target}].Prop = 2) AND ([${target}].[ECClassId] IS NOT ([TestSchema].[Hidden])))`,
      );
    });

    it("collects a shared-prefix instance-filter binding only once", async () => {
      const shared = makeStep(primaryClass, "TestSchema.Rel1", "TestSchema.Mid", {
        instanceFilter: { expression: "this.X > 0", bindings: { sharedBinding: { type: "int", value: 1 } } },
      });
      const pathB: NonEmptyRelationshipPath = [
        shared,
        makeStep("TestSchema.Mid", "TestSchema.Rel2", "TestSchema.TargetB"),
      ];
      const pathC: NonEmptyRelationshipPath = [
        shared,
        makeStep("TestSchema.Mid", "TestSchema.Rel3", "TestSchema.TargetC"),
      ];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([pathB, pathC]),
        includeRelatedJoins: true,
        propertySelectorPaths: [pathB, pathC],
      });

      // Both paths carry the same shared step (and its binding); the merged joins keep it once.
      expect(result.anchor.parts.bindings).to.deep.equal({ sharedBinding: { type: "int", value: 1 } });
      // The shared step is joined exactly once — both paths reference it under the same alias, so it is
      // not duplicated (two aliases would produce two `Mid` joins).
      expect(
        trimWhitespace(result.anchor.parts.joins).split(
          `LEFT OUTER JOIN ${ECSql.createClassSelector("TestSchema.Mid")}`,
        ).length - 1,
      ).to.equal(1);
    });
  });

  describe("target filter", () => {
    it("puts the IdSet before the primary class and binds instanceIds with related columns", async () => {
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([], { primaryClass, instanceIds: ["0x1", "0x2"] }),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
      });

      expect(createTargetFromClause(result.anchor.parts)).to.equal(
        `FROM IdSet(:${ECSQL_PREFIX}TargetInstanceIds) [${ECSQL_PREFIX}TargetInstanceIds] CROSS JOIN ${ECSql.createClassSelector(primaryClass)} [this] ON [this].[ECInstanceId] = [${ECSQL_PREFIX}TargetInstanceIds].[id]`,
      );
      expect(result.anchor.parts.joins).to.equal("");
      expect(result.anchor.parts.bindings).to.deep.equal({
        [`${ECSQL_PREFIX}TargetInstanceIds`]: { type: "idset", value: ["0x1", "0x2"] },
      });
      expect(result.anchor.parts.instanceIds).to.deep.equal({
        binding: `${ECSQL_PREFIX}TargetInstanceIds`,
        ids: new Set(["0x1", "0x2"]),
      });
      expect(result.anchor.parts.where).toBeUndefined();
    });

    it("adds a substituted WHERE for instanceFilter", async () => {
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([], {
          primaryClass,
          instanceFilter: {
            expression: "alias.Area > :minArea",
            primaryClassAlias: "alias",
            bindings: { minArea: { type: "double", value: 5 } },
          },
        }),
      });

      expect(result.anchor.parts.where).to.equal("WHERE [this].Area > :minArea");
      expect(result.anchor.parts.bindings).to.deep.equal({ minArea: { type: "double", value: 5 } });
    });

    it("combines instanceIds and instanceFilter", async () => {
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([], { primaryClass, instanceIds: ["0x1"], instanceFilter: { expression: "this.Area > 5" } }),
      });

      expect(createTargetFromClause(result.anchor.parts)).to.equal(
        `FROM IdSet(:${ECSQL_PREFIX}TargetInstanceIds) [${ECSQL_PREFIX}TargetInstanceIds] CROSS JOIN ${ECSql.createClassSelector(primaryClass)} [this] ON [this].[ECInstanceId] = [${ECSQL_PREFIX}TargetInstanceIds].[id]`,
      );
      expect(result.anchor.parts.joins).to.equal("");
      expect(result.anchor.parts.where).to.equal("WHERE [this].Area > 5");
    });
  });

  describe("sorting", () => {
    it("ignores direct and duplicate sort fields when collecting anchor paths", async () => {
      const path = makeOneToOnePath();
      const relatedField = makeOneToOneNameField(path);
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        sortFields: [makePropertyField({ propertyName: "Code" }), relatedField, relatedField],
      });

      expect(result.anchor.parts.relatedClassAliases).to.have.length(1);
    });

    it("rejects sort paths that exceed the SQLite JOIN-table limit", async () => {
      // The anchor reserves 4 tables (3 for the primary class + 1 paging IdSet join), leaving 60. Each
      // single-step outer link-table path costs 8 (2 for the relationship + 2 target classes × 3), so 7
      // fit (56) and the 8th (64) exceeds the limit. Sort paths can't spill, so that throws.
      const paths = Array.from({ length: 8 }, (_, index): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.Rel${index}`, `TestSchema.Target${index}`),
      ]);
      await expect(
        buildBaseQuery({
          schemaProvider,
          source: makeSource(paths),
          includeRelatedJoins: true,
          propertySelectorPaths: [],
          sortFields: paths.map((path) =>
            makePropertyField({
              propertyName: "Name",
              propertyClassName: path[0].targetClassName,
              related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
              valueClassNames: [path[0].targetClassName],
            }),
          ),
        }),
      ).rejects.toThrow("Related sort paths exceed the SQLite JOIN-table limit.");
    });

    it("counts shared sort-path prefixes once against the JOIN-table limit", async () => {
      // 4 two-step sort paths share their first step. Each outer link-table hop costs 8 tables (2 for the
      // relationship + 2 target classes × 3). Summed per path, that is 4 × 16 = 64 plus 4 reserved, over
      // the limit; merged, the shared hop is joined once: 4 reserved + 8 shared + 4 × 8 leaves = 44.
      const sharedStep = makeStep(primaryClass, "TestSchema.RelShared", "TestSchema.Shared");
      const paths = Array.from({ length: 4 }, (_, index): NonEmptyRelationshipPath => [
        sharedStep,
        makeStep("TestSchema.Shared", `TestSchema.RelLeaf${index}`, `TestSchema.Leaf${index}`),
      ]);
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        sortFields: paths.map((path) =>
          makePropertyField({
            propertyName: "Name",
            propertyClassName: path[path.length - 1].targetClassName,
            related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
            valueClassNames: [path[path.length - 1].targetClassName],
          }),
        ),
      });

      // One shared prefix + 4 distinct leaf prefixes are all joined by the anchor.
      expect(result.anchor.parts.relatedClassAliases).to.have.length(5);
    });

    it("keeps an otherwise-overflowed 1:1 sort path on the anchor", async () => {
      // 60 tables remain after reserves. Seven paths cost 56, but all 8 cost 64; the last path is sorted,
      // so it stays on the anchor only because sort joins are reserved before packing selected paths.
      const paths = Array.from({ length: 8 }, (_, index): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.Rel${index}`, `TestSchema.Target${index}`),
      ]);
      const sortPath = paths[paths.length - 1];
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource(paths),
        includeRelatedJoins: true,
        propertySelectorPaths: paths,
        sortFields: [
          makePropertyField({
            propertyName: "Name",
            propertyClassName: sortPath[0].targetClassName,
            related: { pathFromTarget: sortPath, pathCardinality: "one", propertyClassKind: "target" },
            valueClassNames: [sortPath[0].targetClassName],
          }),
        ],
      });

      expect(result.additional).not.toBeUndefined();
      expect(result.anchor.parts.relatedClassAliases.has(serializeRelationshipPath({ path: sortPath }))).toBe(true);
    });

    it("rejects a sort field on a 1:many related path", async () => {
      await expect(
        buildBaseQuery({
          schemaProvider,
          source: makeSource([makeOneToManyPath()]),
          includeRelatedJoins: true,
          propertySelectorPaths: [],
          sortFields: [makeOneToManyNameField()],
        }),
      ).rejects.toThrow("Cannot sort by a 1:many related path");
    });

    it("sorts a one-valued field while loading its shared path in a many-valued group", async () => {
      const path = makeOneToOnePath();
      const pathKey = serializeRelationshipPath({ path });
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        cardinalityHints: new Map([[pathKey, "many"]]),
        sortFields: [makeOneToOneNameField(path)],
      });
      expect(result.anchor.paths).to.deep.equal([]);
      expect(result.anchor.parts.relatedClassAliases.has(pathKey)).toBe(true);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].cardinality).to.equal("many");
      expect(result.additional![0].paths.map((resolved) => resolved.path)).to.deep.equal([path]);
    });

    it("counts a selected path's prefix shared with a sort path only once against the budget", async () => {
      const prefix: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelShared", "TestSchema.Shared")];
      const extension: NonEmptyRelationshipPath = [
        ...prefix,
        makeStep("TestSchema.Shared", "TestSchema.RelLeaf", "TestSchema.Leaf"),
      ];
      const sortField = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.Shared",
        related: { pathFromTarget: prefix, pathCardinality: "one", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.Shared"],
      });
      // 5 unrelated single-step paths fill most of the rest of the budget so that only *incremental*
      // (not independent, per-path) accounting of `extension`'s prefix — already reserved by the sort
      // field above — lets everything still fit the anchor. Every outer link-table hop costs 8 tables:
      // 3 (FROM) + 1 (`PAGE_ID_SET_JOIN_TABLES`) + 8 (sort's `prefix` hop) + 5*8 (unrelated) + 8
      // (`extension`'s own unshared suffix hop) = 60 tables, fitting the 64-table budget. Counted
      // independently, `extension` would cost 16 instead of 8, totalling 68 — over budget — and would
      // force an overflow group instead.
      const otherPaths = Array.from({ length: 5 }, (_, index): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.Rel${index}`, `TestSchema.Target${index}`),
      ]);
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          {
            providerId: "provider_v1",
            declarationIndex: 0,
            paths: [extension, ...otherPaths].map((path) => ({ path, targetClassNames: [primaryClass] })),
          },
        ],
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [extension, ...otherPaths],
        sortFields: [sortField],
      });

      expect(result.anchor.paths.map((p) => p.path)).to.deep.equal([extension, ...otherPaths]);
      expect(result.additional).toBeUndefined();
    });
  });

  describe("value filters", () => {
    it("resolves a direct property column against the primary alias", async () => {
      const field = makePropertyField({ propertyName: "Length", type: { kind: "primitive", type: "Double" } });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: 1 }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [this].[Length] = :${ECSQL_PREFIX}vf0`);
      expect(result.anchor.parts.bindings).to.deep.equal({ [`${ECSQL_PREFIX}vf0`]: { type: "double", value: 1 } });
    });

    it("resolves a related property column against the target alias", async () => {
      const path = makeOneToOnePath();
      const field = makeOneToOneNameField(path);
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "abc" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([path]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0`);
    });

    it("resolves a relationship-class property against the relationship alias", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const field = makePropertyField({
        propertyName: "RelProp",
        propertyClassName: "TestSchema.Rel",
        related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "relationship" },
        valueClassNames: ["TestSchema.Rel"],
        primaryClassNames: [primaryClass],
      });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "abc" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([path]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}r0].[RelProp] = :${ECSQL_PREFIX}vf0`);
    });

    it("resolves an `is-null` filter on a 1:1 related property as a plain join", async () => {
      const path = makeOneToOnePath();
      const field = makeOneToOneNameField(path);
      const filters: ContentValueFilter[] = [{ field, operator: "is-null" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([path]), filters });

      // A 1:1 path has at most one related row, so the outer join alone (no EXISTS) is enough.
      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Name] IS NULL`);
    });

    it("resolves an `is-not-null` filter on a 1:1 related property as a plain join", async () => {
      const path = makeOneToOnePath();
      const field = makeOneToOneNameField(path);
      const filters: ContentValueFilter[] = [{ field, operator: "is-not-null" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([path]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Name] IS NOT NULL`);
    });

    it("binds a struct member using the member's declared type", async () => {
      const field = makePropertyField({
        propertyName: "Address",
        type: {
          kind: "struct",
          className: "TestSchema.TestStruct",
          members: [{ name: "Street", label: "Street", type: { kind: "primitive", type: "String" } }],
        },
      });
      const filters: ContentValueFilter[] = [{ field, member: "Street", operator: "is-equal", value: "Main" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [this].[Address].[Street] = :${ECSQL_PREFIX}vf0`);
      expect(result.anchor.parts.bindings).to.deep.equal({ [`${ECSQL_PREFIX}vf0`]: { type: "string", value: "Main" } });
    });

    it("throws for an unknown struct member", async () => {
      const field = makePropertyField({
        propertyName: "Address",
        type: { kind: "struct", className: "TestSchema.TestStruct", members: [] },
      });
      const filters: ContentValueFilter[] = [{ field, member: "Nope", operator: "is-equal", value: "x" }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        'member "Nope" that is not a member of the struct field',
      );
    });

    it("throws for a struct member with different casing", async () => {
      const field = makePropertyField({
        propertyName: "Address",
        type: {
          kind: "struct",
          className: "TestSchema.TestStruct",
          members: [{ name: "Street", label: "Street", type: { kind: "primitive", type: "String" } }],
        },
      });
      const filters: ContentValueFilter[] = [{ field, member: "street", operator: "is-equal", value: "Main" }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        'member "street" that is not a member of the struct field',
      );
    });

    it("throws for a struct field filtered without a member", async () => {
      const field = makePropertyField({
        propertyName: "Address",
        type: { kind: "struct", className: "TestSchema.TestStruct", members: [] },
      });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "x" }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        "Value filters directly on struct fields are not supported",
      );
    });

    it("throws for a value filter on an array field", async () => {
      const field = makePropertyField({
        propertyName: "Tags",
        type: { kind: "array", elementType: { kind: "primitive", type: "String" } },
      });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "x" }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        "Value filters on array fields are not supported",
      );
    });

    it("binds point coordinate members as doubles", async () => {
      const point2dField = makePropertyField({ propertyName: "Origin", type: { kind: "primitive", type: "Point2d" } });
      const point3dField = makePropertyField({
        propertyName: "Location",
        type: { kind: "primitive", type: "Point3d" },
      });
      const filters: ContentValueFilter[] = [
        { field: point2dField, member: "x", operator: "is-equal", value: 1 },
        { field: point2dField, member: "y", operator: "is-equal", value: 2 },
        { field: point3dField, member: "x", operator: "is-equal", value: 3 },
        { field: point3dField, member: "y", operator: "is-equal", value: 4 },
        { field: point3dField, member: "z", operator: "is-equal", value: 5 },
      ];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(
        `WHERE ${[
          `([this].[Origin].[x] = :${ECSQL_PREFIX}vf0)`,
          `([this].[Origin].[y] = :${ECSQL_PREFIX}vf1)`,
          `([this].[Location].[x] = :${ECSQL_PREFIX}vf2)`,
          `([this].[Location].[y] = :${ECSQL_PREFIX}vf3)`,
          `([this].[Location].[z] = :${ECSQL_PREFIX}vf4)`,
        ].join(" AND ")}`,
      );
      expect(result.anchor.parts.bindings).to.deep.equal({
        [`${ECSQL_PREFIX}vf0`]: { type: "double", value: 1 },
        [`${ECSQL_PREFIX}vf1`]: { type: "double", value: 2 },
        [`${ECSQL_PREFIX}vf2`]: { type: "double", value: 3 },
        [`${ECSQL_PREFIX}vf3`]: { type: "double", value: 4 },
        [`${ECSQL_PREFIX}vf4`]: { type: "double", value: 5 },
      });
    });

    it("emits the canonical coordinate spelling for a case-insensitive point member", async () => {
      const point3dField = makePropertyField({
        propertyName: "Location",
        type: { kind: "primitive", type: "Point3d" },
      });
      const filters: ContentValueFilter[] = [{ field: point3dField, member: "Z", operator: "is-equal", value: 1 }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [this].[Location].[z] = :${ECSQL_PREFIX}vf0`);
    });

    it("validates the coordinate member of a related point property", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const field = makePropertyField({
        propertyName: "Location",
        propertyClassName: "TestSchema.Target",
        related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.Target"],
        primaryClassNames: [primaryClass],
        type: { kind: "primitive", type: "Point3d" },
      });

      const validFilters: ContentValueFilter[] = [{ field, member: "y", operator: "is-equal", value: 1 }];
      const validResult = await buildBaseQuery({ schemaProvider, source: makeSource([path]), filters: validFilters });
      expect(validResult.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Location].[y] = :${ECSQL_PREFIX}vf0`);

      const invalidFilters: ContentValueFilter[] = [{ field, member: "w", operator: "is-equal", value: 1 }];
      await expect(
        buildBaseQuery({ schemaProvider, source: makeSource([path]), filters: invalidFilters }),
      ).rejects.toThrow(`Value filters on Point3d fields require member "x", "y", or "z", but got "w".`);
    });

    it("throws for a value filter on a Point2d field without a member", async () => {
      const field = makePropertyField({ propertyName: "Origin", type: { kind: "primitive", type: "Point2d" } });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: 1 }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        `Value filters directly on Point2d fields are not supported. Provide coordinate member "x" or "y".`,
      );
    });

    it("throws for a value filter on a Point3d field without a member", async () => {
      const field = makePropertyField({ propertyName: "Location", type: { kind: "primitive", type: "Point3d" } });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: 1 }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        `Value filters directly on Point3d fields are not supported. Provide coordinate member "x", "y", or "z".`,
      );
    });

    it("throws for a Point2d value filter that references the z coordinate", async () => {
      const field = makePropertyField({ propertyName: "Origin", type: { kind: "primitive", type: "Point2d" } });
      const filters: ContentValueFilter[] = [{ field, member: "z", operator: "is-equal", value: 1 }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        `Value filters on Point2d fields require member "x" or "y", but got "z".`,
      );
    });

    it("throws for a point value filter that references an unknown member", async () => {
      const field = makePropertyField({ propertyName: "Location", type: { kind: "primitive", type: "Point3d" } });
      const filters: ContentValueFilter[] = [{ field, member: "foo", operator: "is-equal", value: 1 }];

      await expect(buildBaseQuery({ schemaProvider, source: makeSource([]), filters })).rejects.toThrow(
        `Value filters on Point3d fields require member "x", "y", or "z", but got "foo".`,
      );
    });

    it("appends the navigation Id member and binds as an id", async () => {
      const field = makePropertyField({
        propertyName: "Parent",
        type: { kind: "navigation", targetClassName: "TestSchema.Other" },
      });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "0x1" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE [this].[Parent].[Id] = :${ECSQL_PREFIX}vf0`);
      expect(result.anchor.parts.bindings).to.deep.equal({ [`${ECSQL_PREFIX}vf0`]: { type: "id", value: "0x1" } });
    });

    it("substitutes a calculated field's default target alias", async () => {
      const field: CalculatedField = {
        category: { type: "target" },
        kind: "calculated",
        id: "calc",
        label: "Calc",
        type: { kind: "primitive", type: "String" },
        expression: "this.CodeValue || this.UserLabel",
        sourceClassName: primaryClass,
        primaryClassNames: [primaryClass],
      };
      const filters: ContentValueFilter[] = [{ field, operator: "like", value: "A%" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(
        `WHERE ([this].CodeValue || [this].UserLabel) LIKE :${ECSQL_PREFIX}vf0`,
      );
    });

    it("substitutes a calculated field's custom target alias", async () => {
      const field: CalculatedField = {
        category: { type: "target" },
        kind: "calculated",
        id: "calc",
        label: "Calc",
        type: { kind: "primitive", type: "String" },
        expression: "e.CodeValue",
        targetAlias: "e",
        sourceClassName: primaryClass,
        primaryClassNames: [primaryClass],
      };
      const filters: ContentValueFilter[] = [{ field, operator: "like", value: "A%" }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE ([this].CodeValue) LIKE :${ECSQL_PREFIX}vf0`);
    });

    it("parenthesizes a compound calculated expression before applying the operator", async () => {
      const field: CalculatedField = {
        category: { type: "target" },
        kind: "calculated",
        id: "calc",
        label: "Calc",
        type: { kind: "primitive", type: "Boolean" },
        expression: "this.FlagA OR this.FlagB",
        sourceClassName: primaryClass,
        primaryClassNames: [primaryClass],
      };
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: true }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE ([this].FlagA OR [this].FlagB) = :${ECSQL_PREFIX}vf0`);
    });

    it("carries a calculated field's own bindings into the base query", async () => {
      const field: CalculatedField = {
        category: { type: "target" },
        kind: "calculated",
        id: "calc",
        label: "Calc",
        type: { kind: "primitive", type: "Double" },
        expression: "this.Length * :scale",
        bindings: { scale: { type: "double", value: 2 } },
        sourceClassName: primaryClass,
        primaryClassNames: [primaryClass],
      };
      const filters: ContentValueFilter[] = [{ field, operator: "greater-than", value: 10 }];

      const result = await buildBaseQuery({ schemaProvider, source: makeSource([]), filters });

      expect(result.anchor.parts.where).to.equal(`WHERE ([this].Length * :scale) > :${ECSQL_PREFIX}vf0`);
      expect(result.anchor.parts.bindings).to.deep.equal({
        scale: { type: "double", value: 2 },
        [`${ECSQL_PREFIX}vf0`]: { type: "double", value: 10 },
      });
    });

    describe("class-scoped calculated fields", () => {
      const pump: EC.FullClassNameDotNotation = "TestSchema.Pump";
      const pumpField: CalculatedField = {
        category: { type: "target" },
        kind: "calculated",
        id: "calc",
        label: "Calc",
        type: { kind: "primitive", type: "Double" },
        expression: "this.FlowRate * :scale",
        bindings: { scale: { type: "double", value: 60 } },
        sourceClassName: pump,
        primaryClassNames: [pump],
      };
      const filters: ContentValueFilter[] = [{ field: pumpField, operator: "greater-than", value: 10 }];
      const scopedSchemaProvider = {
        ...schemaProvider,
        classDerivesFrom: async (derived: string, base: string) => derived === pump && base === primaryClass,
      } as ECSchemaProvider;

      const pumpSource = { ...makeSource([]), resolvedPrimaryClasses: [pump] };
      const sourceAlias = `${SOURCE_CLASS_ALIAS_PREFIX}0`;
      const pumpJoin = `LEFT OUTER JOIN [TestSchema].[Pump] [${sourceAlias}] ON [${sourceAlias}].[ECInstanceId] = [this].[ECInstanceId]`;
      const guardedExpression = `IIF([${sourceAlias}].[ECInstanceId] IS NOT NULL, ([${sourceAlias}].FlowRate * :scale), NULL)`;

      it("filters a narrower-class field against a joined, typed alias of its source class", async () => {
        const result = await buildBaseQuery({ schemaProvider: scopedSchemaProvider, source: pumpSource, filters });

        expect(result.anchor.parts.joins).to.equal(pumpJoin);
        expect(result.anchor.parts.where).to.equal(`WHERE ${guardedExpression} > :${ECSQL_PREFIX}vf0`);
        expect(result.anchor.parts.calculatedFieldAliases).to.deep.equal(new Map([[pumpField.id, sourceAlias]]));
      });

      it("joins the source class once for filtered, sorted and projected fields, and only on the anchor", async () => {
        const otherField: CalculatedField = { ...pumpField, id: "other", expression: "this.Head" };
        const manyPath = makeOneToManyPath();

        const result = await buildBaseQuery({
          schemaProvider: scopedSchemaProvider,
          source: { ...makeSource([manyPath]), resolvedPrimaryClasses: [pump] },
          filters,
          sortFields: [otherField],
          calculatedFields: [pumpField, otherField],
          includeRelatedJoins: true,
          propertySelectorPaths: [manyPath],
        });

        expect(result.anchor.parts.joins).to.equal(pumpJoin);
        expect(result.anchor.parts.calculatedFieldAliases).to.deep.equal(
          new Map([
            [pumpField.id, sourceAlias],
            [otherField.id, sourceAlias],
          ]),
        );
        // The 1:many path is loaded by an additional group, which carries neither the join nor the aliases.
        expect(result.additional).to.have.length(1);
        expect(result.additional![0].parts.joins).not.to.contain(pumpJoin);
        expect(result.additional![0].parts.calculatedFieldAliases.size).to.equal(0);
      });

      it("joins nothing for a field evaluated against the primary alias", async () => {
        const result = await buildBaseQuery({
          schemaProvider,
          source: makeSource([]),
          calculatedFields: [{ ...pumpField, sourceClassName: primaryClass, primaryClassNames: [primaryClass] }],
        });

        expect(result.anchor.parts.joins).to.equal("");
        expect(result.anchor.parts.calculatedFieldAliases).to.deep.equal(new Map([[pumpField.id, "this"]]));
      });

      it("filters on NULL when the field applies to none of the source's classes", async () => {
        const result = await buildBaseQuery({ schemaProvider: scopedSchemaProvider, source: makeSource([]), filters });

        expect(result.anchor.parts.where).to.equal(`WHERE NULL > :${ECSQL_PREFIX}vf0`);
        expect(result.anchor.parts.bindings).to.deep.equal({ [`${ECSQL_PREFIX}vf0`]: { type: "double", value: 10 } });
      });

      it("evaluates the field directly when the source's class derives from its source class", async () => {
        const baseField: CalculatedField = {
          ...pumpField,
          sourceClassName: "TestSchema.Root",
          primaryClassNames: [primaryClass],
        };
        const provider = {
          ...schemaProvider,
          classDerivesFrom: async (derived: string, base: string) =>
            derived === primaryClass && base === "TestSchema.Root",
        } as ECSchemaProvider;

        const result = await buildBaseQuery({
          schemaProvider: provider,
          source: makeSource([]),
          filters: [{ field: baseField, operator: "greater-than", value: 10 }],
        });

        expect(result.anchor.parts.where).to.equal(`WHERE ([this].FlowRate * :scale) > :${ECSQL_PREFIX}vf0`);
      });
    });
  });

  describe("paths starting at a narrower class", () => {
    const pump: EC.FullClassNameDotNotation = "TestSchema.Pump";
    const scopedSchemaProvider = {
      ...schemaProvider,
      classDerivesFrom: async (derived: string, base: string) => derived === pump && base === primaryClass,
    } as ECSchemaProvider;
    const restriction = `[this].[ECClassId] IS ([TestSchema].[Pump])`;

    it("limits the first join to primaries of that class", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(pump, "TestSchema.Rel", "TestSchema.Target")];
      const result = await buildBaseQuery({
        schemaProvider: scopedSchemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });

      expect(trimWhitespace(result.anchor.parts.joins)).to.equal(
        trimWhitespace(`
          LEFT OUTER JOIN (
            SELECT [${ECSQL_PREFIX}r0].*
            FROM [TestSchema].[Rel] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
          ) [${ECSQL_PREFIX}r0] ON [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND ${restriction}
          LEFT OUTER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
        `),
      );
      // The primaries themselves are not narrowed: only their related values are.
      expect(result.anchor.parts.where).toBeUndefined();
    });

    it("limits an existential filter's correlation to primaries of that class", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(pump, "TestSchema.RelMany", "TestSchema.Many")];
      const field = makeOneToManyNameField(path);

      const result = await buildBaseQuery({
        schemaProvider: scopedSchemaProvider,
        source: makeSource([path]),
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      expect(result.anchor.parts.where).to.include(`AND ${restriction}`);
    });

    it("does not limit a path starting at the queried class or a base of it", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const result = await buildBaseQuery({
        schemaProvider: scopedSchemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });
      expect(result.anchor.parts.joins).to.not.include("[ECClassId] IS");
    });
  });

  describe("WHERE assembly", () => {
    it("ANDs target-filter and value-filter conditions", async () => {
      const field = makePropertyField({ propertyName: "Length", type: { kind: "primitive", type: "Double" } });

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([], { primaryClass, instanceFilter: { expression: "this.Area > 5" } }),
        filters: [{ field, operator: "is-equal", value: 1 }],
      });

      expect(result.anchor.parts.where).to.equal(`WHERE ([this].Area > 5) AND ([this].[Length] = :${ECSQL_PREFIX}vf0)`);
    });
  });

  describe("primaries-only mode", () => {
    it("returns only the anchor and skips related joins", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const result = await buildBaseQuery({ schemaProvider, source: makeSource([path]), includeRelatedJoins: false });

      expect(result).to.not.have.property("additional");
      expect(result.anchor.paths).to.deep.equal([]);
      expect(result.anchor.parts.joins).to.equal("");
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(0);
    });

    it("outer-joins the paths referenced by value filters", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const field = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.Target",
        related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.Target"],
        primaryClassNames: [primaryClass],
      });
      const filters: ContentValueFilter[] = [{ field, operator: "is-equal", value: "abc" }];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: false,
        filters,
      });

      // Filter-evaluation joins are OUTER so an `is-null` filter still matches primaries with no related
      // instance; for every other operator a NULL related column fails the predicate, matching an inner join.
      expect(trimWhitespace(result.anchor.parts.joins)).to.equal(
        trimWhitespace(`
          LEFT OUTER JOIN (
            SELECT [${ECSQL_PREFIX}r0].*
            FROM [TestSchema].[Rel] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
          ) [${ECSQL_PREFIX}r0] ON [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId]
          LEFT OUTER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
        `),
      );
      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0`);
    });

    it("uses a filter field's many-valued path hint", async () => {
      const path = makeOneToOnePath();
      const field: PropertyField = {
        ...makeOneToOneNameField(path),
        related: { pathFromTarget: path, pathCardinality: "many", propertyClassKind: "target" },
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: false,
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      expect(result.anchor.parts.joins).to.equal("");
      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE EXISTS (
            SELECT 1
            FROM [TestSchema].[Rel] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Target] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
            WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND ([${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0)
          )
        `),
      );
    });

    it("de-duplicates filter-referenced paths and ignores direct fields", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.Rel", "TestSchema.Target")];
      const relatedField = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.Target",
        related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
      });
      const directField = makePropertyField({ propertyName: "Direct" });
      const filters: ContentValueFilter[] = [
        { field: relatedField, operator: "is-equal", value: "a" },
        { field: relatedField, operator: "is-not-equal", value: "b" },
        { field: directField, operator: "is-null" },
      ];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: false,
        filters,
      });

      // Both related filters reference the same path → one join; the direct field adds none.
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
    });
  });

  describe("split groups", () => {
    it("keeps all 1:1 paths in the anchor when they fit the join budget", async () => {
      const pathB: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelB", "TestSchema.B")];
      const pathC: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelC", "TestSchema.C")];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([pathB, pathC]),
        includeRelatedJoins: true,
        propertySelectorPaths: [pathB, pathC],
      });

      expect(result.additional).toBeUndefined();
      expect(result.anchor.paths).to.have.length(2);
      // Both related steps are OUTER-joined (each link-table path renders two `LEFT OUTER JOIN`s), so a
      // primary missing one related instance keeps the other's columns.
      expect(result.anchor.parts.joins).to.not.include("INNER JOIN [TestSchema].[RelB]");
      expect(trimWhitespace(result.anchor.parts.joins).split("LEFT OUTER JOIN").length - 1).to.equal(4);
    });

    it.each([
      { mode: "without explicit IDs", target: { primaryClass }, groupSizes: [20, 19] },
      { mode: "with explicit IDs", target: { primaryClass, instanceIds: ["0x1"] }, groupSizes: [20, 19] },
    ])("reserves room for the IdSet tables $mode", async ({ target, groupSizes }) => {
      // Each navigation-property path costs 3 tables. The primary class and a single IdSet leave
      // room for 20 paths per group, whether the page reuses the explicit-ID join or adds its own.
      const paths = Array.from({ length: 39 }, (_, index): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.RelNav${index}`, `TestSchema.NavTarget${index}`),
      ]);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource(paths, target),
        includeRelatedJoins: true,
        propertySelectorPaths: paths,
      });

      expect([result.anchor, ...result.additional!].map((group) => group.paths.length)).to.deep.equal(groupSizes);
    });

    it("splits 1:1 paths across groups when they exceed the join budget", async () => {
      // Each group reserves 4 tables (3 for the primary + 1 paging IdSet), leaving 60. Each path costs 8,
      // so 7 fit in each group:
      // 12 paths fill exactly the anchor and one additional group.
      const paths = Array.from({ length: 12 }, (_, i): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.Rel${i}`, `TestSchema.Target${i}`),
      ]);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource(paths),
        includeRelatedJoins: true,
        propertySelectorPaths: paths,
      });

      expect(result.additional).to.have.length(1);
      const anchorCount = result.anchor.paths.length;
      const additionalCount = result.additional![0].paths.length;
      // Disjoint partition of all 12 paths, each group within the 64-table budget (3 reserved for the
      // primary + 1 for paging; each outer link-table path costs 2 relationship tables + 2 target classes × 3).
      expect(anchorCount + additionalCount).to.equal(12);
      expect(4 + anchorCount * 8).to.be.at.most(64);
      expect(4 + additionalCount * 8).to.be.at.most(64);
      const relationshipName = (group: (typeof result.anchor.paths)[number]) => group.path[0].relationshipName;
      const anchorKeys = new Set(result.anchor.paths.map(relationshipName));
      expect(result.additional![0].paths.some((p) => anchorKeys.has(relationshipName(p)))).to.equal(false);
      // Both groups join more than one path → outer-joined, and share the same FROM.
      expect(createTargetFromClause(result.additional![0].parts)).to.equal(createTargetFromClause(result.anchor.parts));
      expect(result.additional![0].parts.joins).to.include("LEFT OUTER JOIN");
    });

    it("rejects a 1:1 path that cannot fit in an additional group", async () => {
      // An overflow group reserves 4 tables (3 for the primary + 1 paging IdSet), leaving 60. Each outer
      // link-table step costs 8, so 7 steps fit (56) and 8 (64) can't fit any group.
      const path = makeMultiStepPath(8, "Rel");

      await expect(
        buildBaseQuery({
          schemaProvider,
          source: makeSource([path]),
          includeRelatedJoins: true,
          propertySelectorPaths: [path],
        }),
      ).rejects.toThrow("A relationship path exceeds the SQLite JOIN-table limit.");
    });

    it("rejects a 1:many path that cannot fit in its isolated group", async () => {
      // A 1:many group reserves 4 tables, leaving 60. Each inner link-table step costs 5 (2 relationship
      // tables + 3 target-class tables), so 12 steps fit and 13 (65) can't.
      const path = makeMultiStepPath(13, "RelMany");

      await expect(
        buildBaseQuery({
          schemaProvider,
          source: makeSource([path]),
          includeRelatedJoins: true,
          propertySelectorPaths: [path],
        }),
      ).rejects.toThrow("A relationship path exceeds the SQLite JOIN-table limit.");
    });

    it("isolates a 1:many path (by schema multiplicity) into its own inner-joined group", async () => {
      const oneToOne: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];
      const oneToMany: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelMany", "TestSchema.Many")];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([oneToOne, oneToMany]),
        includeRelatedJoins: true,
        propertySelectorPaths: [oneToOne, oneToMany],
      });

      expect(result.anchor.paths).to.deep.equal([{ path: oneToOne, targetClassNames: ["TestSchema.One"] }]);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths).to.deep.equal([{ path: oneToMany, targetClassNames: ["TestSchema.Many"] }]);
      // A lone 1:many path is INNER-joined — after key-stitching, absent related instances drop out.
      expect(result.additional![0].parts.joins).to.include("INNER JOIN");
      expect(result.additional![0].parts.joins).to.not.include("LEFT OUTER JOIN");
    });

    it("isolates a 1:many path forced by a `many` cardinality hint", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];
      const cardinalityHints = new Map<string, CardinalityHint>([[serializeRelationshipPath({ path }), "many"]]);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        cardinalityHints,
      });

      // The only path is forced 1:many, so the anchor joins nothing and the path splits off.
      expect(result.anchor.paths).to.deep.equal([]);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths.map((p) => p.path)).to.deep.equal([path]);
    });

    it("keeps a schema-`many` path in the anchor when a `one` hint overrides it", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelMany", "TestSchema.Many")];
      const cardinalityHints = new Map<string, CardinalityHint>([[serializeRelationshipPath({ path }), "one"]]);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        cardinalityHints,
      });

      expect(result.additional).toBeUndefined();
      expect(result.anchor.paths.map((p) => p.path)).to.deep.equal([path]);
    });
  });

  describe("selector-driven candidate paths", () => {
    it("joins no path when no property selector reads it or a prefix of it", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
      });

      // A resolved declaration alone earns a path no place in the query — nothing selects it.
      expect(result.anchor.paths).to.deep.equal([]);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(0);
      expect(result.additional).toBeUndefined();
    });

    it("joins a selected strict prefix without joining the un-selected 1:many leaf it prefixes", async () => {
      const prefix: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.Mid")];
      const path: NonEmptyRelationshipPath = [
        ...prefix,
        makeStep("TestSchema.Mid", "TestSchema.RelMany", "TestSchema.Many"),
      ];
      // `targetClassNames` is the near-end primary classes reaching a path, not the path's own far end
      // (unlike `makeSource`'s shortcut elsewhere in this file) — using the primary class here keeps the
      // validated prefix's inherited value unambiguous.
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          { providerId: "provider_v1", declarationIndex: 0, paths: [{ path, targetClassNames: [primaryClass] }] },
        ],
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [prefix],
      });

      // Only `prefix` is selected, so only it is joined — the longer, 1:many `path` it prefixes is a
      // resolved declaration but no selector reads it, so it is never joined at all.
      expect(result.anchor.paths).to.deep.equal([{ path: prefix, targetClassNames: [primaryClass] }]);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
      expect(result.additional).toBeUndefined();
    });

    it("joins a selected 1:1 prefix and its selected 1:many leaf as independent paths", async () => {
      const prefix: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.Mid")];
      const path: NonEmptyRelationshipPath = [
        ...prefix,
        makeStep("TestSchema.Mid", "TestSchema.RelMany", "TestSchema.Many"),
      ];
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          { providerId: "provider_v1", declarationIndex: 0, paths: [{ path, targetClassNames: [primaryClass] }] },
        ],
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [prefix, path],
      });

      // Both `prefix` (1:1) and `path` (1:many) are selected — each is classified and packed on its own,
      // so the 1:1 field is never read from the leaf's inner-joined, many-valued group.
      expect(result.anchor.paths).to.deep.equal([{ path: prefix, targetClassNames: [primaryClass] }]);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths.map((p) => p.path)).to.deep.equal([path]);
      expect(result.additional![0].parts.joins).to.include("INNER JOIN");
    });

    it("joins input-only paths once when multiple external input groups share them", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];
      const source = makeSource([]);
      source.resolvedExternalInputs = [
        { providerId: "first_v1", inputKey: "name", paths: [{ path, targetClassNames: [primaryClass] }] },
        { providerId: "second_v1", inputKey: "name", paths: [{ path, targetClassNames: [primaryClass] }] },
        { providerId: "first_v1", inputKey: "missing", paths: [] },
      ];
      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
      });
      expect(result.anchor.paths).to.deep.equal([{ path, targetClassNames: [primaryClass] }]);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
      expect(result.additional).toBeUndefined();
    });

    it("ignores a propertySelectorPaths entry that is not a prefix of any resolved path", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];
      const unrelated: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOther", "TestSchema.Other")];
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          { providerId: "provider_v1", declarationIndex: 0, paths: [{ path, targetClassNames: [primaryClass] }] },
        ],
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [path, unrelated],
      });

      // `unrelated` shares no prefix with any resolved path, so it contributes no path and no alias —
      // only `path`, which a selector actually reads, is joined.
      expect(result.anchor.paths).to.deep.equal([{ path, targetClassNames: [primaryClass] }]);
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
    });

    it("joins a prefix once when it is both its own declared path and a longer selected path's prefix", async () => {
      const prefix: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.Mid")];
      const path: NonEmptyRelationshipPath = [
        ...prefix,
        makeStep("TestSchema.Mid", "TestSchema.RelMany", "TestSchema.Many"),
      ];
      const source: ContentSource = {
        target: { primaryClass },
        resolvedPrimaryClasses: [primaryClass],
        resolvedExternalInputs: [],
        resolvedDeclarations: [
          {
            providerId: "provider_v1",
            declarationIndex: 0,
            paths: [
              { path: prefix, targetClassNames: ["TestSchema.PrefixOwner"] },
              { path, targetClassNames: [primaryClass] },
            ],
          },
        ],
      };

      const result = await buildBaseQuery({
        schemaProvider,
        source,
        includeRelatedJoins: true,
        propertySelectorPaths: [prefix, path],
      });

      // `prefix` is both its own declared path (e.g. a direct `A->B` field) and a prefix of the longer,
      // also-selected `A->B->C` path; it validates against both resolved declarations and is joined
      // exactly once, inheriting the sorted-unique union of both owners' target classes.
      expect(result.anchor.paths).to.deep.equal([
        { path: prefix, targetClassNames: [primaryClass, "TestSchema.PrefixOwner"].sort() },
      ]);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths.map((p) => p.path)).to.deep.equal([path]);
    });
  });

  describe("value filters on split paths", () => {
    function makeIndexedOneToOnePath(index: number): NonEmptyRelationshipPath {
      return [makeStep(primaryClass, `TestSchema.Rel${index}`, `TestSchema.Target${index}`)];
    }

    function makeIndexedOneToOneFilter(path: NonEmptyRelationshipPath, index: number): ContentValueFilter {
      return {
        field: makePropertyField({
          propertyName: "Name",
          propertyClassName: `TestSchema.Target${index}`,
          related: { pathFromTarget: path, pathCardinality: "one", propertyClassKind: "target" },
          valueClassNames: [`TestSchema.Target${index}`],
          primaryClassNames: [primaryClass],
        }),
        operator: "is-equal",
        value: `value-${index}`,
      };
    }

    it("keeps fitting 1:1 filters joined and spills overflow filters to existential subqueries", async () => {
      const paths = Array.from({ length: 8 }, (_, index) => makeIndexedOneToOnePath(index));
      const oneToOneFilters = paths.map((path, index) => makeIndexedOneToOneFilter(path, index));
      const oneToManyPath = makeOneToManyPath();
      const filters: ContentValueFilter[] = [
        ...oneToOneFilters,
        { field: makeOneToManyNameField(oneToManyPath), operator: "is-equal", value: "many" },
      ];

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([paths[7]]),
        includeRelatedJoins: true,
        propertySelectorPaths: [paths[7]],
        filters,
      });

      // The primary (3) + paging IdSet (1) consume 4 tables. An outer link path costs its relationship
      // (2) + 2 target classes × 3 tables = 8, so 7 paths fit. The 8th 1:1 filter and the
      // 1:many filter use independent EXISTS scopes.
      expect(trimWhitespace(result.anchor.parts.joins).split("OUTER JOIN").length - 1).to.equal(14);
      expect(result.anchor.parts.joins).to.not.include("[TestSchema].[Rel7]");
      expect(result.anchor.parts.joins).to.not.include("[TestSchema].[RelMany]");
      expect(result.anchor.parts.where).to.include("EXISTS (SELECT 1 FROM [TestSchema].[Rel7]");
      expect(result.anchor.parts.where).to.include("EXISTS (SELECT 1 FROM [TestSchema].[RelMany]");

      // Selected overflow path is owned by an additional group instead of being pulled back onto anchor.
      expect(result.anchor.paths).to.deep.equal([]);
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths.map((entry) => entry.path)).to.deep.equal([[...paths[7]]]);

      // 7 joined + overflow 1:1 + 1:many filters each own a distinct binding index.
      expect(Object.keys(result.anchor.parts.bindings!)).to.have.length(9);
      for (let index = 0; index < 9; ++index) {
        expect(result.anchor.parts.bindings).to.have.property(`${ECSQL_PREFIX}vf${index}`);
      }
    });

    it("uses the full JOIN budget in primaries-only mode", async () => {
      // Primaries-only mode doesn't page through an IdSet, so it reserves 3 tables for FROM, leaving 61.
      // Each filter path costs 8, so all 7 (56) are joined.
      const paths = Array.from({ length: 7 }, (_, index) => makeIndexedOneToOnePath(index));
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([]),
        includeRelatedJoins: false,
        filters: paths.map((path, index) => makeIndexedOneToOneFilter(path, index)),
      });

      expect(trimWhitespace(result.anchor.parts.joins).split("OUTER JOIN").length - 1).to.equal(14);
      expect(result.anchor.parts.joins).to.include("[TestSchema].[Rel6]");
      expect(result.anchor.parts.where).to.not.include("EXISTS");
    });

    it("spills overflowing 1:1 filters in primaries-only mode", async () => {
      // 61 tables remain after FROM, and each path costs 8, so 7 fit (56) and the 8th (64) spills.
      const paths = Array.from({ length: 8 }, (_, index) => makeIndexedOneToOnePath(index));
      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([]),
        includeRelatedJoins: false,
        filters: paths.map((path, index) => makeIndexedOneToOneFilter(path, index)),
      });

      expect(trimWhitespace(result.anchor.parts.joins).split("OUTER JOIN").length - 1).to.equal(14);
      expect(result.anchor.parts.joins).to.not.include("[TestSchema].[Rel7]");
      expect(result.anchor.parts.where).to.include("EXISTS (SELECT 1 FROM [TestSchema].[Rel7]");
    });

    it("evaluates an overflowing 1:1 is-null filter with the aggregate existential form", async () => {
      // 60 tables remain after the anchor's reserves. Seven filter paths cost 56, so the 8th (the `is-null`
      // one) spills to an existential subquery.
      const fittingPaths = Array.from({ length: 7 }, (_, index) => makeIndexedOneToOnePath(index));
      const overflowPath = makeIndexedOneToOnePath(7);
      const filters = fittingPaths.map((path, index) => makeIndexedOneToOneFilter(path, index));
      filters.push({
        field: makePropertyField({
          propertyName: "Name",
          propertyClassName: "TestSchema.Target7",
          related: { pathFromTarget: overflowPath, pathCardinality: "one", propertyClassKind: "target" },
          valueClassNames: ["TestSchema.Target7"],
          primaryClassNames: [primaryClass],
        }),
        operator: "is-null",
      });

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        filters,
      });

      expect(result.anchor.parts.joins).to.not.include("[TestSchema].[Rel7]");
      const allPaths = [...fittingPaths, overflowPath];
      const sortedPathKeys = allPaths.map((path) => serializeRelationshipPath({ path })).sort();
      const targetAlias = (path: NonEmptyRelationshipPath) =>
        `${ECSQL_PREFIX}t${sortedPathKeys.indexOf(serializeRelationshipPath({ path }))}`;
      const relationshipAlias = (path: NonEmptyRelationshipPath) =>
        `${ECSQL_PREFIX}r${sortedPathKeys.indexOf(serializeRelationshipPath({ path }))}`;
      const joinedPredicates = fittingPaths
        .map((path, index) => `([${targetAlias(path)}].[Name] = :${ECSQL_PREFIX}vf${index})`)
        .join(" AND ");

      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE (${joinedPredicates}) AND (
            EXISTS (
              SELECT COUNT(*)
              FROM [TestSchema].[Rel7] [${relationshipAlias(overflowPath)}]
              INNER JOIN [TestSchema].[Target7] [${targetAlias(overflowPath)}] ON [${targetAlias(overflowPath)}].[ECInstanceId] = [${relationshipAlias(overflowPath)}].[TargetECInstanceId]
              WHERE [${relationshipAlias(overflowPath)}].[SourceECInstanceId] = [this].[ECInstanceId]
              HAVING COUNT(*) = 0 OR COUNT([${targetAlias(overflowPath)}].[Name]) < COUNT(*)
            )
          )
        `),
      );
    });

    // A value filter on a 1:many path must not be evaluated by a top-level OUTER JOIN of that path onto the anchor.
    // Such a join duplicates the anchor row once per matching related instance (e.g. a Primary related to two
    // `Many` rows both named "A" yields the anchor id twice). The filter must instead be expressed as an
    // existential subquery correlated on the primary, so the anchor stays one row per primary.
    it.each([
      {
        operator: "is-equal",
        filterProps: { operator: "is-equal" as const, value: "A" },
        expectedPredicate: `[${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0`,
        expectedBindings: { [`${ECSQL_PREFIX}vf0`]: { type: "string", value: "A" } },
      },
      {
        operator: "is-not-null",
        filterProps: { operator: "is-not-null" as const },
        expectedPredicate: `[${ECSQL_PREFIX}t0].[Name] IS NOT NULL`,
        expectedBindings: undefined,
      },
    ])(
      "evaluates a schema-`many` filtered path's $operator filter with a single EXISTS, not a top-level join",
      async ({ filterProps, expectedPredicate, expectedBindings }) => {
        const path = makeOneToManyPath();
        const field = makeOneToManyNameField(path);

        const result = await buildBaseQuery({
          schemaProvider,
          source: makeSource([path]),
          includeRelatedJoins: true,
          propertySelectorPaths: [path],
          filters: [{ field, ...filterProps }],
        });

        // The 1:many path's selected columns are owned by an additional group, and the anchor evaluates
        // the value filter as an EXISTS subquery rather than joining the path onto itself.
        expect(result.anchor.paths).to.deep.equal([]);
        expect(result.anchor.parts.joins).to.equal("");
        expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
          trimWhitespace(`
            WHERE EXISTS (
              SELECT 1
              FROM [TestSchema].[RelMany] [${ECSQL_PREFIX}r0]
              INNER JOIN [TestSchema].[Many] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
              WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND (${expectedPredicate})
            )
          `),
        );
        expect(result.anchor.parts.bindings).to.deep.equal(expectedBindings);
        expect(result.additional).to.have.length(1);
        expect(result.additional![0].paths.map((p) => p.path)).to.deep.equal([path]);
      },
    );

    it.each([
      {
        operator: "is-in",
        filterProps: { operator: "is-in" as const, value: ["A", "B"] },
        expectedPredicate: `[${ECSQL_PREFIX}t0].[Name] IN (:${ECSQL_PREFIX}vf0_0, :${ECSQL_PREFIX}vf0_1)`,
        expectedBindings: {
          [`${ECSQL_PREFIX}vf0_0`]: { type: "string", value: "A" },
          [`${ECSQL_PREFIX}vf0_1`]: { type: "string", value: "B" },
        },
      },
      {
        operator: "is-not-in",
        filterProps: { operator: "is-not-in" as const, value: ["A", "B"] },
        expectedPredicate: `[${ECSQL_PREFIX}t0].[Name] NOT IN (:${ECSQL_PREFIX}vf0_0, :${ECSQL_PREFIX}vf0_1)`,
        expectedBindings: {
          [`${ECSQL_PREFIX}vf0_0`]: { type: "string", value: "A" },
          [`${ECSQL_PREFIX}vf0_1`]: { type: "string", value: "B" },
        },
      },
    ])(
      "evaluates a schema-`many` filtered path's $operator list filter inside EXISTS",
      async ({ filterProps, expectedPredicate, expectedBindings }) => {
        const path = makeOneToManyPath();
        const field = makeOneToManyNameField(path);

        const result = await buildBaseQuery({
          schemaProvider,
          source: makeSource([path]),
          includeRelatedJoins: true,
          propertySelectorPaths: [],
          filters: [{ field, ...filterProps }],
        });

        expect(result.anchor.parts.joins).to.equal("");
        expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
          trimWhitespace(`
          WHERE EXISTS (
            SELECT 1
            FROM [TestSchema].[RelMany] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Many] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
            WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND (${expectedPredicate})
          )
        `),
        );
        expect(result.anchor.parts.bindings).to.deep.equal(expectedBindings);
      },
    );

    it("uses disjoint binding indices for mixed 1:1 and 1:many filters", async () => {
      const oneToOnePath = makeOneToOnePath();
      const oneToManyPath = makeOneToManyPath();
      const oneToOneField = makeOneToOneNameField(oneToOnePath);
      const oneToManyField = makeOneToManyNameField(oneToManyPath);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([oneToOnePath, oneToManyPath]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        // Put the 1:many filter first to verify binding spaces are partitioned by cardinality,
        // not by input order.
        filters: [
          { field: oneToManyField, operator: "is-in", value: ["A", "B"] },
          { field: oneToOneField, operator: "is-equal", value: "X" },
        ],
      });

      const oneToOneKey = "TestSchema.Primary-[TestSchema.Rel]->TestSchema.Target";
      const oneToOneAliases = result.anchor.parts.relatedClassAliases.get(oneToOneKey);
      expect(oneToOneAliases).toBeDefined();
      // Aliases are assigned by sorted prefix keys; `RelMany` sorts before `Rel`, so the one-to-many
      // existential path uses `r0/t0`, while the one-to-one joined path uses `t1`.
      expect(oneToOneAliases!.target).to.equal(`${ECSQL_PREFIX}t1`);

      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE ([${ECSQL_PREFIX}t1].[Name] = :${ECSQL_PREFIX}vf0) AND (
            EXISTS (
              SELECT 1
              FROM [TestSchema].[RelMany] [${ECSQL_PREFIX}r0]
              INNER JOIN [TestSchema].[Many] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
              WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND ([${ECSQL_PREFIX}t0].[Name] IN (:${ECSQL_PREFIX}vf1_0, :${ECSQL_PREFIX}vf1_1))
            )
          )
        `),
      );
      expect(result.anchor.parts.bindings).to.deep.equal({
        [`${ECSQL_PREFIX}vf0`]: { type: "string", value: "X" },
        [`${ECSQL_PREFIX}vf1_0`]: { type: "string", value: "A" },
        [`${ECSQL_PREFIX}vf1_1`]: { type: "string", value: "B" },
      });
    });

    it("evaluates a 1:many navigation-property filter with a subquery correlated on the nav column", async () => {
      // The target holds a backward navigation property pointing at the primary, so the step joins via
      // the nav column (`[target].[Owner].[Id]`) instead of a link table — the existential subquery has
      // no relationship table and correlates directly on that column.
      const navClasses = new Map<string, object>([
        ["Primary", { fullName: "TestSchema.Primary", isRelationshipClass: () => false, getProperties: () => [] }],
        [
          "RelManyNav",
          {
            fullName: "TestSchema.RelManyNav",
            isRelationshipClass: () => true,
            source: { multiplicity: { lowerLimit: 0, upperLimit: 1 } },
            target: { multiplicity: { lowerLimit: 0, upperLimit: 2 } },
            getProperties: () => [],
          },
        ],
        [
          "ManyNav",
          {
            fullName: "TestSchema.ManyNav",
            isRelationshipClass: () => false,
            getProperties: () => [
              {
                isNavigation: () => true,
                direction: "Backward",
                name: "Owner",
                relationshipClass: { fullName: "TestSchema.RelManyNav" },
              },
            ],
          },
        ],
      ]);
      const navSchemaProvider = {
        getSchema: async () => ({ getClass: (className: string) => navClasses.get(className) }),
        classDerivesFrom: (derived: string, base: string) => derived === base,
        getHiddenClassesTree: async () => [],
      } as unknown as ECSchemaProvider;

      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelManyNav", "TestSchema.ManyNav")];
      const field = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.ManyNav",
        related: { pathFromTarget: path, pathCardinality: "many", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.ManyNav"],
        primaryClassNames: [primaryClass],
      });

      const result = await buildBaseQuery({
        schemaProvider: navSchemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      expect(result.anchor.parts.joins).to.equal("");
      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE EXISTS (
            SELECT 1
            FROM [TestSchema].[ManyNav] [${ECSQL_PREFIX}t0]
            WHERE [${ECSQL_PREFIX}t0].[Owner].[Id] = [this].[ECInstanceId] AND ([${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0)
          )
        `),
      );
      expect(result.anchor.parts.bindings).to.deep.equal({ [`${ECSQL_PREFIX}vf0`]: { type: "string", value: "A" } });
    });

    it("evaluates a schema-`many` filtered path's relationship-property predicate against the relationship alias inside the subquery", async () => {
      const path = makeOneToManyPath();
      const field = makePropertyField({
        propertyName: "RelProp",
        propertyClassName: "TestSchema.RelMany",
        related: { pathFromTarget: path, pathCardinality: "many", propertyClassKind: "relationship" },
        valueClassNames: ["TestSchema.RelMany"],
        primaryClassNames: [primaryClass],
      });

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      expect(result.anchor.paths).to.deep.equal([]);
      // A relationship-class property resolves against the step's relationship alias, not the target.
      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE EXISTS (
            SELECT 1
            FROM [TestSchema].[RelMany] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Many] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
            WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND ([${ECSQL_PREFIX}r0].[RelProp] = :${ECSQL_PREFIX}vf0)
          )
        `),
      );
      expect(result.additional).to.have.length(1);
    });

    it("evaluates a path forced 1:many by a `many` hint with an existential subquery for filtering", async () => {
      const path: NonEmptyRelationshipPath = [makeStep(primaryClass, "TestSchema.RelOne", "TestSchema.One")];
      const cardinalityHints = new Map<string, CardinalityHint>([[serializeRelationshipPath({ path }), "many"]]);
      const field = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.One",
        related: { pathFromTarget: path, pathCardinality: "many", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.One"],
        primaryClassNames: [primaryClass],
      });

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        cardinalityHints,
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      // The hint splits the path off for column ownership, and the anchor evaluates the filter via EXISTS.
      expect(result.anchor.paths).to.deep.equal([]);
      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE EXISTS (
            SELECT 1
            FROM [TestSchema].[RelOne] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[One] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
            WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId] AND ([${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0)
          )
        `),
      );
      expect(result.additional).to.have.length(1);
      expect(result.additional![0].paths.map((p) => p.path)).to.deep.equal([path]);
    });

    it("keeps a filtered-and-selected path on the anchor even when other selected paths overflow", async () => {
      // The filtered path costs 8 and is reserved first. Of the 7 other paths, 6 fit in the remaining
      // budget; ordinary packing would spill the filtered path instead and leave no room for one of them.
      const paths = Array.from({ length: 8 }, (_, i): NonEmptyRelationshipPath => [
        makeStep(primaryClass, `TestSchema.Rel${i}`, `TestSchema.Target${i}`),
      ]);
      const filteredPath = paths[paths.length - 1];
      const field = makePropertyField({
        propertyName: "Name",
        propertyClassName: "TestSchema.Target7",
        related: { pathFromTarget: filteredPath, pathCardinality: "one", propertyClassKind: "target" },
        valueClassNames: ["TestSchema.Target7"],
        primaryClassNames: [filteredPath[0].sourceClassName],
      });

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource(paths),
        includeRelatedJoins: true,
        propertySelectorPaths: paths,
        filters: [{ field, operator: "is-equal", value: "A" }],
      });
      const relationshipName = (p: { path: NonEmptyRelationshipPath }) => p.path[0].relationshipName;

      // All 8 paths are accounted for.
      expect(result.additional).to.have.length(1);
      expect(result.anchor.paths.length + result.additional![0].paths.length).to.equal(8);

      // The filtered path is pre-seeded onto the anchor (its join is already reserved to evaluate the
      // filter), so it is never packed into an overflow group — only the other, unfiltered paths spill.
      expect(result.anchor.paths.some((p) => relationshipName(p) === "TestSchema.Rel7")).to.equal(true);
      expect(result.additional![0].paths.some((p) => relationshipName(p) === "TestSchema.Rel7")).to.equal(false);

      const aliases = result.anchor.parts.relatedClassAliases.get(
        "TestSchema.Primary-[TestSchema.Rel7]->TestSchema.Target7",
      );
      expect(aliases).toBeDefined();
      expect(result.anchor.parts.where).to.equal(`WHERE [${aliases!.target}].[Name] = :${ECSQL_PREFIX}vf0`);

      // Overflow partition is non-empty — the other, unfiltered paths really did split under the ordinary budget.
      expect(result.additional![0].paths.length).to.be.greaterThan(0);
    });

    it("evaluates an `is-null` filter on a 1:many path as no-related-instance-or-null-value, via a single aggregate scan", async () => {
      const path = makeOneToManyPath();
      const field = makeOneToManyNameField(path);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [],
        filters: [{ field, operator: "is-null" }],
      });

      // `is-null` matches a primary with no related instance at all, or one whose related instance has
      // a null value. Both facts are read off one aggregate scan (`COUNT(*)` = 0, or `COUNT(Name)` <
      // `COUNT(*)` since `COUNT(column)` skips nulls), so the correlated join runs once rather than
      // twice (as a `NOT EXISTS (...) OR EXISTS (...)` would).
      expect(result.anchor.parts.joins).to.equal("");
      expect(trimWhitespace(result.anchor.parts.where!)).to.equal(
        trimWhitespace(`
          WHERE EXISTS (
            SELECT COUNT(*)
            FROM [TestSchema].[RelMany] [${ECSQL_PREFIX}r0]
            INNER JOIN [TestSchema].[Many] [${ECSQL_PREFIX}t0] ON [${ECSQL_PREFIX}t0].[ECInstanceId] = [${ECSQL_PREFIX}r0].[TargetECInstanceId]
            WHERE [${ECSQL_PREFIX}r0].[SourceECInstanceId] = [this].[ECInstanceId]
            HAVING COUNT(*) = 0 OR COUNT([${ECSQL_PREFIX}t0].[Name]) < COUNT(*)
          )
        `),
      );
    });

    it("joins an anchor-owned 1:1 filtered path only once", async () => {
      const path = makeOneToOnePath();
      const field = makeOneToOneNameField(path);

      const result = await buildBaseQuery({
        schemaProvider,
        source: makeSource([path]),
        includeRelatedJoins: true,
        propertySelectorPaths: [path],
        filters: [{ field, operator: "is-equal", value: "A" }],
      });

      // The 1:1 path fits the join budget, so the anchor both selects its columns and evaluates the
      // filter — `unionPaths` merges the selected and filter-referenced path so it is joined only once.
      expect(result.anchor.paths.map((p) => p.path)).to.deep.equal([path]);
      expect(result.additional).toBeUndefined();
      expect(result.anchor.parts.relatedClassAliases.size).to.equal(1);
      expect(result.anchor.parts.where).to.equal(`WHERE [${ECSQL_PREFIX}t0].[Name] = :${ECSQL_PREFIX}vf0`);
      // A single link-table path renders exactly two `OUTER JOIN`s; a duplicated join would double that.
      expect(trimWhitespace(result.anchor.parts.joins).split("OUTER JOIN").length - 1).to.equal(2);
    });
  });
});

describe("buildTargetScopedQuery", () => {
  it("evaluates the given calculated fields on the primary alias", async () => {
    const field: CalculatedField = {
      category: { type: "target" },
      kind: "calculated",
      id: "requested",
      label: "requested",
      type: { kind: "primitive", type: "Double" },
      expression: "this.Length",
      sourceClassName: primaryClass,
      primaryClassNames: [primaryClass],
    };

    const parts = await buildTargetScopedQuery({ schemaProvider, target: { primaryClass }, field });

    expect(parts.calculatedFieldAliases).to.deep.equal(new Map([["requested", "this"]]));
  });

  it("outer-joins a property field's related path", async () => {
    const parts = await buildTargetScopedQuery({
      schemaProvider,
      target: { primaryClass },
      field: makeOneToOneNameField(),
    });

    expect(parts.relatedClassAliases.size).to.equal(1);
    expect(parts.joins).to.contain("LEFT OUTER JOIN [TestSchema].[Target]");
  });

  describe("calculated fields declared on a class narrower than the target's", () => {
    const pump: EC.FullClassNameDotNotation = "TestSchema.Pump";
    const wall: EC.FullClassNameDotNotation = "TestSchema.Wall";
    const pumpField: CalculatedField = {
      category: { type: "target" },
      kind: "calculated",
      id: "flow",
      label: "Flow",
      type: { kind: "primitive", type: "Double" },
      expression: "this.FlowRate",
      sourceClassName: pump,
      primaryClassNames: [pump],
    };
    const narrowingSchemaProvider = {
      ...schemaProvider,
      classDerivesFrom: async (derived: string, base: string) =>
        base === primaryClass && [pump, wall].some((className) => className === derived),
    } as ECSchemaProvider;

    it("joins the declared class and evaluates the field against it", async () => {
      const parts = await buildTargetScopedQuery({
        schemaProvider: narrowingSchemaProvider,
        target: { primaryClass },
        field: pumpField,
        primaryClassScope: { kind: "restricted", classNames: [pump, wall] },
      });
      expect(parts.calculatedFieldAliases).to.deep.equal(new Map([["flow", `${SOURCE_CLASS_ALIAS_PREFIX}0`]]));
      expect(parts.joins).to.equal(
        `LEFT OUTER JOIN [TestSchema].[Pump] [${SOURCE_CLASS_ALIAS_PREFIX}0] ON [${SOURCE_CLASS_ALIAS_PREFIX}0].[ECInstanceId] = [this].[ECInstanceId]`,
      );
    });

    it("has no value for a field applying to none of the scoped classes", async () => {
      const parts = await buildTargetScopedQuery({
        schemaProvider: narrowingSchemaProvider,
        target: { primaryClass },
        field: pumpField,
        primaryClassScope: { kind: "restricted", classNames: [wall] },
      });
      expect(parts.calculatedFieldAliases.size).to.equal(0);
      expect(parts.joins).to.equal("");
    });
  });

  it("uses a plain (polymorphic) FROM class selector by default", async () => {
    const parts = await buildTargetScopedQuery({
      schemaProvider,
      target: { primaryClass },
      field: makePropertyField({ propertyName: "Name" }),
    });

    expect(trimWhitespace(createTargetFromClause(parts))).to.equal(`FROM [TestSchema].[Primary] [this]`);
    expect(parts.joins).to.equal("");
  });

  it("scopes FROM to exactly the target's primary class for an `exact` scope", async () => {
    const parts = await buildTargetScopedQuery({
      schemaProvider,
      target: { primaryClass },
      field: makePropertyField({ propertyName: "Name" }),
      primaryClassScope: { kind: "exact" },
    });

    expect(trimWhitespace(createTargetFromClause(parts))).to.equal(`FROM ONLY [TestSchema].[Primary] [this]`);
  });

  it("restricts rows to exactly the given classes via `ECClassId IS (ONLY ...)`", async () => {
    const parts = await buildTargetScopedQuery({
      schemaProvider,
      target: { primaryClass },
      field: makePropertyField({ propertyName: "Name" }),
      primaryClassScope: { kind: "restricted", classNames: ["TestSchema.A1", "TestSchema.A2"] },
    });

    // The `FROM` stays polymorphic so the collapsed ancestor reaches its whole subtree; the predicate
    // then narrows rows back to exactly the listed classes. Each is wrapped in `ONLY` so an unlisted
    // subclass of a listed class cannot slip through.
    expect(trimWhitespace(createTargetFromClause(parts))).to.equal(`FROM [TestSchema].[Primary] [this]`);
    expect(trimWhitespace(parts.where!)).to.equal(
      `WHERE [this].[ECClassId] IS (ONLY [TestSchema].[A1], ONLY [TestSchema].[A2])`,
    );
  });

  it("omits the class restriction when the list is empty", async () => {
    const parts = await buildTargetScopedQuery({
      schemaProvider,
      target: { primaryClass },
      field: makePropertyField({ propertyName: "Name" }),
      primaryClassScope: { kind: "restricted", classNames: [] },
    });

    expect(parts.where).toBeUndefined();
  });
});
