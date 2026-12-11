/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createNeverResolvingPromise } from "presentation-test-utilities";
import { describe, expect, it, vi } from "vitest";
import { trimWhitespace } from "@itwin/presentation-shared";
import { resolveContentSources } from "../../../content/Content.js";
import { TARGET_FILTER_JOIN_ALIAS } from "../../../content/query/TargetQuery.js";

import type {
  EC,
  ECSchemaProvider,
  ECSqlQueryDef,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  RelationshipPath,
} from "@itwin/presentation-shared";
import type { ContentTarget, NonEmptyRelationshipPath, ResolvedPath } from "../../../content/ContentTarget.js";
import type { ExternalFieldsProvider } from "../../../content/extensions/ExternalFieldsProvider.js";
import type {
  IModelFieldsProvider,
  RelatedPropertiesDeclaration,
} from "../../../content/extensions/IModelFieldsProvider.js";

// Mock `ECSql.createRelationshipPathJoinInfo` / `ECSql.createRelationshipPathJoinClause` because the
// real implementations require a functioning ECSchemaProvider that returns actual schema metadata to
// construct JOIN clauses. `createRelationshipPathJoinInfo` returns the per-step selectors; the sync
// `createRelationshipPathJoinClause` overload renders the fixed JOIN string from that info so the
// tests can verify strategy/racing/mapping logic without needing real schema objects.
vi.mock("@itwin/presentation-shared", async (importOriginal) => {
  const actual: any = await importOriginal();
  const FIXED_JOINS = `INNER JOIN [TestSchema].[TestRel] [r0] ON [r0].[SourceECInstanceId] = [this].[ECInstanceId] INNER JOIN [TestSchema].[TestTarget] [s0] ON [s0].[ECInstanceId] = [r0].[TargetECInstanceId]`;
  return {
    ...actual,
    ECSql: {
      ...actual.ECSql,
      createRelationshipPathJoinInfo: async ({
        path,
      }: {
        path: Array<{ sourceAlias: string; targetAlias: string; relationshipAlias: string }>;
      }) => ({
        // `joins` is a `RelationshipJoinInfo[]` in the real result; the tests never inspect it (the
        // rendered string comes from the mocked `createRelationshipPathJoinClause` below).
        steps: path.map((step) => ({
          joins: [],
          sourceClassIdSelector: `[${step.sourceAlias}].[ECClassId]`,
          relationshipClassIdSelector: `[${step.relationshipAlias}].[ECClassId]`,
          targetClassIdSelector: `[${step.targetAlias}].[ECClassId]`,
        })),
        bindings: undefined,
      }),
      createRelationshipPathJoinClause: (info: {
        steps: Array<{ relationshipClassIdSelector: string }>;
        bindings?: unknown;
      }) => ({ joins: FIXED_JOINS, bindings: info.bindings }),
    },
  };
});

function createMockGetSchema(derivedClasses: Record<string, string[]> = {}, baseClasses: Record<string, string> = {}) {
  const createClass = (fullName: string): unknown => {
    const derived = derivedClasses[fullName] ?? [];
    const isRelationship = fullName.split(".")[1].includes("Rel");
    const baseClassName = baseClasses[fullName];
    return {
      fullName,
      ...(baseClassName ? { baseClass: createClass(baseClassName) } : {}),
      getDerivedClassNames: () => derived,
      isEntityClass: () => !isRelationship,
      isRelationshipClass: () => isRelationship,
      ...(isRelationship ? { source: { constraintClasses: [] }, target: { constraintClasses: [] } } : {}),
    };
  };
  return vi.fn(
    async (schemaName: string) =>
      ({ getClass: (className: string) => createClass(`${schemaName}.${className}`) }) as unknown as EC.Schema,
  );
}

// The primary-class enumeration scan is the only resolution query without a relationship join, so it
// never references a relationship alias (`[r0]`). Path-resolution queries always join at least one step.
function isPrimaryEnumerationQuery(ecsql: string): boolean {
  return !ecsql.includes("[r0]");
}

function createMockIModelAccess(props?: {
  resolvePathsQueryResults?: ECSqlQueryRow[];
  primaryClassScanResults?: ECSqlQueryRow[];
  derivedClasses?: Record<string, string[]>;
}): ECSqlQueryExecutor & ECSchemaProvider {
  const { resolvePathsQueryResults = [], primaryClassScanResults = [], derivedClasses = {} } = props ?? {};
  return {
    createQueryReader: vi.fn((query: ECSqlQueryDef) => {
      const rows = isPrimaryEnumerationQuery(query.ecsql) ? primaryClassScanResults : resolvePathsQueryResults;
      return (async function* () {
        for (const row of rows) {
          yield row;
        }
      })();
    }),
    getSchema: createMockGetSchema(derivedClasses),
    classDerivesFrom: vi.fn(async () => false),
    getHiddenClassesTree: vi.fn(async () => []),
  };
}

function createMockIModelFieldsProvider(
  id: IModelFieldsProvider["id"],
  contribution:
    | Awaited<ReturnType<IModelFieldsProvider["getContribution"]>>
    | ((
        props: Parameters<IModelFieldsProvider["getContribution"]>[0],
      ) => Awaited<ReturnType<IModelFieldsProvider["getContribution"]>>),
): IModelFieldsProvider {
  return {
    id,
    getContribution: vi.fn(async (props) => (typeof contribution === "function" ? contribution(props) : contribution)),
  };
}

/**
 * An iModel access whose non-primary-enumeration query results are computed per-call from the
 * generated ECSQL — needed to test nested expansion, where a single test run resolves several
 * distinct declaration paths (base + nested, at growing lengths) that each need their own rows.
 * `routeRows` can tell queries apart by the step aliases they reference (`[s0]`, `[s1]`, `[s2]`, ...
 * one per path step, present regardless of which racing strategy's query happens to be inspected).
 */
function createRoutedIModelAccess(props: {
  derivedClasses?: Record<string, string[]>;
  classDerivesFrom?: ECSchemaProvider["classDerivesFrom"];
  routeRows: (ecsql: string) => ECSqlQueryRow[];
}): ECSqlQueryExecutor & ECSchemaProvider {
  const { derivedClasses = {}, routeRows, classDerivesFrom = async () => false } = props;
  return {
    createQueryReader: vi.fn((query: ECSqlQueryDef) => {
      const rows = isPrimaryEnumerationQuery(query.ecsql) ? [] : routeRows(query.ecsql);
      return (async function* () {
        for (const row of rows) {
          yield row;
        }
      })();
    }),
    getSchema: createMockGetSchema(derivedClasses),
    classDerivesFrom: vi.fn(classDerivesFrom),
    getHiddenClassesTree: vi.fn(async () => []),
  };
}

describe("resolveContentSources", () => {
  const targetA: ContentTarget = { primaryClass: "TestSchema.ClassA" };

  describe("edge cases", () => {
    it("returns empty array when targets is empty", async () => {
      const result = await resolveContentSources({ imodelAccess: createMockIModelAccess(), targets: [] });
      expect(result).to.deep.equal([]);
    });

    it("returns ContentSource per target with empty resolvedDeclarations when no providers configured", async () => {
      const targets: ContentTarget[] = [targetA, { primaryClass: "TestSchema.ClassB" }];
      const result = await resolveContentSources({ imodelAccess: createMockIModelAccess(), targets });
      expect(result).to.have.length(2);
      expect(result[0]).to.deep.equal({
        target: targets[0],
        resolvedPrimaryClasses: ["TestSchema.ClassA"],
        resolvedExternalInputs: [],
        resolvedDeclarations: [],
      });
      expect(result[1]).to.deep.equal({
        target: targets[1],
        resolvedPrimaryClasses: ["TestSchema.ClassB"],
        resolvedExternalInputs: [],
        resolvedDeclarations: [],
      });
    });

    it("resolves polymorphic primary classes when no providers are configured", async () => {
      const imodelAccess = createMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.ConcreteA"] },
        primaryClassScanResults: [{ 0: "TestSchema.ConcreteA" }],
      });

      const [result] = await resolveContentSources({ imodelAccess, targets: [targetA] });

      expect(result).to.deep.equal({
        target: targetA,
        resolvedPrimaryClasses: ["TestSchema.ConcreteA"],
        resolvedExternalInputs: [],
        resolvedDeclarations: [],
      });
    });

    it("returns empty resolvedDeclarations when provider returns undefined", async () => {
      const provider = createMockIModelFieldsProvider("test_v1", undefined);
      const result = await resolveContentSources({
        imodelAccess: createMockIModelAccess(),
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(result).to.have.length(1);
      expect(result[0].resolvedDeclarations).to.deep.equal([]);
    });

    it("returns empty resolvedDeclarations when provider contribution has no relatedProperties", async () => {
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: undefined });
      const result = await resolveContentSources({
        imodelAccess: createMockIModelAccess(),
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(result).to.have.length(1);
      expect(result[0].resolvedDeclarations).to.deep.equal([]);
    });

    it("omits declaration when resolution query returns no rows", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [] });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(result[0].resolvedDeclarations).to.deep.equal([]);
    });

    it("propagates error when query reader throws", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const queryError = new Error("query failed");
      const imodelAccess = {
        ...createMockIModelAccess(),
        createQueryReader: vi.fn((): AsyncIterableIterator<ECSqlQueryRow> =>
          (async function* (): AsyncGenerator<ECSqlQueryRow> {
            throw queryError;
          })(),
        ),
      };
      await expect(
        resolveContentSources({ imodelAccess, targets: [targetA], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow(queryError);
    });

    it("propagates error when hidden classes of the declared final target can't be determined", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const treeError = new Error("hidden classes tree lookup failed");
      const imodelAccess = createMockIModelAccess();
      vi.mocked(imodelAccess.getHiddenClassesTree).mockRejectedValue(treeError);
      await expect(
        resolveContentSources({ imodelAccess, targets: [targetA], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow(treeError);
    });
  });

  describe("single-step path resolution", () => {
    it("resolves a single-step path to concrete classes from query results", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const queryRow: ECSqlQueryRow = {
        0: "TestSchema.ClassA",
        1: "TestSchema.ConcreteRelAB",
        2: "TestSchema.ConcreteB",
      };
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [queryRow] });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result).to.deep.equal([
        {
          target: targetA,
          resolvedPrimaryClasses: ["TestSchema.ClassA"],
          resolvedExternalInputs: [],
          resolvedDeclarations: [
            {
              providerId: "test_v1",
              declarationIndex: 0,
              paths: [
                {
                  path: [
                    {
                      sourceClassName: "TestSchema.ClassA",
                      targetClassName: "TestSchema.ConcreteB",
                      relationshipName: "TestSchema.ConcreteRelAB",
                    },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
              ],
            },
          ],
        },
      ]);
    });

    it("resolves multiple rows to multiple concrete paths", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB1", 2: "TestSchema.ConcreteB1" },
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB2", 2: "TestSchema.ConcreteB2" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result).to.deep.equal([
        {
          target: targetA,
          resolvedPrimaryClasses: ["TestSchema.ClassA"],
          resolvedExternalInputs: [],
          resolvedDeclarations: [
            {
              providerId: "test_v1",
              declarationIndex: 0,
              paths: [
                {
                  path: [
                    {
                      sourceClassName: "TestSchema.ClassA",
                      targetClassName: "TestSchema.ConcreteB1",
                      relationshipName: "TestSchema.ConcreteRelAB1",
                    },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
                {
                  path: [
                    {
                      sourceClassName: "TestSchema.ClassA",
                      targetClassName: "TestSchema.ConcreteB2",
                      relationshipName: "TestSchema.ConcreteRelAB2",
                    },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
              ],
            },
          ],
        },
      ]);
    });
  });

  describe("concrete relationship class resolution", () => {
    it("projects and groups by the concrete relationship class in the resolution query", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [targetA], config: { imodelFieldsProviders: [provider] } });

      const allQueries = vi.mocked(imodelAccess.createQueryReader).mock.calls.map((c) => c[0].ecsql);
      const queries = allQueries.filter((ecsql) => !isPrimaryEnumerationQuery(ecsql));
      expect(queries.length).to.be.greaterThan(0);
      for (const ecsql of queries) {
        // the concrete relationship class name is projected...
        expect(ecsql).to.include("ec_classname([r0].[ECClassId], 's.c')");
        // ...and the query groups by the relationship class id so distinct subclasses are separate rows
        const groupByClause = ecsql.slice(ecsql.lastIndexOf("GROUP BY"));
        expect(groupByClause).to.include("[r0].[ECClassId]");
      }
    });

    it("resolves distinct relationship subclasses of the same source/target as separate paths", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.BaseRel",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      // Same near-end and target classes, but two concrete relationship subclasses present in the data.
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRel1", 2: "TestSchema.ConcreteB" },
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRel2", 2: "TestSchema.ConcreteB" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedDeclarations[0].paths).to.deep.equal([
        {
          path: [
            {
              sourceClassName: "TestSchema.ClassA",
              targetClassName: "TestSchema.ConcreteB",
              relationshipName: "TestSchema.ConcreteRel1",
            },
          ],
          targetClassNames: ["TestSchema.ClassA"],
        },
        {
          path: [
            {
              sourceClassName: "TestSchema.ClassA",
              targetClassName: "TestSchema.ConcreteB",
              relationshipName: "TestSchema.ConcreteRel2",
            },
          ],
          targetClassNames: ["TestSchema.ClassA"],
        },
      ]);
    });

    it("projects the first step's relationship class and instance out of the anchoring subquery for multi-step paths", async () => {
      // A 2-step path makes the subquery-anchor strategy applicable; its first step's relationship
      // class and instance are resolved inside the anchoring subquery.
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
        {
          sourceClassName: "TestSchema.ClassB",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelBC",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          {
            0: "TestSchema.ClassA",
            1: "TestSchema.ConcreteRelAB",
            2: "TestSchema.ConcreteB",
            3: "TestSchema.ConcreteRelBC",
            4: "TestSchema.ConcreteC",
          },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [targetA], config: { imodelFieldsProviders: [provider] } });

      const queries = vi.mocked(imodelAccess.createQueryReader).mock.calls.map((c) => c[0].ecsql);
      const anchoringQuery = queries.find((ecsql) => ecsql.includes("[FirstStepRelClassId]"));
      expect(anchoringQuery).to.not.equal(undefined);
      expect(anchoringQuery).to.include("[s0].[ECInstanceId] [FirstHopInstanceId]");
      expect(anchoringQuery).to.include("[reachable].[FirstHopInstanceId] = [s0].[ECInstanceId]");
    });
  });

  describe("multi-step path resolution", () => {
    it("resolves a multi-step path with correct source/target from each row", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
        {
          sourceClassName: "TestSchema.ClassB",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelBC",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const queryRow: ECSqlQueryRow = {
        0: "TestSchema.ClassA",
        1: "TestSchema.ConcreteRelAB",
        2: "TestSchema.ConcreteB",
        3: "TestSchema.ConcreteRelBC",
        4: "TestSchema.ConcreteC",
      };
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [queryRow] });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result).to.deep.equal([
        {
          target: targetA,
          resolvedPrimaryClasses: ["TestSchema.ClassA"],
          resolvedExternalInputs: [],
          resolvedDeclarations: [
            {
              providerId: "test_v1",
              declarationIndex: 0,
              paths: [
                {
                  path: [
                    {
                      sourceClassName: "TestSchema.ClassA",
                      targetClassName: "TestSchema.ConcreteB",
                      relationshipName: "TestSchema.ConcreteRelAB",
                    },
                    {
                      sourceClassName: "TestSchema.ConcreteB",
                      targetClassName: "TestSchema.ConcreteC",
                      relationshipName: "TestSchema.ConcreteRelBC",
                    },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
              ],
            },
          ],
        },
      ]);
    });

    it("resolves a three-step path triggering all strategies", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
        {
          sourceClassName: "TestSchema.ClassB",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelBC",
        },
        {
          sourceClassName: "TestSchema.ClassC",
          targetClassName: "TestSchema.ClassD",
          relationshipName: "TestSchema.RelCD",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const queryRow: ECSqlQueryRow = {
        0: "TestSchema.ClassA",
        1: "TestSchema.ConcreteRelAB",
        2: "TestSchema.ConcreteB",
        3: "TestSchema.ConcreteRelBC",
        4: "TestSchema.ConcreteC",
        5: "TestSchema.ConcreteRelCD",
        6: "TestSchema.ConcreteD",
      };
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [queryRow] });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      // 3 strategies are applicable for a 3-step path: original, subquery-anchor, cross-join
      expect(imodelAccess.createQueryReader).toHaveBeenCalledTimes(3);

      // Verify the final resolved paths are correct regardless of which strategy won the race
      expect(result).to.deep.equal([
        {
          target: targetA,
          resolvedPrimaryClasses: ["TestSchema.ClassA"],
          resolvedExternalInputs: [],
          resolvedDeclarations: [
            {
              providerId: "test_v1",
              declarationIndex: 0,
              paths: [
                {
                  path: [
                    {
                      sourceClassName: "TestSchema.ClassA",
                      targetClassName: "TestSchema.ConcreteB",
                      relationshipName: "TestSchema.ConcreteRelAB",
                    },
                    {
                      sourceClassName: "TestSchema.ConcreteB",
                      targetClassName: "TestSchema.ConcreteC",
                      relationshipName: "TestSchema.ConcreteRelBC",
                    },
                    {
                      sourceClassName: "TestSchema.ConcreteC",
                      targetClassName: "TestSchema.ConcreteD",
                      relationshipName: "TestSchema.ConcreteRelCD",
                    },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
              ],
            },
          ],
        },
      ]);
    });
  });

  describe("content-target class capture", () => {
    it("splits the aggregated near-end class list for a path", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      // The query aggregates the concrete near-end classes for a shared downstream target into a
      // single `GROUP_CONCAT`ed cell; the resolver splits and sorts them.
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.Sub2,TestSchema.Sub1", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedDeclarations).to.deep.equal([
        {
          providerId: "test_v1",
          declarationIndex: 0,
          paths: [
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteB",
                  relationshipName: "TestSchema.ConcreteRelAB",
                },
              ],
              targetClassNames: ["TestSchema.Sub1", "TestSchema.Sub2"],
            },
          ],
        },
      ]);
    });

    it("keeps separate near-end sets for distinct downstream chains", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.Sub1", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
          { 0: "TestSchema.Sub2", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteC" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedDeclarations).to.deep.equal([
        {
          providerId: "test_v1",
          declarationIndex: 0,
          paths: [
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteB",
                  relationshipName: "TestSchema.ConcreteRelAB",
                },
              ],
              targetClassNames: ["TestSchema.Sub1"],
            },
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteC",
                  relationshipName: "TestSchema.ConcreteRelAB",
                },
              ],
              targetClassNames: ["TestSchema.Sub2"],
            },
          ],
        },
      ]);
    });
  });

  it("delegates custom resolve callback to declaration's resolve function instead of querying", async () => {
    const customPaths: ResolvedPath[] = [
      {
        path: [
          {
            sourceClassName: "TestSchema.ClassA",
            targetClassName: "TestSchema.Resolved",
            relationshipName: "TestSchema.CustomRel",
          },
        ],
        targetClassNames: ["TestSchema.ClassA"],
      },
    ];
    const resolveFn = vi.fn(async () => customPaths);
    const provider = createMockIModelFieldsProvider("test_v1", {
      relatedProperties: [
        {
          path: [
            {
              sourceClassName: "TestSchema.ClassA",
              targetClassName: "TestSchema.ClassB",
              relationshipName: "TestSchema.RelAB",
            },
          ],
          resolve: resolveFn,
        },
      ],
    });
    const imodelAccess = createMockIModelAccess();

    const result = await resolveContentSources({
      imodelAccess,
      targets: [targetA],
      config: { imodelFieldsProviders: [provider] },
    });

    expect(resolveFn).toHaveBeenCalledOnce();
    expect(resolveFn).toHaveBeenCalledWith({ imodelAccess, target: targetA });
    expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    expect(result[0].resolvedDeclarations).to.deep.equal([
      { providerId: "test_v1", declarationIndex: 0, paths: customPaths },
    ]);
  });

  describe("multiple providers", () => {
    it("collects declarations from all applicable providers", async () => {
      const pathA: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const pathB: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelAC",
        },
      ];
      const provider1 = createMockIModelFieldsProvider("provider1_v1", { relatedProperties: [{ path: pathA }] });
      const provider2 = createMockIModelFieldsProvider("provider2_v1", { relatedProperties: [{ path: pathB }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRel", 2: "TestSchema.ConcreteTarget" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider1, provider2] },
      });

      expect(result[0].resolvedDeclarations).to.deep.equal([
        {
          providerId: "provider1_v1",
          declarationIndex: 0,
          paths: [
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteTarget",
                  relationshipName: "TestSchema.ConcreteRel",
                },
              ],
              targetClassNames: ["TestSchema.ClassA"],
            },
          ],
        },
        {
          providerId: "provider2_v1",
          declarationIndex: 0,
          paths: [
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteTarget",
                  relationshipName: "TestSchema.ConcreteRel",
                },
              ],
              targetClassNames: ["TestSchema.ClassA"],
            },
          ],
        },
      ]);
    });

    it("skips providers that return undefined and includes those that contribute", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider1 = createMockIModelFieldsProvider("skipped_v1", undefined);
      const provider2 = createMockIModelFieldsProvider("active_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider1, provider2] },
      });

      expect(result[0].resolvedDeclarations.map((d) => d.providerId)).to.deep.equal(["active_v1"]);
    });

    it("preserves provider and declaration order even when later providers resolve faster", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      // provider1 resolves after extra microtask tick, provider2 resolves immediately
      const provider1: IModelFieldsProvider = {
        id: "slow_v1",
        getContribution: vi.fn(async () => {
          await Promise.resolve();
          return { relatedProperties: [{ path }] };
        }),
      };
      const provider2 = createMockIModelFieldsProvider("fast_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider1, provider2] },
      });

      expect(result[0].resolvedDeclarations.map((d) => d.providerId)).to.deep.equal(["slow_v1", "fast_v1"]);
    });
  });

  describe("instance IDs filter", () => {
    it("passes idset binding in the resolution query when instanceIds are provided", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const target: ContentTarget = { primaryClass: "TestSchema.ClassA", instanceIds: ["0x1", "0x2"] };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } });

      expect(imodelAccess.createQueryReader).toHaveBeenCalled();
      const call = vi.mocked(imodelAccess.createQueryReader).mock.calls[0];
      const query = call[0];
      expect(trimWhitespace(query.ecsql)).to.include(
        trimWhitespace(`
          FROM IdSet(:${TARGET_FILTER_JOIN_ALIAS}) [${TARGET_FILTER_JOIN_ALIAS}]
          CROSS JOIN [TestSchema].[ClassA] [this] ON [this].[ECInstanceId] = [${TARGET_FILTER_JOIN_ALIAS}].[id]
        `),
      );
      expect(query.bindings).to.deep.equal({ [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x1", "0x2"] } });
    });
  });

  describe("instance filter expression", () => {
    it("includes the filter expression in the resolution query", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const target: ContentTarget = {
        primaryClass: "TestSchema.ClassA",
        instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 100.0 } } },
      };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } });

      expect(imodelAccess.createQueryReader).toHaveBeenCalled();
      const call = vi.mocked(imodelAccess.createQueryReader).mock.calls[0];
      const query = call[0];
      expect(query.ecsql).to.include("[this].Area > :minArea");
      expect(query.bindings).to.deep.equal({ minArea: { type: "double", value: 100.0 } });
    });

    it("groups the instance filter before excluding hidden classes of the final target", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess();
      vi.mocked(imodelAccess.getHiddenClassesTree).mockResolvedValue([
        { fullName: "TestSchema.HiddenB", state: "hide", children: [] },
      ]);

      await resolveContentSources({
        imodelAccess,
        targets: [{ ...targetA, instanceFilter: { expression: "this.Prop = 1 OR this.Prop = 2" } }],
        config: { imodelFieldsProviders: [provider] },
      });

      const [query] = vi.mocked(imodelAccess.createQueryReader).mock.calls[0];
      expect(query.ecsql.replace(/\s+/g, " ")).toContain(
        "WHERE ([this].Prop = 1 OR [this].Prop = 2) AND ([s0].[ECClassId] IS NOT ([TestSchema].[HiddenB]))",
      );
    });

    it("replaces custom primaryClassAlias in expression", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const target: ContentTarget = {
        primaryClass: "TestSchema.ClassA",
        instanceFilter: { expression: 'x.Name = "test"', primaryClassAlias: "x" },
      };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } });

      const call = vi.mocked(imodelAccess.createQueryReader).mock.calls[0];
      const query = call[0];
      expect(query.ecsql).to.include('[this].Name = "test"');
      expect(query.ecsql).not.to.include("x.");
    });

    it("replaces bracket-quoted primaryClassAlias in expression", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const target: ContentTarget = {
        primaryClass: "TestSchema.ClassA",
        instanceFilter: { expression: '[x].Name = "test"', primaryClassAlias: "x" },
      };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } });

      const call = vi.mocked(imodelAccess.createQueryReader).mock.calls[0];
      const query = call[0];
      expect(query.ecsql).to.include('[this].Name = "test"');
      expect(query.ecsql).not.to.include("[x].");
    });

    it("passes bindings through all strategies for multi-step paths", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
        {
          sourceClassName: "TestSchema.ClassB",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelBC",
        },
        {
          sourceClassName: "TestSchema.ClassC",
          targetClassName: "TestSchema.ClassD",
          relationshipName: "TestSchema.RelCD",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const target: ContentTarget = {
        primaryClass: "TestSchema.ClassA",
        instanceFilter: {
          expression: "this.IsActive = :active",
          bindings: { active: { type: "boolean", value: true } },
        },
      };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          {
            0: "TestSchema.ClassA",
            1: "TestSchema.ConcreteRelAB",
            2: "TestSchema.ConcreteB",
            3: "TestSchema.ConcreteRelBC",
            4: "TestSchema.ConcreteC",
            5: "TestSchema.ConcreteRelCD",
            6: "TestSchema.ConcreteD",
          },
        ],
      });

      await resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } });

      // All 3 strategies should include the filter bindings in their queries
      const queries = vi.mocked(imodelAccess.createQueryReader).mock.calls.map((c) => c[0]);
      expect(queries).to.have.length(3);
      for (const query of queries) {
        expect(query.bindings).to.deep.equal({ active: { type: "boolean", value: true } });
      }
    });
  });

  describe("declared source class", () => {
    const target: ContentTarget = { primaryClass: "TestSchema.Base" };
    const createPath = (sourceClassName: EC.FullClassNameDotNotation): NonEmptyRelationshipPath => [
      { sourceClassName, targetClassName: "TestSchema.ClassB", relationshipName: "TestSchema.RelAB" },
    ];
    const pathRow = { 0: "TestSchema.Pump", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" };

    // The source resolution is expected to produce for the declaration `test_v1`/0 on `Base`.
    function createExpectedSource(props: {
      target?: ContentTarget;
      path?: NonEmptyRelationshipPath;
      targetClassNames?: EC.FullClassNameDotNotation[];
    }) {
      return {
        target: props.target ?? target,
        resolvedPrimaryClasses: ["TestSchema.Base"],
        resolvedExternalInputs: [],
        resolvedDeclarations: props.path
          ? [
              {
                providerId: "test_v1",
                declarationIndex: 0,
                paths: [{ path: props.path, targetClassNames: props.targetClassNames }],
              },
            ]
          : [],
      };
    }

    const resolvedPath = (sourceClassName: EC.FullClassNameDotNotation): NonEmptyRelationshipPath => [
      { sourceClassName, targetClassName: "TestSchema.ConcreteB", relationshipName: "TestSchema.ConcreteRelAB" },
    ];

    function createAccess(derives: Record<string, string[]>) {
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [pathRow] });
      imodelAccess.classDerivesFrom = vi.fn(async (derived: string, base: string) =>
        (derives[derived] ?? []).includes(base),
      );
      return imodelAccess;
    }

    function getPathQueries(imodelAccess: ECSqlQueryExecutor) {
      return vi.mocked(imodelAccess.createQueryReader).mock.calls.map((call) => call[0].ecsql);
    }

    it("queries from the declared source class and starts paths at it when narrower than the target", async () => {
      const imodelAccess = createAccess({ "TestSchema.Pump": ["TestSchema.Base"] });
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: createPath("TestSchema.Pump") }],
      });
      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [target],
        config: { imodelFieldsProviders: [provider] },
      });
      const queries = getPathQueries(imodelAccess);
      expect(queries).to.have.length(1);
      expect(queries[0]).to.include("FROM [TestSchema].[Pump] [this]");
      expect(source).to.deep.equal(
        createExpectedSource({ path: resolvedPath("TestSchema.Pump"), targetClassNames: ["TestSchema.Pump"] }),
      );
    });

    it("keeps the target's instance filter when querying from a narrower class", async () => {
      const imodelAccess = createAccess({ "TestSchema.Pump": ["TestSchema.Base"] });
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: createPath("TestSchema.Pump") }],
      });
      await resolveContentSources({
        imodelAccess,
        targets: [{ ...target, instanceFilter: { expression: "this.Active = 1" } }],
        config: { imodelFieldsProviders: [provider] },
      });
      const [query] = vi.mocked(imodelAccess.createQueryReader).mock.calls.map((call) => call[0]);
      expect(query.ecsql).to.include("FROM [TestSchema].[Pump] [this]");
      expect(query.ecsql).to.include("WHERE [this].Active = 1");
      expect(query.bindings).toBeUndefined();
    });

    it("keeps the target as the path source when the declared source is a base of it", async () => {
      const imodelAccess = createAccess({ "TestSchema.Base": ["TestSchema.Root"] });
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: createPath("TestSchema.Root") }],
      });
      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [target],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(getPathQueries(imodelAccess)[0]).to.include("FROM [TestSchema].[Base] [this]");
      expect(source).to.deep.equal(
        createExpectedSource({ path: resolvedPath("TestSchema.Base"), targetClassNames: ["TestSchema.Pump"] }),
      );
    });

    it("resolves nothing when the declared source is unrelated to the target", async () => {
      const imodelAccess = createAccess({});
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: createPath("TestSchema.Unrelated") }],
      });
      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [target],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(source).to.deep.equal(createExpectedSource({}));
      expect(getPathQueries(imodelAccess)).to.deep.equal([]);
    });

    it("passes the original target to a custom resolver and narrows its paths to the declared source", async () => {
      const imodelAccess = createAccess({ "TestSchema.Pump": ["TestSchema.Base"] });
      const resolve = vi.fn(async () => [
        { path: createPath("TestSchema.Base"), targetClassNames: ["TestSchema.Pump" as const] },
      ]);
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: createPath("TestSchema.Pump"), resolve }],
      });
      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [target],
        config: { imodelFieldsProviders: [provider] },
      });
      expect(resolve).toHaveBeenCalledWith({ imodelAccess, target });
      expect(source).to.deep.equal(
        createExpectedSource({
          path: [
            {
              sourceClassName: "TestSchema.Pump",
              targetClassName: "TestSchema.ClassB",
              relationshipName: "TestSchema.RelAB",
            },
          ],
          targetClassNames: ["TestSchema.Pump"],
        }),
      );
      // The custom resolver replaces the default discovery queries.
      expect(getPathQueries(imodelAccess)).to.deep.equal([]);
    });

    it.each([
      {
        returnedSource: "TestSchema.Base",
        enforcedSource: "TestSchema.Pump",
        classes: ["TestSchema.Pump", "TestSchema.SpecialPump"],
      },
      {
        returnedSource: "TestSchema.Pump",
        enforcedSource: "TestSchema.Pump",
        classes: ["TestSchema.Pump", "TestSchema.SpecialPump"],
      },
      {
        returnedSource: "TestSchema.SpecialPump",
        enforcedSource: "TestSchema.SpecialPump",
        classes: ["TestSchema.SpecialPump"],
      },
    ] as const)(
      "filters custom resolver classes against the enforced source for $returnedSource",
      async ({ returnedSource, enforcedSource, classes }) => {
        const imodelAccess = createAccess({
          "TestSchema.Pump": ["TestSchema.Base"],
          "TestSchema.SpecialPump": ["TestSchema.Base", "TestSchema.Pump"],
          "TestSchema.Wall": ["TestSchema.Base"],
        });
        const provider = createMockIModelFieldsProvider("test_v1", {
          relatedProperties: [
            {
              path: createPath("TestSchema.Pump"),
              resolve: async () => [
                {
                  path: createPath(returnedSource),
                  targetClassNames: ["TestSchema.Pump", "TestSchema.SpecialPump", "TestSchema.Wall"],
                },
              ],
            },
          ],
        });
        const [source] = await resolveContentSources({
          imodelAccess,
          targets: [target],
          config: { imodelFieldsProviders: [provider] },
        });
        expect(source).to.deep.equal(
          createExpectedSource({ path: createPath(enforcedSource), targetClassNames: [...classes] }),
        );
      },
    );

    it.each([{ classes: [] }, { classes: ["TestSchema.Wall"] }] as const)(
      "discards custom resolver paths with no applicable classes ($classes)",
      async ({ classes }) => {
        const imodelAccess = createAccess({
          "TestSchema.Pump": ["TestSchema.Base"],
          "TestSchema.Wall": ["TestSchema.Base"],
        });
        const provider = createMockIModelFieldsProvider("test_v1", {
          relatedProperties: [
            {
              path: createPath("TestSchema.Pump"),
              resolve: async () => [{ path: createPath("TestSchema.Base"), targetClassNames: [...classes] }],
            },
          ],
        });
        const [source] = await resolveContentSources({
          imodelAccess,
          targets: [target],
          config: { imodelFieldsProviders: [provider] },
        });
        expect(source).to.deep.equal(createExpectedSource({}));
      },
    );

    it("rejects a custom resolver path starting at a class unrelated to the declared source", async () => {
      const imodelAccess = createAccess({ "TestSchema.Pump": ["TestSchema.Base"] });
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [
          {
            path: createPath("TestSchema.Pump"),
            resolve: async () => [{ path: createPath("TestSchema.Valve"), targetClassNames: ["TestSchema.Valve"] }],
          },
        ],
      });

      await expect(
        resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow(/unrelated to the declared source class "TestSchema.Pump"/);
    });

    it("rejects a declaration without path steps", async () => {
      const imodelAccess = createAccess({});
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: [] as unknown as NonEmptyRelationshipPath }],
      });

      await expect(
        resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow('Provider "test_v1" contributed related properties declaration 0 without path steps.');
    });

    it("rejects a custom resolver path without steps", async () => {
      const imodelAccess = createAccess({});
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [
          {
            path: createPath("TestSchema.Base"),
            resolve: async () => [
              { path: [] as unknown as NonEmptyRelationshipPath, targetClassNames: ["TestSchema.Base" as const] },
            ],
          },
        ],
      });

      await expect(
        resolveContentSources({ imodelAccess, targets: [target], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow("A custom resolver returned a path without steps.");
    });
  });

  describe("multiple targets", () => {
    it("resolves each target independently", async () => {
      // A declaration only applies to targets within its source class, so each target gets its own.
      const provider = createMockIModelFieldsProvider("test_v1", ({ target }) => ({
        relatedProperties: [
          {
            path: [
              {
                sourceClassName: target.primaryClass,
                targetClassName: "TestSchema.ClassB",
                relationshipName: "TestSchema.RelAB",
              },
            ],
          },
        ],
      }));
      const target1: ContentTarget = { primaryClass: "TestSchema.ClassA" };
      const target2: ContentTarget = { primaryClass: "TestSchema.ClassD" };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [target1, target2],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result.map((r) => ({ target: r.target, declarationCount: r.resolvedDeclarations.length }))).to.deep.equal([
        { target: target1, declarationCount: 1 },
        { target: target2, declarationCount: 1 },
      ]);
    });

    it("calls provider getContribution once per target", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const targets: ContentTarget[] = [{ primaryClass: "TestSchema.ClassA" }, { primaryClass: "TestSchema.ClassB" }];
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteB" },
        ],
      });

      await resolveContentSources({ imodelAccess, targets, config: { imodelFieldsProviders: [provider] } });

      expect(provider.getContribution).toHaveBeenCalledTimes(2);
    });
  });

  describe("targets of sibling classes", () => {
    // `Base` <- `Mid` <- `ClassA` <- `ConcreteA`,
    //           `Mid` <- `ClassB`,
    // `Base` <- `Other`
    const baseClasses = {
      "TestSchema.Mid": "TestSchema.Base",
      "TestSchema.ClassA": "TestSchema.Mid",
      "TestSchema.ConcreteA": "TestSchema.ClassA",
      "TestSchema.ClassB": "TestSchema.Mid",
      "TestSchema.Other": "TestSchema.Base",
    };
    const createProvider = (targetClassNames: EC.FullClassNameDotNotation[]) =>
      createMockIModelFieldsProvider("test_v1", ({ target }) => ({
        relatedProperties: targetClassNames.map((targetClassName) => ({
          path: [{ sourceClassName: target.primaryClass, targetClassName, relationshipName: "TestSchema.RelAB" }],
        })),
      }));
    const createIModelAccess = (routeRows: (ecsql: string) => ECSqlQueryRow[]) => ({
      createQueryReader: vi.fn((query: ECSqlQueryDef) =>
        (async function* () {
          yield* routeRows(query.ecsql);
        })(),
      ),
      getSchema: createMockGetSchema({}, baseClasses),
      classDerivesFrom: vi.fn(async () => false),
      getHiddenClassesTree: vi.fn(async () => []),
    });
    const getPathQueries = (imodelAccess: ECSqlQueryExecutor) =>
      vi
        .mocked(imodelAccess.createQueryReader)
        .mock.calls.map(([query]) => query)
        .filter((query) => query.ecsql.includes("[r0]"));

    it("resolves paths with one query from their nearest common base class and splits them by target", async () => {
      const imodelAccess = createIModelAccess((ecsql) =>
        ecsql.includes("[r0]")
          ? [
              { 0: "TestSchema.ConcreteA,TestSchema.ClassB", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.Target" },
              { 0: "TestSchema.ClassB", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.Target2" },
            ]
          : [],
      );

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }, { primaryClass: "TestSchema.ClassB" }],
        config: { imodelFieldsProviders: [createProvider(["TestSchema.Target"])] },
      });

      const pathQueries = getPathQueries(imodelAccess);
      expect(pathQueries).to.have.length(1);
      expect(pathQueries[0].ecsql).to.include("FROM [TestSchema].[Mid] [this]");
      expect(pathQueries[0].ecsql).to.include(
        "WHERE [this].[ECClassId] IS ([TestSchema].[ClassA], [TestSchema].[ClassB])",
      );
      const step = (sourceClassName: string, targetClassName: string) => ({
        sourceClassName,
        relationshipName: "TestSchema.ConcreteRelAB",
        targetClassName,
      });
      expect(result.map((source) => source.resolvedDeclarations)).to.deep.equal([
        [
          {
            providerId: "test_v1",
            declarationIndex: 0,
            paths: [
              { path: [step("TestSchema.ClassA", "TestSchema.Target")], targetClassNames: ["TestSchema.ConcreteA"] },
            ],
          },
        ],
        [
          {
            providerId: "test_v1",
            declarationIndex: 0,
            paths: [
              { path: [step("TestSchema.ClassB", "TestSchema.Target")], targetClassNames: ["TestSchema.ClassB"] },
              { path: [step("TestSchema.ClassB", "TestSchema.Target2")], targetClassNames: ["TestSchema.ClassB"] },
            ],
          },
        ],
      ]);
    });

    it("queries a path from the target's class when other targets don't request it", async () => {
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [
          {
            path: [
              {
                sourceClassName: "TestSchema.ClassA",
                targetClassName: "TestSchema.Target",
                relationshipName: "TestSchema.RelAB",
              },
            ],
          },
        ],
      });
      const imodelAccess = createIModelAccess(() => []);

      await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }, { primaryClass: "TestSchema.ClassB" }],
        config: { imodelFieldsProviders: [provider] },
      });

      const pathQueries = getPathQueries(imodelAccess);
      expect(pathQueries).to.have.length(1);
      expect(pathQueries[0].ecsql).to.include("FROM [TestSchema].[ClassA] [this]");
      expect(pathQueries[0].ecsql).not.to.include("[ECClassId] IS (");
    });

    it.each<[string, ContentTarget[]]>([
      ["related classes", [{ primaryClass: "TestSchema.Mid" }, { primaryClass: "TestSchema.ClassA" }]],
      [
        "the same class",
        [
          { primaryClass: "TestSchema.ClassA", instanceIds: ["0x1"] },
          { primaryClass: "TestSchema.ClassA", instanceIds: ["0x2"] },
        ],
      ],
      [
        "classes with instance filters",
        [
          { primaryClass: "TestSchema.ClassA", instanceFilter: { expression: "this.Prop = 1" } },
          { primaryClass: "TestSchema.ClassB", instanceFilter: { expression: "this.Prop = 1" } },
        ],
      ],
      ["non-entity classes", [{ primaryClass: "TestSchema.RelX" }, { primaryClass: "TestSchema.RelY" }]],
    ])("resolves targets of %s separately", async (_, targets) => {
      const imodelAccess = createIModelAccess(() => []);

      await resolveContentSources({
        imodelAccess,
        targets,
        config: { imodelFieldsProviders: [createProvider(["TestSchema.Target"])] },
      });

      const pathQueries = getPathQueries(imodelAccess);
      expect(pathQueries).to.have.length(2);
      pathQueries.forEach((query) => expect(query.ecsql).not.to.include("[ECClassId] IS ("));
    });

    it("merges only instance IDs that belong to the target of their class", async () => {
      const imodelAccess = createIModelAccess((ecsql) =>
        ecsql.includes("[r0]")
          ? []
          : [
              // The `ClassA` target requested `0x1`, and it's a `ClassA` instance
              { 0: "0x1", 1: "TestSchema.ConcreteA" },
              // The `ClassA` target requested `0x2`, but it's a `ClassB` instance, so the target doesn't get it
              { 0: "0x2", 1: "TestSchema.ClassB" },
              // The `ClassB` target requested `0x3`, and it's a `ClassB` instance
              { 0: "0x3", 1: "TestSchema.ClassB" },
              // The `ClassB` target requested `0x4`, but it's an `Other` instance, so the target doesn't get it
              { 0: "0x4", 1: "TestSchema.Other" },
            ],
      );

      await resolveContentSources({
        imodelAccess,
        targets: [
          { primaryClass: "TestSchema.ClassA", instanceIds: ["0x1", "0x2"] },
          { primaryClass: "TestSchema.ClassB", instanceIds: ["0x3", "0x4"] },
        ],
        config: { imodelFieldsProviders: [createProvider(["TestSchema.Target", "TestSchema.Target2"])] },
      });

      const pathQueries = getPathQueries(imodelAccess);
      expect(pathQueries).to.have.length(2);
      pathQueries.forEach((query) => {
        expect(query.ecsql).to.include("[TestSchema].[Mid] [this]");
        expect(query.ecsql).to.include("[this].[ECClassId] IS ([TestSchema].[ClassA], [TestSchema].[ClassB])");
        expect(query.bindings).to.deep.equal({ [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x1", "0x3"] } });
      });
    });

    it("doesn't merge queries when an instance of another target's class has a requested ID", async () => {
      const imodelAccess = createIModelAccess((ecsql) =>
        ecsql.includes("[r0]")
          ? []
          : [
              // The `ClassA` target requested `0x1`, and it's a `ClassA` instance
              { 0: "0x1", 1: "TestSchema.ClassA" },
              // A `ClassB` instance also has `0x1`. The `ClassB` target didn't request it, but a merged query
              // would match it by its ID.
              { 0: "0x1", 1: "TestSchema.ClassB" },
              // The `ClassB` target requested `0x2`, and it's a `ClassB` instance
              { 0: "0x2", 1: "TestSchema.ClassB" },
            ],
      );

      await resolveContentSources({
        imodelAccess,
        targets: [
          { primaryClass: "TestSchema.ClassA", instanceIds: ["0x1"] },
          { primaryClass: "TestSchema.ClassB", instanceIds: ["0x2"] },
        ],
        config: { imodelFieldsProviders: [createProvider(["TestSchema.Target"])] },
      });

      const pathQueries = getPathQueries(imodelAccess);
      expect(pathQueries).to.have.length(2);
      const getBindings = (className: string) =>
        pathQueries.find((query) => query.ecsql.includes(`[TestSchema].[${className}] [this]`))?.bindings;
      expect(getBindings("ClassA")).to.deep.equal({ [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x1"] } });
      expect(getBindings("ClassB")).to.deep.equal({ [TARGET_FILTER_JOIN_ALIAS]: { type: "idset", value: ["0x2"] } });
    });
  });

  describe("multiple declarations", () => {
    it("resolves multiple declarations from one provider with correct declarationIndex", async () => {
      const pathA: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const pathB: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelAC",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: pathA }, { path: pathB }],
      });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [
          { 0: "TestSchema.ClassA", 1: "TestSchema.ConcreteRelAB", 2: "TestSchema.ConcreteTarget" },
        ],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedDeclarations.map((d) => d.declarationIndex)).to.deep.equal([0, 1]);
    });

    it("omits declarations with empty results but keeps those with results", async () => {
      const pathA: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const pathB: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassC",
          relationshipName: "TestSchema.RelAC",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [{ path: pathA }, { path: pathB }],
      });
      let callCount = 0;
      const imodelAccess: ECSqlQueryExecutor & ECSchemaProvider = {
        createQueryReader: vi.fn((_query: ECSqlQueryDef) => {
          callCount++;
          // First declaration gets no results, second gets results
          const rows =
            callCount <= 1 ? [] : [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelAC", 2: "TestSchema.ConcreteC" }];
          return (async function* () {
            for (const row of rows) {
              yield row;
            }
          })();
        }),
        getSchema: createMockGetSchema(),
        classDerivesFrom: vi.fn(async () => false),
        getHiddenClassesTree: vi.fn(async () => []),
      };

      const result = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedDeclarations.map((d) => d.declarationIndex)).to.deep.equal([1]);
    });
  });

  describe("primary class enumeration", () => {
    const provider = createMockIModelFieldsProvider("test_v1", {
      relatedProperties: [
        {
          path: [
            {
              sourceClassName: "TestSchema.ClassA",
              targetClassName: "TestSchema.ClassB",
              relationshipName: "TestSchema.RelAB",
            },
          ],
        },
      ],
    });

    it("skips the scan and returns the primary class for a leaf class", async () => {
      const imodelAccess = createMockIModelAccess();

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal(["TestSchema.ClassA"]);
      // Only the path-resolution query runs — no primary-enumeration scan for a leaf class.
      const queries = vi.mocked(imodelAccess.createQueryReader).mock.calls.map((c) => c[0].ecsql);
      expect(queries.some((ecsql) => isPrimaryEnumerationQuery(ecsql))).to.equal(false);
    });

    it("normalizes the primary class name for a leaf class", async () => {
      const imodelAccess = createMockIModelAccess();

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal(["TestSchema.ClassA"]);
    });

    it("enumerates concrete primary classes for a polymorphic base", async () => {
      const imodelAccess = createMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.Door", "TestSchema.Window", "TestSchema.Ladder"] },
        primaryClassScanResults: [{ 0: "TestSchema.Door" }, { 0: "TestSchema.Window" }],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal(["TestSchema.Door", "TestSchema.Window"]);
    });

    it("de-duplicates and sorts enumerated classes", async () => {
      const imodelAccess = createMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.Door"] },
        primaryClassScanResults: [{ 0: "TestSchema.Window" }, { 0: "TestSchema.Door" }, { 0: "TestSchema.Window" }],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal(["TestSchema.Door", "TestSchema.Window"]);
    });

    it("returns an empty list for a polymorphic base with no instances in scope", async () => {
      const imodelAccess = createMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.Door"] },
        primaryClassScanResults: [],
      });

      const result = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: "TestSchema.ClassA" }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal([]);
    });

    it("honors instanceFilter in the enumeration query", async () => {
      const imodelAccess = createMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.Door"] },
        primaryClassScanResults: [{ 0: "TestSchema.Door" }],
      });

      await resolveContentSources({
        imodelAccess,
        targets: [
          {
            primaryClass: "TestSchema.ClassA",
            instanceFilter: {
              expression: "this.Area > :minArea",
              bindings: { minArea: { type: "double", value: 100.0 } },
            },
          },
        ],
        config: { imodelFieldsProviders: [provider] },
      });

      const scanQuery = vi
        .mocked(imodelAccess.createQueryReader)
        .mock.calls.map((c) => c[0])
        .find((q) => isPrimaryEnumerationQuery(q.ecsql));
      expect(scanQuery).to.not.equal(undefined);
      expect(scanQuery!.ecsql).to.include("[this].Area > :minArea");
      expect(scanQuery!.bindings).to.deep.equal({ minArea: { type: "double", value: 100.0 } });
    });

    it("returns an empty list when no fields providers are configured", async () => {
      const result = await resolveContentSources({
        imodelAccess: createMockIModelAccess({ derivedClasses: { "TestSchema.ClassA": ["TestSchema.Door"] } }),
        targets: [{ primaryClass: "TestSchema.ClassA" }],
      });

      expect(result[0].resolvedPrimaryClasses).to.deep.equal([]);
    });
  });

  describe("nested contribution expansion (applyRecursively)", () => {
    const aToB: RelationshipPath[number] = {
      sourceClassName: "TestSchema.ClassA",
      targetClassName: "TestSchema.ClassB",
      relationshipName: "TestSchema.RelAB",
    };
    const aToC: RelationshipPath[number] = {
      sourceClassName: "TestSchema.ClassA",
      targetClassName: "TestSchema.ClassC",
      relationshipName: "TestSchema.RelAC",
    };
    const bToC: RelationshipPath[number] = {
      sourceClassName: "TestSchema.ClassB",
      targetClassName: "TestSchema.ClassC",
      relationshipName: "TestSchema.RelBC",
    };
    const bToD: RelationshipPath[number] = {
      sourceClassName: "TestSchema.ClassB",
      targetClassName: "TestSchema.ClassD",
      relationshipName: "TestSchema.RelBD",
    };
    const cToD: RelationshipPath[number] = {
      sourceClassName: "TestSchema.ClassC",
      targetClassName: "TestSchema.ClassD",
      relationshipName: "TestSchema.RelCD",
    };

    it("does not seed nested expansion for deferred declarations", async () => {
      const baseProvider: IModelFieldsProvider = {
        id: "base_v1",
        getContribution: async ({ target }) =>
          target.primaryClass === "TestSchema.ClassA"
            ? { relatedProperties: [{ path: [aToB], loading: "deferred" }] }
            : undefined,
      };
      const nestedSpy = vi.fn(async ({ target }: { target: ContentTarget }) =>
        target.primaryClass === "TestSchema.ClassB"
          ? { relatedProperties: [{ path: [bToC] as NonEmptyRelationshipPath }] }
          : undefined,
      );
      const nestedProvider: IModelFieldsProvider = {
        id: "nested_v1",
        applyRecursively: true,
        getContribution: nestedSpy,
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({ 1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]] }),
      });

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [baseProvider, nestedProvider] },
      });

      expect(source.resolvedDeclarations).toHaveLength(1);
      expect(nestedSpy).toHaveBeenCalledTimes(1);
      expect(nestedSpy).toHaveBeenCalledWith(expect.objectContaining({ target: targetA }));
    });

    // Builds a single mock query row: column 0 is the (concrete, `GROUP_CONCAT`-aggregated) near-end
    // class, followed by one [relationshipClassName, targetClassName] pair per path step.
    function row(nearEndClass: string, ...stepClassNames: EC.FullClassNameDotNotation[]): ECSqlQueryRow {
      const result: ECSqlQueryRow = { 0: nearEndClass };
      stepClassNames.forEach((className, i) => {
        result[i + 1] = className;
      });
      return result;
    }

    // Counts path steps referenced by a query's ECSQL by probing for `[s0]`, `[s1]`, ... column
    // aliases (see `resolveDeclarationPaths`'s `joinPath` construction) — reliable across every
    // racing strategy since all of them project one column pair per step regardless of JOIN shape.
    function countSteps(ecsql: string): number {
      let n = 0;
      while (ecsql.includes(`[s${n}]`)) {
        n++;
      }
      return n;
    }

    // Routes a query to its rows purely by how many path steps it references and in which order they are queried
    // Each entry in `rowsByStepCount` is a queue of rows for a given step count; the function returns the next available row for the queried step count.
    function routeByStepCount(rowsByStepCount: Record<number, ECSqlQueryRow[][]>) {
      const invocations = new Map<number, number>();
      return (ecsql: string) => {
        const steps = countSteps(ecsql);
        if (!(steps in rowsByStepCount)) {
          throw new Error(`No ECSQL rows are setup for paths with ${steps} steps.`);
        }
        const rows = rowsByStepCount[steps];
        // up to 3 ecsql queries can be run for a particular paths. That depends on the number of steps in the path.
        // wait for all 3 to happen before moving to the next result setup for this step count.
        const stepInvocations = invocations.get(steps) ?? Math.min(steps, 3);
        if (stepInvocations === 0) {
          rows.shift();
          invocations.delete(steps);
        } else {
          invocations.set(steps, stepInvocations - 1);
        }
        if (rows.length === 0) {
          throw new Error(`No more ECSQL rows are available for paths with ${steps} steps.`);
        }
        return rows[0];
      };
    }

    it.each([false, true])(
      "applies a nested contribution with a property-less relationship category=%s",
      async (includeRelationshipCategory) => {
        const providerA = createMockIModelFieldsProvider("providerA_v1", {
          relatedProperties: [
            {
              path: [aToB],
              properties: [
                {
                  stepIndex: 0,
                  target: { select: "all" },
                  ...(includeRelationshipCategory ? { relationship: { select: "none" } } : undefined),
                },
              ],
            },
          ],
        });
        const providerB: IModelFieldsProvider = {
          id: "providerB_v1",
          applyRecursively: true,
          async getContribution({ target }) {
            return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
          },
        };
        const imodelAccess = createRoutedIModelAccess({
          routeRows: routeByStepCount({
            1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]],
            2: [
              [
                row(
                  "TestSchema.ClassA",
                  "TestSchema.RelAB",
                  "TestSchema.ClassB",
                  "TestSchema.RelBC",
                  "TestSchema.ClassC",
                ),
              ],
            ],
          }),
        });

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, providerB] },
        });

        expect(result.resolvedDeclarations).to.deep.equal([
          {
            providerId: "providerA_v1",
            declarationIndex: 0,
            paths: [{ path: [aToB], targetClassNames: ["TestSchema.ClassA"] }],
          },
          {
            providerId: "providerB_v1",
            declarationIndex: 0,
            paths: [{ path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] }],
            nested: {
              anchorClassName: "TestSchema.ClassB",
              prefixStepCount: 1,
              categoryContext: [
                ...(includeRelationshipCategory
                  ? [{ stepIndex: 0, kind: "relationshipClass", relationshipMeaning: "relatedInstance" }]
                  : []),
                { stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" },
              ],
            },
          },
        ]);
      },
    );

    it.each([
      { name: "all", relationship: { select: "all" } },
      { name: "none", relationship: { select: "none" } },
      { name: "omitted", relationship: undefined },
    ] as const)("inherits unique category anchors with relationship selection=$name", async ({ relationship }) => {
      const properties: NonNullable<RelatedPropertiesDeclaration["properties"]> = [
        { stepIndex: 0, relationship },
        { stepIndex: 1, target: { select: { exclude: ["Name"] } } },
        { stepIndex: 0, relationship },
        { stepIndex: 1, target: { select: { include: ["Name"] } } },
      ];
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB, bToC], properties }],
      });
      const providerC: IModelFieldsProvider = {
        id: "providerC_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassC" ? { relatedProperties: [{ path: [cToD] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerC] },
      });

      expect(result.resolvedDeclarations.filter((group) => group.nested).map((group) => group.nested)).to.deep.equal([
        {
          anchorClassName: "TestSchema.ClassC",
          prefixStepCount: 2,
          categoryContext: [
            ...(relationship
              ? [{ stepIndex: 0, kind: "relationshipClass", relationshipMeaning: "relatedInstance" }]
              : []),
            { stepIndex: 1, kind: "targetClass", relationshipMeaning: "relatedInstance" },
          ],
        },
      ]);
    });

    it("does not apply an opted-out provider's contribution on a resolved anchor", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        // `applyRecursively` intentionally omitted — defaults to opted out.
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({ 1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]] }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      expect(result.resolvedDeclarations).to.deep.equal([
        {
          providerId: "providerA_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB], targetClassNames: ["TestSchema.ClassA"] }],
        },
      ]);
    });

    it('derives nested anchors from `select: "all"` and `exclude` steps, but not `include` steps', async () => {
      const declaration: RelatedPropertiesDeclaration = {
        path: [aToB, bToC, cToD],
        properties: [
          { stepIndex: 0, target: { select: "all" } },
          { stepIndex: 1, target: { select: { exclude: ["Description"] } } },
          { stepIndex: 2, target: { select: { include: ["Name"] } } },
        ],
      };
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [declaration] });
      const anchorsSeen: string[] = [];
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          anchorsSeen.push(target.primaryClass);
          // Contributes nothing further — this test only cares which anchors it gets invoked for.
          return undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      // Invoked for the base target (A), the "all" anchor (B), and the "exclude" anchor (C) — never
      // for D, whose step selects only a narrower property subset.
      expect(anchorsSeen).to.deep.equal(["TestSchema.ClassA", "TestSchema.ClassB", "TestSchema.ClassC"]);
    });

    it('skips a `select: "all"` property spec whose step index is out of the resolved path\'s bounds', async () => {
      const declaration: RelatedPropertiesDeclaration = {
        path: [aToB],
        properties: [
          { stepIndex: 0, target: { select: "all" } },
          // the path has a single step, so index 5 can never anchor — expansion must
          // skip it without failing.
          { stepIndex: 5, target: { select: "all" } },
        ],
      };
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [declaration] });
      const anchorsSeen: string[] = [];
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          anchorsSeen.push(target.primaryClass);
          return undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({ 1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]] }),
      });

      await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      // The in-range spec anchors B; the out-of-bounds spec contributes no anchor.
      expect(anchorsSeen).to.deep.equal(["TestSchema.ClassA", "TestSchema.ClassB"]);
    });

    it("terminates expansion when a nested declaration's full path resolves to no instances", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      // The 1-step base path resolves, but the 2-step nested full path matches no instances.
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]],
          2: [[]],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      // Only the base group remains — the empty nested resolution produces no group and enqueues nothing.
      expect(result.resolvedDeclarations).to.deep.equal([
        {
          providerId: "providerA_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB], targetClassNames: ["TestSchema.ClassA"] }],
        },
      ]);
    });

    it("expands nested contributions recursively across multiple levels", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      const providerC: IModelFieldsProvider = {
        id: "providerC_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassC" ? { relatedProperties: [{ path: [cToD] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB, providerC] },
      });

      const nestedGroups = result.resolvedDeclarations.filter((g) => g.nested);
      expect(nestedGroups).to.deep.equal([
        {
          providerId: "providerB_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassB",
            prefixStepCount: 1,
            categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
        {
          providerId: "providerC_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB, bToC, cToD], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassC",
            prefixStepCount: 2,
            categoryContext: [
              { stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" },
              { stepIndex: 1, kind: "targetClass", relationshipMeaning: "relatedInstance" },
            ],
          },
        },
      ]);
    });

    it("applies a nested provider at most once per (provider, anchor class) branch, even for a data-driven cycle", async () => {
      const xToX: RelationshipPath[number] = {
        sourceClassName: "TestSchema.ClassX",
        targetClassName: "TestSchema.ClassX",
        relationshipName: "TestSchema.RelXX",
      };
      const targetX: ContentTarget = { primaryClass: "TestSchema.ClassX" };
      const provider: IModelFieldsProvider = {
        id: "providerX_v1",
        applyRecursively: true,
        getContribution: vi.fn(async () => ({
          relatedProperties: [{ path: [xToX] satisfies NonEmptyRelationshipPath }],
        })),
      };
      // Every query — regardless of how many steps it joins — resolves to the same self-referencing
      // class, so an unguarded implementation would recurse forever; only the cycle guard stops it.
      const imodelAccess = createRoutedIModelAccess({
        routeRows: (ecsql) => {
          const steps = countSteps(ecsql);
          const cells: ECSqlQueryRow = { 0: "TestSchema.ClassX" };
          for (let i = 0; i < steps; i++) {
            cells[1 + i * 2] = "TestSchema.RelXX";
            cells[2 + i * 2] = "TestSchema.ClassX";
          }
          return [cells];
        },
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetX],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(result.resolvedDeclarations).to.deep.equal([
        {
          providerId: "providerX_v1",
          declarationIndex: 0,
          paths: [{ path: [xToX], targetClassNames: ["TestSchema.ClassX"] }],
        },
        {
          providerId: "providerX_v1",
          declarationIndex: 0,
          paths: [{ path: [xToX, xToX], targetClassNames: ["TestSchema.ClassX"] }],
          nested: {
            anchorClassName: "TestSchema.ClassX",
            prefixStepCount: 1,
            categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
      ]);
    });

    it("still anchors nested expansion using paths produced by a custom `resolve` declaration", async () => {
      const customResolve = vi.fn(async (): Promise<ResolvedPath[]> => [
        { path: [aToB], targetClassNames: ["TestSchema.ClassA"] },
      ]);
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB], resolve: customResolve }],
      });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      expect(customResolve).toHaveBeenCalledOnce();
      const nested = result.resolvedDeclarations.find((g) => g.nested);
      expect(nested).to.deep.equal({
        providerId: "providerB_v1",
        declarationIndex: 0,
        paths: [{ path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] }],
        nested: {
          anchorClassName: "TestSchema.ClassB",
          prefixStepCount: 1,
          categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
        },
      });
    });

    describe("declarations scoped to a class other than the anchor", () => {
      const narrowBToC: RelationshipPath[number] = { ...bToC, sourceClassName: "TestSchema.NarrowB" };
      const unrelatedBToC: RelationshipPath[number] = { ...bToC, sourceClassName: "TestSchema.Unrelated" };

      async function resolveNested(declaredPath: NonEmptyRelationshipPath) {
        const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
        const providerB: IModelFieldsProvider = {
          id: "providerB_v1",
          applyRecursively: true,
          async getContribution({ target }) {
            return target.primaryClass === "TestSchema.ClassB"
              ? { relatedProperties: [{ path: declaredPath }] }
              : undefined;
          },
        };
        const imodelAccess = createRoutedIModelAccess({
          classDerivesFrom: async (derived, base) => derived === "TestSchema.NarrowB" && base === "TestSchema.ClassB",
          routeRows: routeByStepCount({
            // The related instance's concrete class is `NarrowB`, for both the parent and the nested path.
            1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.NarrowB")]],
            2: [
              [
                row(
                  "TestSchema.ClassA",
                  "TestSchema.RelAB",
                  "TestSchema.NarrowB",
                  "TestSchema.RelBC",
                  "TestSchema.ClassC",
                ),
              ],
            ],
          }),
        });
        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, providerB] },
        });
        return result.resolvedDeclarations.find((g) => g.nested);
      }

      it("expands a declaration scoped to a class narrower than the anchor", async () => {
        const nested = await resolveNested([narrowBToC]);
        expect(nested?.paths).to.deep.equal([
          {
            path: [
              { ...aToB, relationshipName: "TestSchema.RelAB", targetClassName: "TestSchema.NarrowB" },
              { ...bToC, sourceClassName: "TestSchema.NarrowB" },
            ],
            targetClassNames: ["TestSchema.ClassA"],
          },
        ]);
      });

      it("skips a declaration scoped to a class unrelated to the anchor", async () => {
        expect(await resolveNested([unrelatedBToC])).toBeUndefined();
      });

      it("rejects a nested declaration without path steps", async () => {
        const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
        const providerB: IModelFieldsProvider = {
          id: "providerB_v1",
          applyRecursively: true,
          async getContribution({ target }) {
            return target.primaryClass === "TestSchema.ClassB"
              ? { relatedProperties: [{ path: [] as unknown as NonEmptyRelationshipPath }] }
              : undefined;
          },
        };
        const imodelAccess = createRoutedIModelAccess({
          routeRows: routeByStepCount({ 1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]] }),
        });

        await expect(
          resolveContentSources({
            imodelAccess,
            targets: [targetA],
            config: { imodelFieldsProviders: [providerA, providerB] },
          }),
        ).rejects.toThrow('Provider "providerB_v1" contributed related properties declaration 0 without path steps.');
      });
    });

    it("anchors nested expansion to same class reached by different paths", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToC] }, { path: [aToB, bToC] }],
      });
      const providerC: IModelFieldsProvider = {
        id: "providerC_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          if (target.primaryClass !== "TestSchema.ClassC") {
            return undefined;
          }
          return { relatedProperties: [{ path: [cToD] }] };
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [[row("TestSchema.ClassA", "TestSchema.RelAC", "TestSchema.ClassC")]],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerC] },
      });

      const nestedGroups = result.resolvedDeclarations.filter((g) => g.nested);
      expect(nestedGroups).to.deep.equal([
        {
          providerId: "providerC_v1",
          declarationIndex: 0,
          paths: [{ path: [aToC, cToD], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassC",
            prefixStepCount: 1,
            categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
        {
          providerId: "providerC_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB, bToC, cToD], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassC",
            prefixStepCount: 2,
            categoryContext: [{ stepIndex: 1, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
      ]);
    });

    it("skips a nested declaration with a custom `resolve` callback, applying only its non-custom siblings", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
      const customResolve = vi.fn(async (): Promise<ResolvedPath[]> => [
        { path: [bToC], targetClassNames: ["TestSchema.ClassA"] },
      ]);
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          if (target.primaryClass !== "TestSchema.ClassB") {
            return undefined;
          }
          return { relatedProperties: [{ path: [bToC], resolve: customResolve }, { path: [bToD] }] };
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      expect(customResolve).not.toHaveBeenCalled();
      const nestedGroups = result.resolvedDeclarations.filter((g) => g.nested);
      // The custom-`resolve` declaration (index 0) is skipped entirely as a nested suffix; only its
      // non-custom sibling (index 1) is applied — and it keeps its original index (skip-in-place).
      expect(nestedGroups).to.deep.equal([
        {
          providerId: "providerB_v1",
          declarationIndex: 1,
          paths: [{ path: [aToB, bToD], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassB",
            prefixStepCount: 1,
            categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
      ]);
    });

    it("memoizes a nested provider's contribution per anchor class, de-duplicating across parent branches that land on it", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB] }, { path: [aToB] }],
      });
      let callCount = 0;
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          if (target.primaryClass !== "TestSchema.ClassB") {
            return undefined;
          }
          callCount++;
          return { relatedProperties: [{ path: [bToC] }] };
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [
            [row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")],
            [row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")],
          ],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      expect(callCount).to.equal(1);
      const nestedGroups = result.resolvedDeclarations.filter((g) => g.nested);
      expect(nestedGroups).to.deep.equal([
        {
          providerId: "providerB_v1",
          declarationIndex: 0,
          paths: [{ path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] }],
          nested: {
            anchorClassName: "TestSchema.ClassB",
            prefixStepCount: 1,
            categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          },
        },
      ]);
    });

    it.each([
      {
        name: "keeps separate nested groups for related and same instance ancestors",
        meanings: ["relatedInstance", "sameInstance"],
        expectedContexts: [
          [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
          [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "sameInstance" }],
        ],
      },
      {
        name: "keeps separate nested groups for same and related instance ancestors",
        meanings: ["sameInstance", "relatedInstance"],
        expectedContexts: [
          [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "sameInstance" }],
          [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
        ],
      },
      {
        name: "merges nested groups of ancestors with implicit and explicit related instance meanings",
        meanings: [undefined, "relatedInstance"],
        expectedContexts: [[{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }]],
      },
    ] as const)("$name", async ({ meanings, expectedContexts }) => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: meanings.map((relationshipMeaning) => ({
          path: [aToB],
          ...(relationshipMeaning ? { relationshipMeaning } : undefined),
        })),
      });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [
            [row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")],
            [row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")],
          ],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      const nestedGroups = result.resolvedDeclarations.filter((group) => group.nested);
      expect(nestedGroups.map((group) => group.nested?.categoryContext)).to.deep.equal(expectedContexts);
      for (const group of nestedGroups) {
        expect(group.paths).to.deep.equal([{ path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] }]);
      }
    });

    it("merges nested groups of ancestors that only differ in an inner step's meaning", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: (["relatedInstance", "sameInstance"] as const).map((relationshipMeaning) => ({
          path: [aToB, bToC],
          properties: [
            { stepIndex: 0, target: { select: "none" } },
            { stepIndex: 1, target: { select: "all" }, relationshipMeaning },
          ],
        })),
      });
      const providerC: IModelFieldsProvider = {
        id: "providerC_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassC" ? { relatedProperties: [{ path: [cToD] }] } : undefined;
        },
      };
      const abc = row(
        "TestSchema.ClassA",
        "TestSchema.RelAB",
        "TestSchema.ClassB",
        "TestSchema.RelBC",
        "TestSchema.ClassC",
      );
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          2: [[abc], [abc]],
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerC] },
      });

      const nestedGroups = result.resolvedDeclarations.filter((group) => group.nested);
      expect(nestedGroups.map((group) => [group.nested?.categoryContext, group.paths])).to.deep.equal([
        [
          [
            { stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" },
            { stepIndex: 1, kind: "targetClass", relationshipMeaning: "relatedInstance" },
          ],
          [{ path: [aToB, bToC, cToD], targetClassNames: ["TestSchema.ClassA"] }],
        ],
      ]);
    });

    it("computes the nested group's effective cardinality hint by combining the parent and nested hints", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB], cardinalityHint: "many" }],
      });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToC] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          1: [[row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")]],
          2: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      const nested = result.resolvedDeclarations.find((g) => g.nested);
      expect(nested?.nested?.effectiveCardinalityHint).to.equal("many");
    });

    it("computes the effective cardinality hint for mixed and matching hint combinations", async () => {
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB], cardinalityHint: "one" }],
      });
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          return target.primaryClass === "TestSchema.ClassB"
            ? {
                relatedProperties: [
                  { path: [bToC], cardinalityHint: "many" },
                  { path: [bToD] },
                  { path: [bToC], cardinalityHint: "one" },
                ],
              }
            : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: (ecsql: string) => {
          if (ecsql.includes("RelBD")) {
            return [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBD",
                "TestSchema.ClassD",
              ),
            ];
          }
          if (ecsql.includes("RelBC")) {
            return [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
              ),
            ];
          }
          return [row("TestSchema.ClassA", "TestSchema.RelAB", "TestSchema.ClassB")];
        },
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      const nestedGroups = result.resolvedDeclarations.filter((g) => g.nested);
      // Parent "one" + nested "many" → "many"; parent "one" + nested without a hint → undefined (the
      // unhinted segment may be schema-many, so no 1:1 promise can be made — consumers fall back to
      // schema inspection); parent "one" + nested "one" → "one".
      expect(nestedGroups.map((g) => g.nested?.effectiveCardinalityHint)).to.deep.equal(["many", undefined, "one"]);
    });

    it("anchors a custom `resolve` declaration's nested expansion at each resolved path's own final step", async () => {
      // The custom resolver returns a 2-step concrete path for a 1-step declared path — anchors must
      // derive from the resolved path's final step (ClassC), not the declared path's length (ClassB).
      const customResolve = vi.fn(async (): Promise<ResolvedPath[]> => [
        { path: [aToB, bToC], targetClassNames: ["TestSchema.ClassA"] },
      ]);
      const providerA = createMockIModelFieldsProvider("providerA_v1", {
        relatedProperties: [{ path: [aToB], resolve: customResolve }],
      });
      const anchorsSeen: string[] = [];
      const providerB: IModelFieldsProvider = {
        id: "providerB_v1",
        applyRecursively: true,
        async getContribution({ target }) {
          anchorsSeen.push(target.primaryClass);
          return target.primaryClass === "TestSchema.ClassC" ? { relatedProperties: [{ path: [cToD] }] } : undefined;
        },
      };
      const imodelAccess = createRoutedIModelAccess({
        routeRows: routeByStepCount({
          3: [
            [
              row(
                "TestSchema.ClassA",
                "TestSchema.RelAB",
                "TestSchema.ClassB",
                "TestSchema.RelBC",
                "TestSchema.ClassC",
                "TestSchema.RelCD",
                "TestSchema.ClassD",
              ),
            ],
          ],
        }),
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [providerA, providerB] },
      });

      // The anchor is the resolved path's final step's class (C) — never the mid-path class (B) that
      // the declared path's length would point at. C's own nested group then probes its anchor (D).
      expect(anchorsSeen).to.deep.equal(["TestSchema.ClassA", "TestSchema.ClassC", "TestSchema.ClassD"]);
      const nested = result.resolvedDeclarations.find((g) => g.nested);
      expect(nested).to.deep.equal({
        providerId: "providerB_v1",
        declarationIndex: 0,
        paths: [{ path: [aToB, bToC, cToD], targetClassNames: ["TestSchema.ClassA"] }],
        nested: {
          anchorClassName: "TestSchema.ClassC",
          prefixStepCount: 2,
          categoryContext: [{ stepIndex: 1, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
        },
      });
    });

    describe("anchors on declared classes", () => {
      const anchorCount = 25;
      const anchorNumbers = Array.from({ length: anchorCount }, (_, i) => i + 1);
      const concreteBClass = (n: number) => `TestSchema.ClassB${n}` as const;
      const concreteAToB = (n: number): RelationshipPath[number] => ({
        sourceClassName: "TestSchema.ClassA",
        targetClassName: concreteBClass(n),
        relationshipName: "TestSchema.RelAB",
      });
      const concreteBToC = (n: number): RelationshipPath[number] => ({
        sourceClassName: concreteBClass(n),
        targetClassName: "TestSchema.ClassC",
        relationshipName: "TestSchema.RelBC",
      });
      const isConcreteBClass = (className: string) => /^TestSchema\.ClassB\d+$/.test(className);
      const derivesFromClassB: ECSchemaProvider["classDerivesFrom"] = async (derived, base) =>
        base === "TestSchema.ClassB" && isConcreteBClass(derived);

      const baseRow = (n: number) => row("TestSchema.ClassA", "TestSchema.RelAB", concreteBClass(n));
      const nestedRow = (n: number) =>
        row("TestSchema.ClassA", "TestSchema.RelAB", concreteBClass(n), "TestSchema.RelBC", "TestSchema.ClassC");

      // Base paths reach every concrete `ClassB` class; nested paths continue from the ones in `anchorsWithNestedPaths`.
      function createAccess({ anchorsWithNestedPaths }: { anchorsWithNestedPaths: number[] }) {
        return createRoutedIModelAccess({
          classDerivesFrom: derivesFromClassB,
          routeRows: (ecsql) => {
            switch (countSteps(ecsql)) {
              case 1:
                return anchorNumbers.map(baseRow);
              case 2:
                return anchorsWithNestedPaths.map(nestedRow);
              default:
                throw new Error(`Unexpected query for ${countSteps(ecsql)} steps.`);
            }
          },
        });
      }

      function getQueries({ imodelAccess, stepCount }: { imodelAccess: ECSqlQueryExecutor; stepCount: number }) {
        return vi
          .mocked(imodelAccess.createQueryReader)
          .mock.calls.map(([query]) => query.ecsql)
          .filter((ecsql) => countSteps(ecsql) === stepCount);
      }

      const providerA = createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [{ path: [aToB] }] });
      function createProviderB({
        getDeclarationSource,
      }: {
        /** Returns the first step's source class of the contributed declaration, or `undefined` for none. */
        getDeclarationSource: (target: ContentTarget) => EC.FullClassNameDotNotation | undefined;
      }) {
        return {
          id: "providerB_v1",
          applyRecursively: true,
          getContribution: vi.fn(async ({ target }: { target: ContentTarget }) => {
            const sourceClassName = getDeclarationSource(target);
            return sourceClassName
              ? {
                  relatedProperties: [
                    {
                      path: [
                        { sourceClassName, targetClassName: "TestSchema.ClassC", relationshipName: "TestSchema.RelBC" },
                      ] satisfies NonEmptyRelationshipPath,
                    },
                  ],
                }
              : undefined;
          }),
        } satisfies IModelFieldsProvider;
      }
      const createProviderBForEveryB = () =>
        createProviderB({
          getDeclarationSource: ({ primaryClass }) =>
            primaryClass === "TestSchema.ClassB" || isConcreteBClass(primaryClass) ? primaryClass : undefined,
        });

      it("applies nested contributions once for the declared anchor class, covering every concrete class", async () => {
        const imodelAccess = createAccess({ anchorsWithNestedPaths: anchorNumbers });
        const providerB = createProviderBForEveryB();

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, providerB] },
        });

        const requestedClasses = providerB.getContribution.mock.calls.map(([{ target }]) => target.primaryClass);
        expect(requestedClasses).to.include("TestSchema.ClassB");
        expect(requestedClasses.filter(isConcreteBClass)).toHaveLength(0);
        // Two racing strategies for the declared 2-step path, regardless of the number of concrete classes.
        expect(getQueries({ imodelAccess, stepCount: 2 })).to.have.length(2);
        expect(result.resolvedDeclarations.filter((group) => group.nested)).to.deep.equal([
          {
            providerId: "providerB_v1",
            declarationIndex: 0,
            paths: anchorNumbers.map((n) => ({
              path: [concreteAToB(n), concreteBToC(n)],
              targetClassNames: ["TestSchema.ClassA"],
            })),
            nested: {
              anchorClassName: "TestSchema.ClassB",
              prefixStepCount: 1,
              categoryContext: [{ stepIndex: 0, kind: "targetClass", relationshipMeaning: "relatedInstance" }],
            },
          },
        ]);
      });

      it("creates no nested group when the declared path has no nested instances", async () => {
        const [result] = await resolveContentSources({
          imodelAccess: createAccess({ anchorsWithNestedPaths: [] }),
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, createProviderBForEveryB()] },
        });

        expect(result.resolvedDeclarations.filter((group) => group.nested)).toHaveLength(0);
      });

      it("restricts nested paths to the subclass a declaration starts at", async () => {
        const providerForClassB1 = createProviderB({
          getDeclarationSource: ({ primaryClass }) =>
            primaryClass === "TestSchema.ClassB" ? "TestSchema.ClassB1" : undefined,
        });
        const imodelAccess = createAccess({ anchorsWithNestedPaths: [1] });

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, providerForClassB1] },
        });

        const queries = getQueries({ imodelAccess, stepCount: 2 });
        expect(queries).to.have.length(2);
        expect(queries.some((ecsql) => ecsql.includes("FROM [TestSchema].[ClassB1] [s0]"))).toBe(true);
        const nestedGroups = result.resolvedDeclarations.filter((group) => group.nested);
        expect(nestedGroups.map((group) => [group.nested!.anchorClassName, group.paths])).to.deep.equal([
          [
            "TestSchema.ClassB",
            [{ path: [concreteAToB(1), concreteBToC(1)], targetClassNames: ["TestSchema.ClassA"] }],
          ],
        ]);
      });

      it("doesn't apply contributions a provider makes only for concrete subclasses of the declared anchor class", async () => {
        const providerForConcreteBOnly = createProviderB({
          getDeclarationSource: ({ primaryClass }) => (isConcreteBClass(primaryClass) ? primaryClass : undefined),
        });

        const [result] = await resolveContentSources({
          imodelAccess: createAccess({ anchorsWithNestedPaths: [1] }),
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, providerForConcreteBOnly] },
        });

        expect(result.resolvedDeclarations.filter((group) => group.nested)).toHaveLength(0);
      });

      it("anchors a custom resolver's paths on their concrete classes", async () => {
        const customResolve = vi.fn(async (): Promise<ResolvedPath[]> => [
          { path: [concreteAToB(1)], targetClassNames: ["TestSchema.ClassA"] },
          { path: [concreteAToB(2)], targetClassNames: ["TestSchema.ClassA"] },
        ]);
        const customProviderA = createMockIModelFieldsProvider("providerA_v1", {
          relatedProperties: [{ path: [aToB], resolve: customResolve }],
        });
        const providerForConcreteBOnly = createProviderB({
          getDeclarationSource: ({ primaryClass }) => (isConcreteBClass(primaryClass) ? primaryClass : undefined),
        });
        const imodelAccess = createAccess({ anchorsWithNestedPaths: [1, 2] });

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [customProviderA, providerForConcreteBOnly] },
        });

        expect(
          result.resolvedDeclarations.filter((group) => group.nested).map((group) => group.nested!.anchorClassName),
        ).to.deep.equal([concreteBClass(1), concreteBClass(2)]);
        // Each concrete anchor is resolved separately: two racing strategies each.
        expect(getQueries({ imodelAccess, stepCount: 2 })).to.have.length(4);
      });

      it("anchors nested declarations of nested paths on declared classes", async () => {
        const providerC: IModelFieldsProvider = {
          id: "providerC_v1",
          applyRecursively: true,
          async getContribution({ target }) {
            return target.primaryClass === "TestSchema.ClassC" ? { relatedProperties: [{ path: [cToD] }] } : undefined;
          },
        };
        const imodelAccess = createRoutedIModelAccess({
          classDerivesFrom: derivesFromClassB,
          routeRows: (ecsql) => {
            switch (countSteps(ecsql)) {
              case 1:
                return anchorNumbers.map(baseRow);
              case 2:
                return anchorNumbers.map(nestedRow);
              case 3:
                return anchorNumbers.map((n) => ({ ...nestedRow(n), 6: "TestSchema.RelCD", 7: "TestSchema.ClassD" }));
              default:
                throw new Error(`Unexpected query for ${countSteps(ecsql)} steps.`);
            }
          },
        });

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { imodelFieldsProviders: [providerA, createProviderBForEveryB(), providerC] },
        });

        expect(getQueries({ imodelAccess, stepCount: 3 })).to.have.length(3);
        const nestedToD = result.resolvedDeclarations.filter((group) => group.nested?.prefixStepCount === 2);
        expect(nestedToD).to.have.length(1);
        expect(nestedToD[0].nested!.anchorClassName).to.equal("TestSchema.ClassC");
        expect(nestedToD[0].paths).to.have.length(anchorCount);
      });

      describe("intermediate anchors", () => {
        // Loads all properties of the intermediate `ClassB`, which makes it a nested anchor.
        const parentDeclaration: RelatedPropertiesDeclaration = {
          path: [aToB, bToC, cToD],
          properties: [{ stepIndex: 0, target: { select: "all" } }],
        };
        const providerBToD: IModelFieldsProvider = {
          id: "providerBToD_v1",
          applyRecursively: true,
          async getContribution({ target }) {
            return target.primaryClass === "TestSchema.ClassB" ? { relatedProperties: [{ path: [bToD] }] } : undefined;
          },
        };

        it("doesn't expand through concrete classes the parent declaration didn't reach", async () => {
          const imodelAccess = createRoutedIModelAccess({
            routeRows: (ecsql) =>
              countSteps(ecsql) === 3
                ? // The parent path `A -> B -> C -> D` resolves only through `B1`...
                  [
                    row(
                      "TestSchema.ClassA",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBC",
                      "TestSchema.ClassC",
                      "TestSchema.RelCD",
                      "TestSchema.ClassD",
                    ),
                  ]
                : // ...but the nested path `A -> B -> D` resolves through both `B1` and `B2`.
                  [
                    row(
                      "TestSchema.ClassA",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBD",
                      "TestSchema.ClassD",
                    ),
                    row(
                      "TestSchema.ClassA",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB2",
                      "TestSchema.RelBD",
                      "TestSchema.ClassD",
                    ),
                  ],
          });

          const [result] = await resolveContentSources({
            imodelAccess,
            targets: [targetA],
            config: {
              imodelFieldsProviders: [
                createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [parentDeclaration] }),
                providerBToD,
              ],
            },
          });

          expect(result.resolvedDeclarations.filter((group) => group.nested).map((group) => group.paths)).to.deep.equal(
            [
              [
                {
                  path: [
                    { ...aToB, targetClassName: "TestSchema.ClassB1" },
                    { ...bToD, sourceClassName: "TestSchema.ClassB1" },
                  ],
                  targetClassNames: ["TestSchema.ClassA"],
                },
              ],
            ],
          );
        });

        it("narrows nested paths to the primary classes that reached the parent's prefix", async () => {
          const imodelAccess = createRoutedIModelAccess({
            routeRows: (ecsql) =>
              countSteps(ecsql) === 3
                ? // Only `A1` instances reach `B1` through the parent path...
                  [
                    row(
                      "TestSchema.ClassA1",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBC",
                      "TestSchema.ClassC",
                      "TestSchema.RelCD",
                      "TestSchema.ClassD",
                    ),
                  ]
                : // ...but both `A1` and `A2` instances reach `D` through `B1`.
                  [
                    row(
                      "TestSchema.ClassA1,TestSchema.ClassA2",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBD",
                      "TestSchema.ClassD",
                    ),
                  ],
          });

          const [result] = await resolveContentSources({
            imodelAccess,
            targets: [targetA],
            config: {
              imodelFieldsProviders: [
                createMockIModelFieldsProvider("providerA_v1", { relatedProperties: [parentDeclaration] }),
                providerBToD,
              ],
            },
          });

          const nestedPaths = result.resolvedDeclarations
            .filter((group) => group.nested)
            .flatMap((group) => group.paths);
          expect(nestedPaths.map((path) => path.targetClassNames)).to.deep.equal([["TestSchema.ClassA1"]]);
        });

        it("merges primary classes of a nested path reached through different parent declarations", async () => {
          const dToE: RelationshipPath[number] = {
            sourceClassName: "TestSchema.ClassD",
            targetClassName: "TestSchema.ClassE",
            relationshipName: "TestSchema.RelDE",
          };
          // A second parent declaration, one step longer so its query can be told apart.
          const longerParentDeclaration: RelatedPropertiesDeclaration = {
            ...parentDeclaration,
            path: [...parentDeclaration.path, dToE],
          };
          const imodelAccess = createRoutedIModelAccess({
            routeRows: (ecsql) => {
              switch (countSteps(ecsql)) {
                case 3: // `parentDeclaration` reaches `B1` from `A1`.
                  return [
                    row(
                      "TestSchema.ClassA1",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBC",
                      "TestSchema.ClassC",
                      "TestSchema.RelCD",
                      "TestSchema.ClassD",
                    ),
                  ];
                case 4: // `longerParentDeclaration` reaches `B1` from `A2`.
                  return [
                    row(
                      "TestSchema.ClassA2",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBC",
                      "TestSchema.ClassC",
                      "TestSchema.RelCD",
                      "TestSchema.ClassD",
                      "TestSchema.RelDE",
                      "TestSchema.ClassE",
                    ),
                  ];
                default: // The nested `A -> B -> D` path is reached from `A1`, `A2` and `A3`.
                  return [
                    row(
                      "TestSchema.ClassA1,TestSchema.ClassA2,TestSchema.ClassA3",
                      "TestSchema.RelAB",
                      "TestSchema.ClassB1",
                      "TestSchema.RelBD",
                      "TestSchema.ClassD",
                    ),
                  ];
              }
            },
          });

          const [result] = await resolveContentSources({
            imodelAccess,
            targets: [targetA],
            config: {
              imodelFieldsProviders: [
                createMockIModelFieldsProvider("providerA_v1", {
                  relatedProperties: [parentDeclaration, longerParentDeclaration],
                }),
                providerBToD,
              ],
            },
          });

          const nestedPaths = result.resolvedDeclarations
            .filter((group) => group.nested)
            .flatMap((group) => group.paths);
          expect(nestedPaths.map((path) => path.targetClassNames)).to.deep.equal([
            ["TestSchema.ClassA1", "TestSchema.ClassA2"],
          ]);
        });
      });
    });
  });

  describe("external fields provider input paths", () => {
    function createExternalProvider(path: RelationshipPath): ExternalFieldsProvider {
      return {
        id: "ext_v1",
        fields: [{ id: "f", label: "F", type: { kind: "primitive", type: "String" } }],
        inputs: { related: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path } } },
        async getValues() {
          return [];
        },
      };
    }

    it("resolves a related path declared only as an external fields provider input", async () => {
      const path: RelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const queryRow: ECSqlQueryRow = {
        0: "TestSchema.ClassA",
        1: "TestSchema.ConcreteRelAB",
        2: "TestSchema.ConcreteB",
      };
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [queryRow, { ...queryRow, 2: "TestSchema.OtherConcreteB" }],
      });

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [createExternalProvider(path)] },
      });

      // The path is joined (and its resolved classes captured) but contributes no field declaration.
      expect(result.resolvedDeclarations).to.deep.equal([]);
      expect(result.resolvedExternalInputs).to.deep.equal([
        {
          providerId: "ext_v1",
          inputKey: "related",
          paths: [
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.ConcreteB",
                  relationshipName: "TestSchema.ConcreteRelAB",
                },
              ],
              targetClassNames: ["TestSchema.ClassA"],
            },
            {
              path: [
                {
                  sourceClassName: "TestSchema.ClassA",
                  targetClassName: "TestSchema.OtherConcreteB",
                  relationshipName: "TestSchema.ConcreteRelAB",
                },
              ],
              targetClassNames: ["TestSchema.ClassA"],
            },
          ],
        },
      ]);
    });

    it("keeps separate input groups but resolves a shared path only once across providers and inputs", async () => {
      const path: RelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const queryRow: ECSqlQueryRow = {
        0: "TestSchema.ClassA",
        1: "TestSchema.ConcreteRelAB",
        2: "TestSchema.ConcreteB",
      };
      const imodelAccess = createMockIModelAccess({ resolvePathsQueryResults: [queryRow] });
      const providerOne: ExternalFieldsProvider = {
        ...createExternalProvider(path),
        id: "ext_one_v1",
        inputs: {
          first: {
            propertyClassName: "TestSchema.ClassB",
            propertyName: "Prop",
            related: { path, cardinalityHint: "one" },
          },
          second: {
            propertyClassName: "TestSchema.ClassB",
            propertyName: "OtherProp",
            related: { path, cardinalityHint: "many" },
          },
        },
      };
      const providerTwo: ExternalFieldsProvider = {
        ...createExternalProvider(path),
        id: "ext_two_v1",
        inputs: {
          third: {
            propertyClassName: "TestSchema.ClassB",
            propertyName: "Prop",
            related: { path: structuredClone(path), cardinalityHint: "many" },
          },
        },
      };

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [providerOne, providerTwo] },
      });

      const paths: ResolvedPath[] = [
        {
          path: [{ ...path[0], relationshipName: "TestSchema.ConcreteRelAB", targetClassName: "TestSchema.ConcreteB" }],
          targetClassNames: ["TestSchema.ClassA"],
        },
      ];
      expect(result.resolvedExternalInputs).to.deep.equal([
        { providerId: "ext_one_v1", inputKey: "first", paths },
        { providerId: "ext_one_v1", inputKey: "second", paths },
        { providerId: "ext_two_v1", inputKey: "third", paths },
      ]);
      // A single-step path only ever runs the "original" resolution strategy, so a single query
      // proves the two providers' identical paths were de-duplicated before resolution ran.
      expect(imodelAccess.createQueryReader).toHaveBeenCalledTimes(1);
    });

    it("preserves provider and input order when paths finish resolving out of order", async () => {
      const slowPath: RelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          relationshipName: "TestSchema.SlowRel",
          targetClassName: "TestSchema.ClassB",
        },
      ];
      const fastPath: RelationshipPath = [{ ...slowPath[0], relationshipName: "TestSchema.FastRel" }];
      const provider: ExternalFieldsProvider = {
        ...createExternalProvider(slowPath),
        inputs: {
          slow: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path: slowPath } },
          fast: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path: fastPath } },
        },
      };
      const fastFinished = Promise.withResolvers<void>();
      const completionOrder: string[] = [];
      const imodelAccess = createMockIModelAccess();
      let queryIndex = 0;
      vi.mocked(imodelAccess.createQueryReader).mockImplementation(() =>
        (async function* () {
          const isSlow = queryIndex++ === 0;
          if (isSlow) {
            await fastFinished.promise;
          }
          yield {
            0: "TestSchema.ClassA",
            1: isSlow ? "TestSchema.SlowRel" : "TestSchema.FastRel",
            2: "TestSchema.ClassB",
          };
          completionOrder.push(isSlow ? "slow" : "fast");
          if (!isSlow) {
            fastFinished.resolve();
          }
        })(),
      );

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [provider, { ...createExternalProvider(fastPath), id: "other_v1" }] },
      });

      expect(completionOrder).to.deep.equal(["fast", "slow"]);
      expect(result.resolvedExternalInputs.map(({ providerId, inputKey }) => [providerId, inputKey])).to.deep.equal([
        ["ext_v1", "slow"],
        ["ext_v1", "fast"],
        ["other_v1", "related"],
      ]);
      expect(imodelAccess.createQueryReader).toHaveBeenCalledTimes(2);
    });

    it("propagates an external input path resolution error", async () => {
      const path: RelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          relationshipName: "TestSchema.RelAB",
          targetClassName: "TestSchema.ClassB",
        },
      ];
      const imodelAccess = createMockIModelAccess();
      const queryError = new Error("external input query failed");
      vi.mocked(imodelAccess.createQueryReader).mockImplementation(() =>
        (async function* (): AsyncGenerator<ECSqlQueryRow> {
          throw queryError;
        })(),
      );

      await expect(
        resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { externalFieldsProviders: [createExternalProvider(path)] },
        }),
      ).rejects.toThrow(queryError);
    });

    it("retains the input's provider and key when no concrete paths resolve", async () => {
      const path: RelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const imodelAccess = createMockIModelAccess();

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [createExternalProvider(path)] },
      });

      expect(result.resolvedExternalInputs).to.deep.equal([{ providerId: "ext_v1", inputKey: "related", paths: [] }]);
      expect(imodelAccess.createQueryReader).toHaveBeenCalledTimes(1);
    });

    it.each(["expression", "bindings"] as const)(
      "resolves paths with distinct filter %s separately",
      async (difference) => {
        const path: RelationshipPath = [
          {
            sourceClassName: "TestSchema.ClassA",
            targetClassName: "TestSchema.ClassB",
            relationshipName: "TestSchema.RelAB",
            instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 1 } } },
          },
        ];
        const otherPath: RelationshipPath = [
          {
            ...path[0],
            instanceFilter: {
              expression: difference === "expression" ? "this.Area < :minArea" : "this.Area > :minArea",
              bindings: { minArea: { type: "double", value: difference === "bindings" ? 2 : 1 } },
            },
          },
        ];
        const provider: ExternalFieldsProvider = {
          ...createExternalProvider(path),
          inputs: {
            first: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path } },
            second: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path: otherPath } },
          },
        };
        const imodelAccess = createMockIModelAccess({
          resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
        });

        const [result] = await resolveContentSources({
          imodelAccess,
          targets: [targetA],
          config: { externalFieldsProviders: [provider] },
        });

        expect(result.resolvedExternalInputs).to.deep.equal([
          { providerId: "ext_v1", inputKey: "first", paths: [{ path, targetClassNames: ["TestSchema.ClassA"] }] },
          {
            providerId: "ext_v1",
            inputKey: "second",
            paths: [{ path: otherPath, targetClassNames: ["TestSchema.ClassA"] }],
          },
        ]);
        expect(imodelAccess.createQueryReader).toHaveBeenCalledTimes(2);
      },
    );

    it("ignores an external fields provider's direct input", async () => {
      const provider: ExternalFieldsProvider = {
        id: "ext_v1",
        fields: [{ id: "f", label: "F", type: { kind: "primitive", type: "String" } }],
        inputs: { direct: { propertyClassName: "TestSchema.ClassA", propertyName: "Prop" } },
        async getValues() {
          return [];
        },
      };
      const imodelAccess = createMockIModelAccess();

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [provider] },
      });

      expect(result.resolvedExternalInputs).to.deep.equal([]);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it.each([undefined, "one", "many"] as const)(
      "rejects an empty related input path with cardinality hint %s before querying",
      async (cardinalityHint) => {
        const provider: ExternalFieldsProvider = {
          ...createExternalProvider([]),
          inputs: {
            invalid: {
              propertyClassName: "TestSchema.ClassB",
              propertyName: "Prop",
              related: { path: [], cardinalityHint },
            },
          },
        };
        const imodelAccess = createMockIModelAccess();

        await expect(
          resolveContentSources({ imodelAccess, targets: [targetA], config: { externalFieldsProviders: [provider] } }),
        ).rejects.toThrow(
          'External fields provider "ext_v1" input "invalid" declares an empty related path. Omit "related" for a direct property input.',
        );
        expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
      },
    );

    it("rejects an empty related input path even when there are no targets", async () => {
      await expect(
        resolveContentSources({
          imodelAccess: createMockIModelAccess(),
          targets: [],
          config: { externalFieldsProviders: [createExternalProvider([])] },
        }),
      ).rejects.toThrow(/provider "ext_v1" input "related" declares an empty related path/);
    });

    it("ignores an external fields provider that declares no inputs at all", async () => {
      const provider: ExternalFieldsProvider = {
        id: "ext_v1",
        fields: [{ id: "f", label: "F", type: { kind: "primitive", type: "String" } }],
        async getValues() {
          return [];
        },
      };
      const imodelAccess = createMockIModelAccess();

      const [result] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [provider] },
      });

      expect(result.resolvedExternalInputs).to.deep.equal([]);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });
  });

  describe("overlap detection", () => {
    // Overlap-check queries route on the inner subquery's distinct alias (`pres_other`); the primary-class
    // enumeration scan (only issued for a target whose class has derived classes) gets
    // `primaryClassScanResults`; everything else (there are no providers in these tests) gets no rows.
    function createOverlapMockIModelAccess(props?: {
      overlapQueryResults?: ECSqlQueryRow[];
      primaryClassScanResults?: ECSqlQueryRow[];
      derivedClasses?: Record<string, string[]>;
    }): ECSqlQueryExecutor & ECSchemaProvider {
      const { overlapQueryResults = [], primaryClassScanResults = [], derivedClasses = {} } = props ?? {};
      return {
        createQueryReader: vi.fn((query: ECSqlQueryDef) => {
          const rows = query.ecsql.includes("pres_other")
            ? overlapQueryResults
            : isPrimaryEnumerationQuery(query.ecsql)
              ? primaryClassScanResults
              : [];
          return (async function* () {
            for (const row of rows) {
              yield row;
            }
          })();
        }),
        getSchema: createMockGetSchema(derivedClasses),
        classDerivesFrom: vi.fn(async () => false),
        getHiddenClassesTree: vi.fn(async () => []),
      };
    }

    function countOverlapQueries(imodelAccess: ECSqlQueryExecutor): number {
      return vi
        .mocked(imodelAccess.createQueryReader)
        .mock.calls.filter(([query]) => query.ecsql.includes("pres_other")).length;
    }

    it("throws for two unscoped targets on the same class, naming a queried instance id", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x1" }] });
      const targets: ContentTarget[] = [targetA, { primaryClass: targetA.primaryClass }];

      await expect(resolveContentSources({ imodelAccess, targets })).rejects.toThrow(
        "Content targets #0 (TestSchema.ClassA) and #1 (TestSchema.ClassA) overlap: instance 0x1 is in both. Merge the targets or make their scopes disjoint.",
      );
    });

    it("cancels in-flight overlap queries after finding the first overlap", async () => {
      const imodelAccess = createOverlapMockIModelAccess();
      const immediateReader = (async function* () {
        yield { 0: "0x1" };
      })();
      const gatedReader = (async function* () {
        await createNeverResolvingPromise();
      })();
      const gatedNext = vi.spyOn(gatedReader, "next");
      const gatedReturn = vi.spyOn(gatedReader, "return");
      let overlapQueryIndex = 0;
      vi.mocked(imodelAccess.createQueryReader).mockImplementation((query) => {
        if (!query.ecsql.includes("pres_other")) {
          return (async function* () {})();
        }
        const queryIndex = overlapQueryIndex++;
        if (queryIndex === 0) {
          return immediateReader;
        }
        return queryIndex === 1 ? gatedReader : (async function* () {})();
      });
      const targets: ContentTarget[] = [
        targetA,
        { primaryClass: targetA.primaryClass },
        { primaryClass: targetA.primaryClass },
      ];

      await expect(resolveContentSources({ imodelAccess, targets })).rejects.toThrow(
        "Content targets #0 (TestSchema.ClassA) and #1 (TestSchema.ClassA) overlap: instance 0x1 is in both. Merge the targets or make their scopes disjoint.",
      );
      expect(gatedNext).toHaveBeenCalled();
      expect(gatedReturn).toHaveBeenCalled();
    });

    it("does not throw for disjoint instanceIds sets, issuing no query", async () => {
      const imodelAccess = createOverlapMockIModelAccess();
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass, instanceIds: ["0x1", "0x2"] },
        { primaryClass: targetA.primaryClass, instanceIds: ["0x3"] },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it("queries intersecting instanceIds so class and filter scopes are verified", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x2" }] });
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass, instanceIds: ["0x1", "0x2"] },
        { primaryClass: targetA.primaryClass, instanceIds: ["0x2", "0x3"] },
      ];

      await expect(resolveContentSources({ imodelAccess, targets })).rejects.toThrow(
        "Content targets #0 (TestSchema.ClassA) and #1 (TestSchema.ClassA) overlap: instance 0x2 is in both. Merge the targets or make their scopes disjoint.",
      );
      expect(countOverlapQueries(imodelAccess)).toBe(1);
    });

    it("does not throw when intersecting instanceIds are excluded by a target filter", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [] });
      const targets: ContentTarget[] = [
        {
          primaryClass: targetA.primaryClass,
          instanceIds: ["0x2"],
          instanceFilter: { expression: "this.Prop = 'left'" },
        },
        {
          primaryClass: targetA.primaryClass,
          instanceIds: ["0x2"],
          instanceFilter: { expression: "this.Prop = 'right'" },
        },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(countOverlapQueries(imodelAccess)).toBe(1);
    });

    it("does not query when either instanceIds set is empty", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x2" }] });
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass, instanceIds: [] },
        { primaryClass: targetA.primaryClass, instanceIds: ["0x2"] },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it("does not query an unscoped target against an empty instanceIds set", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x2" }] });
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass },
        { primaryClass: targetA.primaryClass, instanceIds: [] },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it("issues a query for filter-vs-filter targets and does not throw when it returns no row", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [] });
      const targets: ContentTarget[] = [
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 1 } } },
        },
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Area < :maxArea", bindings: { maxArea: { type: "double", value: 100 } } },
        },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(imodelAccess.createQueryReader).toHaveBeenCalled();
    });

    it("throws for filter-vs-filter targets when the overlap query returns a row", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x5" }] });
      const targets: ContentTarget[] = [
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Area > :minArea", bindings: { minArea: { type: "double", value: 1 } } },
        },
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Area < :maxArea", bindings: { maxArea: { type: "double", value: 100 } } },
        },
      ];

      await expect(resolveContentSources({ imodelAccess, targets })).rejects.toThrow(
        "Content targets #0 (TestSchema.ClassA) and #1 (TestSchema.ClassA) overlap: instance 0x5 is in both. Merge the targets or make their scopes disjoint.",
      );
    });

    it("keeps same-named bindings from independent target filters separate", async () => {
      const imodelAccess = createOverlapMockIModelAccess();
      const targets: ContentTarget[] = [
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Prop = :value", bindings: { value: { type: "string", value: "left" } } },
        },
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Prop = :value", bindings: { value: { type: "string", value: "right" } } },
        },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      const query = vi
        .mocked(imodelAccess.createQueryReader)
        .mock.calls.find(([q]) => q.ecsql.includes("pres_other"))![0];
      expect(query.ecsql).toContain("[this].Prop = :outer_value");
      expect(query.ecsql).toContain("[pres_other].Prop = :inner_value");
      expect(query.bindings).toEqual({
        ["outer_value"]: { type: "string", value: "left" },
        ["inner_value"]: { type: "string", value: "right" },
      });
    });

    it("groups an outer OR filter before intersecting scopes", async () => {
      const imodelAccess = createOverlapMockIModelAccess();
      const targets: ContentTarget[] = [
        {
          primaryClass: targetA.primaryClass,
          instanceFilter: { expression: "this.Prop = 'one' OR this.Prop = 'two'" },
        },
        { primaryClass: targetA.primaryClass, instanceFilter: { expression: "this.Prop = 'other'" } },
      ];

      await resolveContentSources({ imodelAccess, targets });

      const query = vi
        .mocked(imodelAccess.createQueryReader)
        .mock.calls.find(([q]) => q.ecsql.includes("pres_other"))![0];
      expect(query.ecsql.replace(/\s+/g, " ")).toContain(
        "WHERE ([this].Prop = 'one' OR [this].Prop = 'two') AND [this].[ECInstanceId] IN",
      );
    });

    it("does not check targets whose resolvedPrimaryClasses are disjoint", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x1" }] });
      const targets: ContentTarget[] = [targetA, { primaryClass: "TestSchema.ClassC" }];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(imodelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it("does not check targets whose resolvedPrimaryClasses are in the same hierarchy but differ by name", async () => {
      // `resolvedPrimaryClasses` are the concrete classes of actual instances, so two targets that resolved
      // different names cannot share an instance even when one class derives from the other — the
      // hierarchy is never consulted and no overlap query is issued.
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x1" }] });
      const targets: ContentTarget[] = [{ primaryClass: "TestSchema.ClassA" }, { primaryClass: "TestSchema.ClassB" }];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(countOverlapQueries(imodelAccess)).toBe(0);
      expect(imodelAccess.classDerivesFrom).not.toHaveBeenCalled();
    });

    it("checks a pair of targets sharing several resolved classes only once", async () => {
      // Both targets are on polymorphic `ClassA` and both enumerate `ClassB` and `ClassC` instances, so
      // the pair is a candidate through two class names; it still gets a single overlap query.
      const imodelAccess = createOverlapMockIModelAccess({
        derivedClasses: { "TestSchema.ClassA": ["TestSchema.ClassB", "TestSchema.ClassC"] },
        primaryClassScanResults: [{ 0: "TestSchema.ClassB" }, { 0: "TestSchema.ClassC" }],
        overlapQueryResults: [],
      });
      const targets: ContentTarget[] = [
        { primaryClass: "TestSchema.ClassA", instanceFilter: { expression: "this.Area > 1" } },
        { primaryClass: "TestSchema.ClassA", instanceFilter: { expression: "this.Area < 100" } },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(result[0].resolvedPrimaryClasses).toEqual(["TestSchema.ClassB", "TestSchema.ClassC"]);
      expect(countOverlapQueries(imodelAccess)).toBe(1);
    });

    it("queries an unscoped target against named IDs to verify existence and class", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [{ 0: "0x7" }] });
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass },
        { primaryClass: targetA.primaryClass, instanceIds: ["0x7", "0x8"] },
      ];

      await expect(resolveContentSources({ imodelAccess, targets })).rejects.toThrow(
        "Content targets #0 (TestSchema.ClassA) and #1 (TestSchema.ClassA) overlap: instance 0x7 is in both. Merge the targets or make their scopes disjoint.",
      );
      expect(countOverlapQueries(imodelAccess)).toBe(1);
    });

    it("does not throw when named IDs do not exist in the complete target scope", async () => {
      const imodelAccess = createOverlapMockIModelAccess({ overlapQueryResults: [] });
      const targets: ContentTarget[] = [
        { primaryClass: targetA.primaryClass, instanceIds: ["0x9"] },
        { primaryClass: targetA.primaryClass },
      ];

      const result = await resolveContentSources({ imodelAccess, targets });

      expect(result).to.have.length(2);
      expect(countOverlapQueries(imodelAccess)).toBe(1);
    });
  });
  describe("first step source class", () => {
    /** Routes `getClass` for the given relationship names to relationship class stubs with the given constraints. */
    function withRelationships(
      imodelAccess: ECSqlQueryExecutor & ECSchemaProvider,
      relationships: Partial<
        Record<string, { source: Partial<EC.RelationshipConstraint>; target?: Partial<EC.RelationshipConstraint> }>
      >,
    ): ECSqlQueryExecutor & ECSchemaProvider {
      const getSchema = imodelAccess.getSchema;
      return {
        ...imodelAccess,
        getSchema: async (schemaName: string) => {
          const schema = await getSchema(schemaName);
          return {
            ...schema,
            getClass: (className: string) => {
              const relationship = relationships[`${schemaName}.${className}`];
              if (!relationship) {
                return schema!.getClass(className);
              }
              const constraint = (props?: Partial<EC.RelationshipConstraint>) => ({ constraintClasses: [], ...props });
              return {
                fullName: `${schemaName}.${className}`,
                getDerivedClassNames: () => [],
                isRelationshipClass: () => true,
                source: constraint(relationship.source),
                target: constraint(relationship.target),
              };
            },
          } as unknown as EC.Schema;
        },
      };
    }
    const constraintClass = (fullName: string) => ({ fullName }) as unknown as EC.EntityClass;

    it("starts a resolved path at the source constraint's abstract class", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = withRelationships(
        createMockIModelAccess({
          resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
        }),
        {
          "TestSchema.RelAB": {
            source: {
              constraintClasses: [constraintClass("TestSchema.ClassA"), constraintClass("TestSchema.Other")],
              abstractConstraint: constraintClass("TestSchema.Base"),
            },
          },
        },
      );

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(source.resolvedDeclarations[0].paths).to.deep.equal([
        { path: [{ ...path[0], sourceClassName: "TestSchema.Base" }], targetClassNames: ["TestSchema.ClassA"] },
      ]);
    });

    it("starts a resolved reversed path at the target constraint's single class", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelBA",
          relationshipReverse: true,
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = withRelationships(
        createMockIModelAccess({
          resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelBA", 2: "TestSchema.ClassB" }],
        }),
        {
          "TestSchema.RelBA": {
            source: { constraintClasses: [constraintClass("TestSchema.ClassB")] },
            target: { constraintClasses: [constraintClass("TestSchema.Base")] },
          },
        },
      );

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(source.resolvedDeclarations[0].paths[0].path[0].sourceClassName).to.equal("TestSchema.Base");
    });

    it("keeps the declared source class when the constraint names several classes", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = withRelationships(
        createMockIModelAccess({
          resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
        }),
        {
          "TestSchema.RelAB": {
            source: { constraintClasses: [constraintClass("TestSchema.ClassA"), constraintClass("TestSchema.Other")] },
          },
        },
      );

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(source.resolvedDeclarations[0].paths[0].path[0].sourceClassName).to.equal("TestSchema.ClassA");
    });

    it("keeps the source class of a path declared from a class narrower than the target's", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA1",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const baseAccess = createMockIModelAccess({
        resolvePathsQueryResults: [{ 0: "TestSchema.ClassA1", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
      });
      vi.mocked(baseAccess.classDerivesFrom).mockImplementation(
        async (derived, base) =>
          derived === "TestSchema.ClassA1" && (base === "TestSchema.ClassA" || base === "TestSchema.Base"),
      );
      const imodelAccess = withRelationships(baseAccess, {
        "TestSchema.RelAB": { source: { constraintClasses: [constraintClass("TestSchema.Base")] } },
      });

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      // The narrower class restricts which primaries the path applies to.
      expect(source.resolvedDeclarations[0].paths).to.deep.equal([{ path, targetClassNames: ["TestSchema.ClassA1"] }]);
    });

    it("starts a path declared from a class narrower than the target's at a narrower constraint class", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA1",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const baseAccess = createMockIModelAccess({
        resolvePathsQueryResults: [{ 0: "TestSchema.ClassA11", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
      });
      vi.mocked(baseAccess.classDerivesFrom).mockImplementation(
        async (derived, base) =>
          (derived === "TestSchema.ClassA1" && base === "TestSchema.ClassA") ||
          (derived === "TestSchema.ClassA11" && base === "TestSchema.ClassA1"),
      );
      // Only instances of `ClassA11`, a subclass of the declared `ClassA1`, can have the relationship.
      const imodelAccess = withRelationships(baseAccess, {
        "TestSchema.RelAB": { source: { constraintClasses: [constraintClass("TestSchema.ClassA11")] } },
      });

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(source.resolvedDeclarations[0].paths).to.deep.equal([
        { path: [{ ...path[0], sourceClassName: "TestSchema.ClassA11" }], targetClassNames: ["TestSchema.ClassA11"] },
      ]);
    });

    it("keeps the source class of a path declared from a class narrower than the target's when the constraint is unrelated to it", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA1",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const baseAccess = createMockIModelAccess({
        resolvePathsQueryResults: [{ 0: "TestSchema.ClassA11", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
      });
      vi.mocked(baseAccess.classDerivesFrom).mockImplementation(
        async (derived, base) =>
          (derived === "TestSchema.ClassA1" && base === "TestSchema.ClassA") ||
          (derived === "TestSchema.ClassA11" && ["TestSchema.ClassA1", "TestSchema.Mixin"].includes(base)),
      );
      // E.g. a mixin implemented by a subclass of the declared class, but not by the declared class itself.
      const imodelAccess = withRelationships(baseAccess, {
        "TestSchema.RelAB": { source: { constraintClasses: [constraintClass("TestSchema.Mixin")] } },
      });

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(source.resolvedDeclarations[0].paths).to.deep.equal([{ path, targetClassNames: ["TestSchema.ClassA11"] }]);
    });

    it("throws when a resolved path's first step isn't a relationship class", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.EntityClass",
        },
      ];
      const provider = createMockIModelFieldsProvider("test_v1", { relatedProperties: [{ path }] });
      const imodelAccess = createMockIModelAccess({
        resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.EntityClass", 2: "TestSchema.ClassB" }],
      });

      await expect(
        resolveContentSources({ imodelAccess, targets: [targetA], config: { imodelFieldsProviders: [provider] } }),
      ).rejects.toThrow('Class "TestSchema.EntityClass" is not a relationship class.');
    });

    it("keeps custom resolver paths starting at subclasses of the target's class", async () => {
      const step = (sourceClassName: EC.FullClassNameDotNotation): RelationshipPath[number] => ({
        sourceClassName,
        targetClassName: "TestSchema.ClassB",
        relationshipName: "TestSchema.RelAB",
      });
      const provider = createMockIModelFieldsProvider("test_v1", {
        relatedProperties: [
          {
            path: [step("TestSchema.ClassA")],
            resolve: async () => [
              { path: [step("TestSchema.ClassA1")], targetClassNames: ["TestSchema.ClassA1"] },
              { path: [step("TestSchema.ClassA2")], targetClassNames: ["TestSchema.ClassA2"] },
            ],
          },
        ],
      });
      const baseAccess = createMockIModelAccess({});
      vi.mocked(baseAccess.classDerivesFrom).mockImplementation(
        async (derived, base) =>
          ["TestSchema.ClassA1", "TestSchema.ClassA2"].includes(derived) &&
          (base === "TestSchema.ClassA" || base === "TestSchema.Base"),
      );
      const imodelAccess = withRelationships(baseAccess, {
        "TestSchema.RelAB": { source: { constraintClasses: [constraintClass("TestSchema.Base")] } },
      });

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { imodelFieldsProviders: [provider] },
      });

      // The resolver scopes each path to its start class's instances, so siblings don't get its values.
      expect(source.resolvedDeclarations[0].paths).to.deep.equal([
        { path: [step("TestSchema.ClassA1")], targetClassNames: ["TestSchema.ClassA1"] },
        { path: [step("TestSchema.ClassA2")], targetClassNames: ["TestSchema.ClassA2"] },
      ]);
    });

    it("starts resolved external input paths at the constraint class", async () => {
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: "TestSchema.ClassA",
          targetClassName: "TestSchema.ClassB",
          relationshipName: "TestSchema.RelAB",
        },
      ];
      const externalProvider: ExternalFieldsProvider = {
        id: "external_v1",
        fields: [{ id: "f", label: "F", type: { kind: "primitive", type: "String" } }],
        inputs: { related: { propertyClassName: "TestSchema.ClassB", propertyName: "Prop", related: { path } } },
        async getValues() {
          return [];
        },
      };
      const imodelAccess = withRelationships(
        createMockIModelAccess({
          resolvePathsQueryResults: [{ 0: "TestSchema.ClassA", 1: "TestSchema.RelAB", 2: "TestSchema.ClassB" }],
        }),
        { "TestSchema.RelAB": { source: { constraintClasses: [constraintClass("TestSchema.Base")] } } },
      );

      const [source] = await resolveContentSources({
        imodelAccess,
        targets: [targetA],
        config: { externalFieldsProviders: [externalProvider] },
      });

      expect(source.resolvedExternalInputs[0].paths[0].path[0].sourceClassName).to.equal("TestSchema.Base");
    });
  });
});
