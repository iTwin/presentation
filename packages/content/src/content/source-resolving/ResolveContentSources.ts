/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { EMPTY, filter, finalize, forkJoin, from, lastValueFrom, map, mergeMap, of, race, take, toArray } from "rxjs";
import { ECSql, getClass } from "@itwin/presentation-shared";
import {
  buildCategoryContext,
  ECSQL_PREFIX,
  getCategoryContextKey,
  getOrCreate,
  isNonEmptyArray,
  PRIMARY_CLASS_ALIAS,
  resolveEffectiveSourceClass,
  toNonEmptyRelationshipPath,
} from "../InternalUtils.js";
import { serializeRelationshipPath, toSortedUniqueClassNames } from "../model/Utils.js";
import { namespaceBindings } from "../query/NamespaceBindings.js";
import { QUERY_CONCURRENCY } from "../query/QueryConcurrency.js";
import { buildTargetQueryParts } from "../query/TargetQuery.js";
import { validateExternalInputs } from "../ValidateExternalInputs.js";
import { createDeclarationPathsQueries } from "./DeclarationPathsQueries.js";

import type { Observable } from "rxjs";
import type { Id64String } from "@itwin/core-bentley";
import type {
  EC,
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryDef,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  Props,
  RelationshipPath,
} from "@itwin/presentation-shared";
import type {
  CardinalityHint,
  CategoryContext,
  ContentSource,
  ContentTarget,
  NonEmptyRelationshipPath,
  ResolvedPath,
} from "../ContentTarget.js";
import type { ExternalFieldsProvider, InputPropertyDeclaration } from "../extensions/ExternalFieldsProvider.js";
import type { IModelFieldsProvider, RelatedPropertiesDeclaration } from "../extensions/IModelFieldsProvider.js";
import type { DeclarationPathsQuery } from "./DeclarationPathsQueries.js";

// --- Types ---

type JoinRelationshipPath = Extract<
  Props<typeof ECSql.createRelationshipPathJoinClause>,
  { schemaProvider: ECSchemaProvider }
>["path"];

interface ResolutionQueryContext {
  schemaProvider: ECSchemaProvider;
  target: ContentTarget;
  /**
   * The class the query selects primaries from: the target's class, or the declared source class when
   * it is narrower, so only instances of that class are scanned.
   */
  primaryClassName: EC.FullClassNameDotNotation;
  joinPath: JoinRelationshipPath;
  /**
   * ECSQL condition on the instances of the join path's final step target (the "join target"), referring to
   * its alias, or an empty string when there's nothing to apply. Strategies apply it as is. It currently
   * excludes instances of classes hidden relative to the declared target class.
   */
  joinTargetInstanceFilter?: string;
}

interface ResolutionQueryStrategy {
  readonly name: string;
  isApplicable(ctx: ResolutionQueryContext): boolean;
  buildQuery(ctx: ResolutionQueryContext): Promise<ECSqlQueryDef>;
}

// --- Query building helpers ---

// Concrete class-name columns for a set of per-step class-id selectors
function buildClassNameColumns(selectors: string[]): string {
  return selectors.map((selector) => `ec_classname(${selector}, 's.c')`).join(", ");
}

// The raw class-id selectors themselves — used for `GROUP BY`. Grouping on the raw indexed
// `ECClassId` lets the engine use its index, unlike `DISTINCT` on the computed `ec_classname(...)`
// string.
function buildClassIdColumns(selectors: string[]): string {
  return selectors.join(", ");
}

function buildWhereClause(...conditions: (string | undefined)[]): string {
  const nonEmpty = conditions.filter((condition): condition is string => condition !== undefined && condition !== "");
  return nonEmpty.length === 0
    ? ""
    : `WHERE ${nonEmpty.map((condition) => (nonEmpty.length > 1 ? `(${condition})` : condition)).join(" AND ")}`;
}

// Resolves a relationship path into its JOIN clause plus the per-step concrete relationship/target
// `ECClassId` selectors.
async function resolveJoin(
  schemaProvider: ECSchemaProvider,
  path: JoinRelationshipPath,
): Promise<{
  joins: string;
  bindings?: Record<string, ECSqlBinding>;
  selectors: Array<{ relationshipClassId: string; targetClassId: string }>;
}> {
  const info = await ECSql.createRelationshipPathJoinInfo({ schemaProvider, path });
  const joinClause = ECSql.createRelationshipPathJoinClause(info);
  return {
    ...joinClause,
    selectors: info.steps.map((step) => ({
      relationshipClassId: step.relationshipClassIdSelector,
      targetClassId: step.targetClassIdSelector,
    })),
  };
}

// Distinct-class scan of the primary itself: enumerates the concrete classes that actually
// have instances in scope (honoring the target's instance IDs / filter). A plain class
// selector is polymorphic, so this naturally spans the selected base and all its subclasses.
function buildPrimaryEnumerationQuery(target: ContentTarget): ECSqlQueryDef {
  const targetQuery = buildTargetQueryParts(target);
  const whereClause = targetQuery.where ? `WHERE ${targetQuery.where}` : "";
  const ecsql = `
    SELECT ec_classname([${PRIMARY_CLASS_ALIAS}].[ECClassId], 's.c')
    ${targetQuery.from}
    ${targetQuery.joins.join("\n")}
    ${whereClause}
    GROUP BY [${PRIMARY_CLASS_ALIAS}].[ECClassId]
  `;
  return { ecsql, ...(targetQuery.bindings ? { bindings: targetQuery.bindings } : {}) };
}

// --- Strategies ---

// Straightforward approach: join all path steps from the source class and select distinct
// class names at each step. Always applicable but may be slow when the source table is
// large and only a small subset of class combinations exists in the joined tables.
const originalStrategy: ResolutionQueryStrategy = {
  name: "original",
  isApplicable() {
    return true;
  },
  async buildQuery(ctx) {
    const { target, primaryClassName, joinPath, schemaProvider, joinTargetInstanceFilter } = ctx;
    const { joins, bindings: joinBindings, selectors } = await resolveJoin(schemaProvider, joinPath);
    const classSelectors = selectors.flatMap((s) => [s.relationshipClassId, s.targetClassId]);
    const targetQuery = buildTargetQueryParts(target, { primaryClassName });
    const whereClause = buildWhereClause(targetQuery.where ?? "", joinTargetInstanceFilter);
    const allBindings = { ...joinBindings, ...targetQuery.bindings };
    const ecsql = `
      SELECT GROUP_CONCAT(DISTINCT ec_classname([${PRIMARY_CLASS_ALIAS}].[ECClassId], 's.c')), ${buildClassNameColumns(classSelectors)}
      ${targetQuery.from}
      ${targetQuery.joins.join("\n")}
      ${joins}
      ${whereClause}
      GROUP BY ${buildClassIdColumns(classSelectors)}
    `;
    return { ecsql, ...(Object.keys(allBindings).length > 0 ? { bindings: allBindings } : {}) };
  },
};

// Anchors the scan at the first hop's target class instead of the (potentially large)
// source class. Uses a subquery to restrict `[s0].ECClassId` to only those reachable from
// the filtered source instances, then joins the remaining steps from there. Helps when
// the source table has many rows but the intermediate table has few distinct class IDs.
const rewriteStrategy: ResolutionQueryStrategy = {
  name: "subquery-anchor",
  isApplicable(ctx) {
    return (
      ctx.joinPath.length >= 2 &&
      // An ID filter already limits the original query's source scan, so this subquery repeats that traversal
      !ctx.target.instanceIds
    );
  },
  async buildQuery(ctx) {
    const { target, primaryClassName, joinPath, schemaProvider, joinTargetInstanceFilter } = ctx;
    const targetQuery = buildTargetQueryParts(target, { primaryClassName });

    const [
      { joins: firstStepJoins, bindings: firstStepBindings, selectors: firstStepSelectors },
      { joins: remainingJoins, bindings: remainingBindings, selectors: remainingSelectors },
    ] = await Promise.all([
      // First step joins (for the subquery anchoring at source)
      resolveJoin(schemaProvider, [joinPath[0]]),
      // Remaining step joins (for the outer query anchored at first hop's target)
      resolveJoin(schemaProvider, joinPath.slice(1)),
    ]);

    // Anchor at first hop's target class
    const firstStep = joinPath[0];
    const firstHopTarget = firstStep.targetClassName;
    const firstHopAlias = firstStep.targetAlias;

    const firstStepRelSelector = firstStepSelectors[0].relationshipClassId;

    const classSelectors = [
      ...firstStepSelectors.map((s) => s.targetClassId),
      ...remainingSelectors.flatMap((s) => [s.relationshipClassId, s.targetClassId]),
    ];
    const instanceFilterClauses = targetQuery.where ? `WHERE ${targetQuery.where}` : "";

    // The inner scan is anchored at the (large) source, but only ever yields a small set of
    // DISTINCT (first-hop class, near-end class) id pairs. Joining that derived table keeps the
    // outer scan anchored at the first hop while still projecting the concrete near-end class.
    const ecsql = `
      SELECT GROUP_CONCAT(DISTINCT ec_classname([reachable].[NearEndClassId], 's.c')), ec_classname([reachable].[FirstStepRelClassId], 's.c'), ${buildClassNameColumns(classSelectors)}
      FROM ${ECSql.createClassSelector(firstHopTarget)} [${firstHopAlias}]
      ${remainingJoins}
      INNER JOIN (
        SELECT [${firstHopAlias}].[ECInstanceId] [FirstHopInstanceId], [${PRIMARY_CLASS_ALIAS}].[ECClassId] [NearEndClassId], ${firstStepRelSelector} [FirstStepRelClassId]
        ${targetQuery.from}
        ${targetQuery.joins.join("\n")}
        ${firstStepJoins}
        ${instanceFilterClauses}
        GROUP BY [${firstHopAlias}].[ECInstanceId], [${PRIMARY_CLASS_ALIAS}].[ECClassId], ${firstStepRelSelector}
      ) [reachable] ON [reachable].[FirstHopInstanceId] = [${firstHopAlias}].[ECInstanceId]
      ${buildWhereClause(joinTargetInstanceFilter)}
      GROUP BY  [reachable].[FirstStepRelClassId], ${buildClassIdColumns(classSelectors)}
    `;

    const allBindings = { ...firstStepBindings, ...remainingBindings, ...targetQuery.bindings };
    return { ecsql, ...(Object.keys(allBindings).length > 0 ? { bindings: allBindings } : {}) };
  },
};

// Replaces INNER JOINs with CROSS JOINs. This can help the query planner choose a
// better execution order for long join chains (3+ steps) where intermediate cardinalities
// vary significantly.
const crossJoinStrategy: ResolutionQueryStrategy = {
  name: "cross-join",
  isApplicable(ctx) {
    return ctx.joinPath.length >= 3;
  },
  async buildQuery(ctx) {
    const { target, primaryClassName, joinPath, schemaProvider, joinTargetInstanceFilter } = ctx;
    const { joins, bindings: joinBindings, selectors } = await resolveJoin(schemaProvider, joinPath);
    const classSelectors = selectors.flatMap((s) => [s.relationshipClassId, s.targetClassId]);
    const crossJoins = joins.replaceAll(/\bINNER\s+JOIN\b/gi, "CROSS JOIN");
    const targetQuery = buildTargetQueryParts(target, { primaryClassName });
    const whereClause = buildWhereClause(targetQuery.where ?? "", joinTargetInstanceFilter);
    const allBindings = { ...joinBindings, ...targetQuery.bindings };
    const ecsql = `
      SELECT GROUP_CONCAT(DISTINCT ec_classname([${PRIMARY_CLASS_ALIAS}].[ECClassId], 's.c')), ${buildClassNameColumns(classSelectors)}
      ${targetQuery.from}
      ${targetQuery.joins.join("\n")}
      ${crossJoins}
      ${whereClause}
      GROUP BY ${buildClassIdColumns(classSelectors)}
    `;
    return { ecsql, ...(Object.keys(allBindings).length > 0 ? { bindings: allBindings } : {}) };
  },
};

const ALL_STRATEGIES: ResolutionQueryStrategy[] = [originalStrategy, rewriteStrategy, crossJoinStrategy];

// --- Query execution ---

function raceQueryExecution({
  executor,
  queries,
}: {
  executor: ECSqlQueryExecutor;
  queries: ECSqlQueryDef[];
}): Observable<ECSqlQueryRow> {
  const streams = queries.map((query) => {
    const reader = executor.createQueryReader(query, { rowFormat: "Indexes" });
    // Calling `return()` on the iterator should cancel the query execution on the backend and free up resources
    return from(reader).pipe(finalize(() => void reader.return?.(undefined)));
  });
  return race(streams);
}

// --- Declaration resolution ---

type FieldsContribution = Awaited<ReturnType<IModelFieldsProvider["getContribution"]>>;

// Validated on intake, so resolution below may assume every declaration's path has at least one step.
function validateContribution(provider: IModelFieldsProvider, contribution: FieldsContribution): FieldsContribution {
  contribution?.relatedProperties?.forEach((declaration, index) => {
    if (declaration.path.length === 0) {
      throw new Error(
        `Provider "${provider.id}" contributed related properties declaration ${index} without path steps.`,
      );
    }
  });
  return contribution;
}

// Validates a custom resolver's paths and makes them honor the declared source class: a broader first-step source is
// narrowed to it, while a source unrelated to it contradicts the declaration.
async function enforceDeclaredSource({
  imodelAccess,
  paths,
  sourceClassName,
}: {
  imodelAccess: ECSchemaProvider;
  paths: readonly ResolvedPath[];
  sourceClassName: EC.FullClassNameDotNotation;
}): Promise<ResolvedPath[]> {
  const enforcedByReturnedSource = new Map<EC.FullClassNameDotNotation, Promise<EC.FullClassNameDotNotation>>();
  const enforce = async (returnedSource: EC.FullClassNameDotNotation) => {
    const enforced = await resolveEffectiveSourceClass(imodelAccess, returnedSource, sourceClassName);
    if (!enforced) {
      throw new Error(
        `Resolved path starts at "${returnedSource}", which is unrelated to the declared source class "${sourceClassName}".`,
      );
    }
    return enforced;
  };
  const enforcedPaths = await Promise.all(
    paths.map(async (resolved) => {
      if (!isNonEmptyArray(resolved.path)) {
        throw new Error("A custom resolver returned a path without steps.");
      }
      const [first, ...rest] = resolved.path;
      const enforced = await getOrCreate({
        map: enforcedByReturnedSource,
        key: first.sourceClassName,
        createFunc: async () => enforce(first.sourceClassName),
      });
      const applicableClasses = await Promise.all(
        resolved.targetClassNames.map(
          async (className) => className === enforced || (await imodelAccess.classDerivesFrom(className, enforced)),
        ),
      );
      const targetClassNames = resolved.targetClassNames.filter((_, index) => applicableClasses[index]);
      if (targetClassNames.length === 0) {
        return undefined;
      }
      return {
        path: enforced === first.sourceClassName ? resolved.path : [{ ...first, sourceClassName: enforced }, ...rest],
        targetClassNames,
      } satisfies ResolvedPath;
    }),
  );
  return enforcedPaths.filter((resolved) => resolved !== undefined);
}

async function resolveDeclarationPaths({
  imodelAccess,
  target,
  declaration,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
  declaration: Pick<RelatedPropertiesDeclaration, "path" | "resolve">;
  queryPaths: DeclarationPathsQuery;
}): Promise<ResolvedPath[]> {
  // The declared first-step source restricts which primary instances the path applies to.
  const sourceClassName = await resolveEffectiveSourceClass(
    imodelAccess,
    target.primaryClass,
    declaration.path[0].sourceClassName,
  );
  if (!sourceClassName) {
    return [];
  }

  if (declaration.resolve) {
    const paths = await declaration.resolve({ imodelAccess, target });
    return enforceDeclaredSource({ imodelAccess, paths, sourceClassName });
  }

  return queryPaths({ target, sourceClassName, path: declaration.path });
}

// Queries the concrete paths of `path` that instances of `target` reach from `sourceClassName`.
async function queryDeclarationPaths({
  imodelAccess,
  target,
  sourceClassName,
  path: declaredPath,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
  sourceClassName: EC.FullClassNameDotNotation;
  path: NonEmptyRelationshipPath;
}): Promise<ResolvedPath[]> {
  const joinPath: JoinRelationshipPath = declaredPath.map((step: RelationshipPath[number], i: number) => ({
    ...step,
    // Queried from the effective source class, so a navigation property declared on it is reachable.
    ...(i === 0 ? { sourceClassName } : undefined),
    sourceAlias: i === 0 ? PRIMARY_CLASS_ALIAS : `s${i - 1}`,
    targetAlias: `s${i}`,
    relationshipAlias: `r${i}`,
    joinType: "inner" as const,
  }));
  const finalStep = joinPath[joinPath.length - 1];
  const hiddenClassesFilter = await ECSql.createHiddenClassesFilter({
    schemaProvider: imodelAccess,
    baseClassName: finalStep.targetClassName,
  });
  const ctx: ResolutionQueryContext = {
    schemaProvider: imodelAccess,
    target,
    primaryClassName: sourceClassName,
    joinPath,
    joinTargetInstanceFilter: hiddenClassesFilter.createWhereClause(finalStep.targetAlias),
  };
  const strategies = ALL_STRATEGIES.filter((s) => s.isApplicable(ctx));
  const queries = await Promise.all(strategies.map(async (s) => s.buildQuery(ctx)));
  const rows = raceQueryExecution({ executor: imodelAccess, queries });
  return lastValueFrom(
    rows.pipe(
      // Each row is one resolved path: [nearEndClasses, step0Rel, step0Target, step1Rel, step1Target, ...].
      // The concrete content-target (near-end) classes are pre-aggregated by the
      // query via `GROUP_CONCAT`. Step target and relationship classes are the concrete classes
      // found in the data, resolved per step.
      map((row) => {
        let colIdx = 0;
        const path = [];
        for (const step of declaredPath) {
          path.push({
            ...step,
            sourceClassName: (colIdx === 0 ? sourceClassName : row[colIdx]) as EC.FullClassNameDotNotation,
            relationshipName: row[++colIdx] as EC.FullClassNameDotNotation,
            targetClassName: row[++colIdx] as EC.FullClassNameDotNotation,
          });
        }
        return {
          // The declared path is validated to be non-empty on intake, and this path has one step per declared step.
          path: toNonEmptyRelationshipPath(path),
          targetClassNames: toSortedUniqueClassNames((row[0] as string).split(",") as EC.FullClassNameDotNotation[]),
        };
      }),
      toArray(),
    ),
  );
}

/**
 * Resolves external providers' related inputs, retaining each declaration's identity.
 * Identical paths share resolution work within a target but keep separate groups.
 * These groups carry no field-shaping members and never seed nested-anchor expansion.
 */
function resolveExternalInputs({
  imodelAccess,
  target,
  externalFieldsProviders,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
  externalFieldsProviders: ExternalFieldsProvider[];
  queryPaths: DeclarationPathsQuery;
}): Observable<ContentSource["resolvedExternalInputs"]> {
  const resolutionCache = new Map<string, Promise<ResolvedPath[]>>();
  return from(externalFieldsProviders).pipe(
    mergeMap((provider) => {
      const declarations: Array<[string, InputPropertyDeclaration]> = Object.entries(provider.inputs ?? {});
      return declarations.flatMap(([inputKey, { related }]) =>
        related ? [{ providerId: provider.id, inputKey, path: related.path }] : [],
      );
    }),
    mergeMap(async ({ providerId, inputKey, path }, index) => ({
      index,
      group: {
        providerId,
        inputKey,
        paths: await getOrCreate({
          map: resolutionCache,
          key: serializeRelationshipPath({ path, includeInstanceFilters: true }),
          createFunc: async () => resolveDeclarationPaths({ imodelAccess, target, declaration: { path }, queryPaths }),
        }),
      },
    })),
    toArray(),
    map((groups) => groups.sort((a, b) => a.index - b.index).map(({ group }) => group)),
  );
}

// --- Target resolution ---

// Enumerates the concrete primary classes present under the target's `primaryClass`.
// A leaf class (no derived classes) can only ever resolve to itself, so the scan is skipped
// and `[primaryClass]` is returned. Otherwise the data-driven distinct-class scan runs.
async function resolvePrimaryClasses({
  imodelAccess,
  target,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
}): Promise<EC.FullClassNameDotNotation[]> {
  const primaryClass = await getClass(imodelAccess, target.primaryClass);
  if (primaryClass.getDerivedClassNames().length === 0) {
    return [target.primaryClass];
  }

  const reader = imodelAccess.createQueryReader(buildPrimaryEnumerationQuery(target), { rowFormat: "Indexes" });
  const classNames: EC.FullClassNameDotNotation[] = [];
  for await (const row of reader) {
    classNames.push(row[0] as EC.FullClassNameDotNotation);
  }
  return toSortedUniqueClassNames(classNames);
}

/** The final, serializable shape of a resolved declaration group (nested or not). */
type ResolvedDeclarationGroupOutput = ContentSource["resolvedDeclarations"][number];

/** A provider declaration resolved directly against a target, paired with its provenance. */
interface BaseGroupResolution {
  providerId: IModelFieldsProvider["id"];
  providerIdx: number;
  declarationIndex: number;
  declaration: RelatedPropertiesDeclaration;
  paths: ResolvedPath[];
}

/**
 * Resolves the base (non-nested) declaration groups for a target directly — one per provider
 * declaration that produced concrete paths. Providers and declarations resolve concurrently; the
 * final sort restores provider/declaration order regardless of async completion timing.
 */
function resolveBaseGroups({
  imodelAccess,
  providers,
  target,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  providers: IModelFieldsProvider[];
  target: ContentTarget;
  queryPaths: DeclarationPathsQuery;
}): Observable<BaseGroupResolution[]> {
  return from(providers).pipe(
    mergeMap(async (provider, providerIdx) => ({
      provider,
      providerIdx,
      contribution: validateContribution(provider, await provider.getContribution({ imodelAccess, target })),
    })),
    mergeMap(({ provider, providerIdx, contribution }) => {
      if (!contribution?.relatedProperties) {
        return [];
      }
      return from(contribution.relatedProperties).pipe(
        mergeMap(async (declaration, declarationIndex) => ({
          providerId: provider.id,
          providerIdx,
          declarationIndex,
          declaration,
          paths: await resolveDeclarationPaths({ imodelAccess, target, declaration, queryPaths }),
        })),
      );
    }),
    filter((group) => group.paths.length > 0),
    toArray(),
    map((groups) => groups.sort((a, b) => a.providerIdx - b.providerIdx || a.declarationIndex - b.declarationIndex)),
  );
}

/**
 * Combines two optional cardinality hints of segments making up a longer path. The full path's
 * cardinality is the product of its segments, so `"many"` on either side makes the full path
 * `"many"`, while `"one"` requires **both** sides to promise it. When either side is unhinted the
 * result is `undefined` — a `"one"` promise can't be made for a chain containing an unhinted
 * (possibly many) segment, so consumers fall back to schema-multiplicity inspection of the full
 * path, exactly as for a hint-less base declaration (see `ResolvedDeclarationGroup.nested`).
 */
function combineCardinalityHint(
  a: CardinalityHint | undefined,
  b: CardinalityHint | undefined,
): CardinalityHint | undefined {
  if (a === "many" || b === "many") {
    return "many";
  }
  return a === "one" && b === "one" ? "one" : undefined;
}

/**
 * Creates the nested-expansion queue entries for a declaration: one per anchor step. An anchor step is one
 * that loads all properties of its target instance:
 * - the final step, when the declaration omits `properties`;
 * - otherwise, each step whose `target` selects `"all"` or an `exclude` subset.
 *
 * Anchors are taken from the declared path, so every concrete class found below a declared step shares one
 * anchor. Each entry also carries the concrete prefixes of `paths` up to its anchor step, so nested paths are
 * only accepted through concrete classes the declaration actually reached. A custom `resolve` returns paths
 * that don't necessarily follow the declared steps, so each of its resolved paths anchors on its own concrete
 * classes instead, skipping anchor steps outside the path.
 */
function createNestedQueueEntries(props: {
  declaration: RelatedPropertiesDeclaration;
  /**
   * The declaration's full declared path from the original target, including the parent's prefix for a nested
   * declaration. `undefined` for a declaration with a custom `resolve`.
   */
  declaredPath: RelationshipPath | undefined;
  /** The declaration's resolved paths. Used for anchors only when `declaredPath` is `undefined`. */
  paths: ResolvedPath[];
  /**
   * Number of prefix steps before the declaration's own steps, which translates its
   * `properties[].stepIndex` into indices of the full path. `0` for a direct declaration.
   */
  stepIndexOffset: number;
  /** The branch's cycle guard, carried over to the created entries. */
  appliedPairs: ReadonlySet<string>;
  /** Combined cardinality hint of `paths`, carried over to the created entries. */
  parentCardinalityHint: CardinalityHint | undefined;
  /** Category context inherited from the parent, extended per entry by `createNestedCategoryContext`. */
  categoryContext: CategoryContext;
}): NestedQueueEntry[] {
  const { declaration, declaredPath, paths, stepIndexOffset, appliedPairs, parentCardinalityHint } = props;
  if (declaration.loading === "deferred") {
    return [];
  }
  const specAnchorIndices = declaration.properties
    ?.filter((spec) => {
      const selection = spec.target?.select;
      return selection === "all" || (typeof selection === "object" && "exclude" in selection);
    })
    .map((spec) => stepIndexOffset + spec.stepIndex);
  const entries: NestedQueueEntry[] = [];
  for (const path of declaredPath ? [declaredPath] : paths.map((resolved) => resolved.path)) {
    const anchorIndices = specAnchorIndices ?? [path.length - 1];
    for (const anchorIdx of anchorIndices) {
      if (anchorIdx < 0 || anchorIdx >= path.length) {
        continue;
      }
      entries.push({
        prefixSteps: path.slice(0, anchorIdx + 1),
        anchorClassName: path[anchorIdx].targetClassName,
        allowedPrefixes: declaredPath ? createAllowedPrefixes(paths, anchorIdx + 1) : undefined,
        appliedPairs,
        parentCardinalityHint,
        categoryContext: createNestedCategoryContext({
          declaration,
          stepIndexOffset,
          anchorStepIndex: anchorIdx,
          inheritedContext: props.categoryContext,
        }),
      });
    }
  }
  return entries;
}

/** Concrete path prefixes, keyed by `serializePrefix`, mapped to the primary classes that reach them. */
type AllowedPrefixes = ReadonlyMap<string, ReadonlySet<EC.FullClassNameDotNotation>>;

function serializePrefix(path: RelationshipPath, length: number): string {
  return serializeRelationshipPath({ path: path.slice(0, length), includeInstanceFilters: true });
}

function createAllowedPrefixes(paths: ResolvedPath[], prefixLength: number): AllowedPrefixes {
  const result = new Map<string, Set<EC.FullClassNameDotNotation>>();
  for (const { path, targetClassNames } of paths) {
    const classes = getOrCreate({ map: result, key: serializePrefix(path, prefixLength), createFunc: () => new Set() });
    targetClassNames.forEach((className) => classes.add(className));
  }
  return result;
}

/**
 * Keeps the paths whose first `prefixLength` steps match an allowed prefix, narrowing their primary classes
 * to the ones reaching that prefix. Returns new objects rather than modifying `paths`, which may be shared
 * through the resolution cache.
 */
function filterByAllowedPrefixes(
  paths: ResolvedPath[],
  prefixLength: number,
  allowedPrefixes: AllowedPrefixes,
): ResolvedPath[] {
  return paths.flatMap((resolved) => {
    const allowedClasses = allowedPrefixes.get(serializePrefix(resolved.path, prefixLength));
    const targetClassNames = allowedClasses
      ? resolved.targetClassNames.filter((className) => allowedClasses.has(className))
      : [];
    if (targetClassNames.length === 0) {
      return [];
    }
    return targetClassNames.length === resolved.targetClassNames.length
      ? [resolved]
      : [{ ...resolved, targetClassNames }];
  });
}

function createNestedCategoryContext(props: {
  declaration: RelatedPropertiesDeclaration;
  stepIndexOffset: number;
  anchorStepIndex: number;
  inheritedContext: CategoryContext;
}): CategoryContext {
  const { declaration, stepIndexOffset, anchorStepIndex, inheritedContext } = props;
  const selections = declaration.properties ?? [
    { stepIndex: anchorStepIndex - stepIndexOffset, target: { select: "all" } },
  ];
  return buildCategoryContext({
    inheritedContext,
    properties: selections,
    relationshipMeaning: declaration.relationshipMeaning ?? "relatedInstance",
    stepIndexOffset,
    include: (entry) => entry.stepIndex <= anchorStepIndex,
  });
}

/** Keys a `(providerId, anchor class)` pair for the nested-expansion cycle guard and contribution memoization. */
function providerAnchorKey(providerId: string, anchorClassName: string): string {
  return `${providerId}#${anchorClassName}`;
}

/** A pending nested-expansion seed: a prefix ending at an anchor class. */
interface NestedQueueEntry {
  /**
   * Path steps from the original target up to and including the anchor step. Declared steps, except below a
   * custom `resolve`, where they're the concrete steps it returned.
   */
  prefixSteps: RelationshipPath;
  anchorClassName: EC.FullClassNameDotNotation;
  /**
   * Concrete prefixes the parent declaration resolved through. Nested paths resolved from the declared
   * `prefixSteps` are only accepted through one of them. `undefined` when `prefixSteps` are already concrete.
   */
  allowedPrefixes: AllowedPrefixes | undefined;
  /** `(providerId, anchorClassName)` pairs already applied earlier on this branch (cycle guard). */
  appliedPairs: ReadonlySet<string>;
  /** Combined cardinality hint of the path up to and including the anchor's producing declaration. */
  parentCardinalityHint: CardinalityHint | undefined;
  categoryContext: CategoryContext;
}

const EMPTY_APPLIED_PAIRS: ReadonlySet<string> = new Set();

/**
 * Applies `applyRecursively` providers on the anchors of `baseGroups`, recursively and breadth-first.
 * Expansion stops when a nested declaration resolves to no instances or the `(provider, anchor class)` cycle
 * guard detects a repeated branch. The guard uses declared anchor classes, so distinct concrete subclasses
 * below the same declared step don't count as distinct anchors. Nested declarations are resolved as a full
 * path (`prefixSteps + declaration.path`) from the original target, so its instance IDs and filter scope
 * every nested level.
 */
async function resolveNestedGroups({
  imodelAccess,
  target,
  nestedProviders,
  baseGroups,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
  nestedProviders: IModelFieldsProvider[];
  baseGroups: BaseGroupResolution[];
  queryPaths: DeclarationPathsQuery;
}): Promise<ResolvedDeclarationGroupOutput[]> {
  if (nestedProviders.length === 0) {
    return [];
  }

  // Memoized per (providerId, anchor class) — many parent paths, even across expansion levels, share
  // the same anchor class.
  const contributionCache = new Map<string, Promise<FieldsContribution>>();
  const getNestedContribution = async (
    provider: IModelFieldsProvider,
    anchorClassName: EC.FullClassNameDotNotation,
  ) => {
    const key = providerAnchorKey(provider.id, anchorClassName);
    let cached = contributionCache.get(key);
    if (!cached) {
      // The synthesized target identifies the anchor class only. Resolving the full path against the
      // original target below preserves its instance IDs and filter.
      cached = provider
        .getContribution({ imodelAccess, target: { primaryClass: anchorClassName } })
        .then((contribution) => validateContribution(provider, contribution));
      contributionCache.set(key, cached);
    }
    return cached;
  };

  // Memoized per full (serialized) declared path — distinct branches can re-derive an identical
  // prefix + suffix combination.
  const resolutionCache = new Map<string, Promise<ResolvedPath[]>>();
  const resolveFullPath = async (fullPath: NonEmptyRelationshipPath): Promise<ResolvedPath[]> => {
    const key = serializeRelationshipPath({ path: fullPath, includeInstanceFilters: true });
    let cached = resolutionCache.get(key);
    if (!cached) {
      // Resolve from the original target rather than the anchor class so its instance IDs and filter
      // constrain the complete relationship chain.
      cached = resolveDeclarationPaths({ imodelAccess, target, declaration: { path: fullPath }, queryPaths });
      resolutionCache.set(key, cached);
    }
    return cached;
  };

  // Seed the queue from every base group's anchors.
  let queue: NestedQueueEntry[] = baseGroups.flatMap((group) =>
    createNestedQueueEntries({
      declaration: group.declaration,
      declaredPath: group.declaration.resolve ? undefined : group.declaration.path,
      paths: group.paths,
      stepIndexOffset: 0,
      appliedPairs: EMPTY_APPLIED_PAIRS,
      parentCardinalityHint: group.declaration.cardinalityHint,
      categoryContext: [],
    }),
  );

  // Merged discoveries across all expansion levels, keyed by `(providerId, declarationIndex,
  // anchorClassName, prefixStepCount, categoryContext)` in deterministic (breadth-first, then provider order, then
  // declaration order) first-discovery order. Distinct branches reaching the same anchor class at the
  // same prefix depth merge into one group, de-duplicated by serialized path. Contexts that only differ in meanings
  // that don't affect placement (see `getCategoryContextKey`) share a group, which keeps the first one's context.
  interface MergedNestedGroup {
    providerId: IModelFieldsProvider["id"];
    declarationIndex: number;
    anchorClassName: EC.FullClassNameDotNotation;
    prefixStepCount: number;
    categoryContext: CategoryContext;
    effectiveCardinalityHint: CardinalityHint | undefined;
    pathsByKey: Map<string, ResolvedPath>;
  }
  const groupsByKey = new Map<string, MergedNestedGroup>();

  // Breadth-first: every entry at the current depth is expanded (all opted-in providers × all their
  // declarations) before the next depth's entries (seeded from this depth's results) are processed.
  // Work within a level runs concurrently (`Promise.all`), but `Promise.all` always resolves to an
  // array in input order regardless of completion timing, so flattening the nested `Promise.all`
  // results (entry order, then provider order, then declaration order) yields the same discovery order
  // on every run — the ordering `resolveTarget` (and its callers) rely on for cacheable sources.
  while (queue.length > 0) {
    const currentLevel = queue;
    queue = [];

    const perEntry = await Promise.all(
      currentLevel.map(async (entry) => {
        const perProvider = await Promise.all(
          nestedProviders.map(async (provider) => {
            const pairKey = providerAnchorKey(provider.id, entry.anchorClassName);
            if (entry.appliedPairs.has(pairKey)) {
              // Cycle guard: this (provider, anchor class) pair already applied earlier on this branch.
              return [];
            }
            const contribution = await getNestedContribution(provider, entry.anchorClassName);
            if (!contribution?.relatedProperties) {
              return [];
            }
            const perDeclaration = await Promise.all(
              contribution.relatedProperties.map(async (declaration, declarationIndex) => {
                // Custom resolvers receive only the synthesized anchor target and cannot constrain
                // results through the prefix from the original target. Their directly resolved
                // paths may still anchor contributions from other providers.
                if (declaration.resolve) {
                  return undefined;
                }
                const effectiveSource = await resolveEffectiveSourceClass(
                  imodelAccess,
                  entry.anchorClassName,
                  declaration.path[0].sourceClassName,
                );
                if (!effectiveSource) {
                  return undefined;
                }
                // Typing the anchor step at a narrower declared source restricts the join to it and makes
                // that class's navigation properties reachable.
                const lastPrefixIndex = entry.prefixSteps.length - 1;
                // Ends with the non-empty declared path.
                const declaredPath = toNonEmptyRelationshipPath([
                  ...entry.prefixSteps.map((step, i) =>
                    i === lastPrefixIndex ? { ...step, targetClassName: effectiveSource } : step,
                  ),
                  ...declaration.path,
                ]);
                const resolvedPaths = await resolveFullPath(declaredPath);
                const paths = entry.allowedPrefixes
                  ? filterByAllowedPrefixes(resolvedPaths, entry.prefixSteps.length, entry.allowedPrefixes)
                  : resolvedPaths;
                if (paths.length === 0) {
                  return undefined;
                }
                return { provider, declaration, declarationIndex, paths, declaredPath, pairKey, entry };
              }),
            );
            return perDeclaration.filter((r): r is NonNullable<typeof r> => r !== undefined);
          }),
        );
        return perProvider.flat();
      }),
    );

    for (const { provider, declaration, declarationIndex, paths, declaredPath, pairKey, entry } of perEntry.flat()) {
      const effectiveCardinalityHint = combineCardinalityHint(entry.parentCardinalityHint, declaration.cardinalityHint);
      const groupKey = JSON.stringify([
        provider.id,
        declarationIndex,
        entry.anchorClassName,
        entry.prefixSteps.length,
        getCategoryContextKey(entry.categoryContext),
      ]);
      let merged = groupsByKey.get(groupKey);
      if (!merged) {
        merged = {
          providerId: provider.id,
          declarationIndex,
          anchorClassName: entry.anchorClassName,
          prefixStepCount: entry.prefixSteps.length,
          categoryContext: entry.categoryContext,
          effectiveCardinalityHint,
          pathsByKey: new Map(),
        };
        groupsByKey.set(groupKey, merged);
      } else {
        merged.effectiveCardinalityHint = combineCardinalityHint(
          merged.effectiveCardinalityHint,
          effectiveCardinalityHint,
        );
      }
      for (const resolved of paths) {
        const pathKey = serializeRelationshipPath({ path: resolved.path, includeInstanceFilters: true });
        const existing = merged.pathsByKey.get(pathKey);
        // Branches can accept the same path for different primary classes.
        merged.pathsByKey.set(
          pathKey,
          existing
            ? {
                ...existing,
                targetClassNames: toSortedUniqueClassNames([
                  ...existing.targetClassNames,
                  ...resolved.targetClassNames,
                ]),
              }
            : resolved,
        );
      }

      // Enqueue this group's own anchors for the next expansion level, extending the branch's
      // applied-pairs guard. No depth limit — expansion stops only when a level yields nothing.
      const nextAppliedPairs = new Set(entry.appliedPairs);
      nextAppliedPairs.add(pairKey);
      queue.push(
        ...createNestedQueueEntries({
          declaration,
          declaredPath,
          paths,
          stepIndexOffset: entry.prefixSteps.length,
          appliedPairs: nextAppliedPairs,
          parentCardinalityHint: effectiveCardinalityHint,
          categoryContext: entry.categoryContext,
        }),
      );
    }
  }

  return [...groupsByKey.values()].map((merged) => ({
    providerId: merged.providerId,
    declarationIndex: merged.declarationIndex,
    paths: [...merged.pathsByKey.values()],
    nested: {
      anchorClassName: merged.anchorClassName,
      prefixStepCount: merged.prefixStepCount,
      categoryContext: merged.categoryContext,
      ...(merged.effectiveCardinalityHint !== undefined
        ? { effectiveCardinalityHint: merged.effectiveCardinalityHint }
        : {}),
    },
  }));
}

function resolveTarget({
  imodelAccess,
  providers,
  externalFieldsProviders,
  target,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  providers: IModelFieldsProvider[];
  externalFieldsProviders: ExternalFieldsProvider[];
  target: ContentTarget;
  queryPaths: DeclarationPathsQuery;
}): Observable<ContentSource> {
  const resolvedPrimaryClasses = from(resolvePrimaryClasses({ imodelAccess, target }));
  const nestedProviders = providers.filter((provider) => provider.applyRecursively === true);
  const startPathsAtConstraints = createPathStartNormalizer(imodelAccess, target);
  const resolvedDeclarations = resolveBaseGroups({ imodelAccess, providers, target, queryPaths }).pipe(
    mergeMap(async (baseGroups): Promise<ResolvedDeclarationGroupOutput[]> => {
      const nestedGroups = await resolveNestedGroups({ imodelAccess, target, nestedProviders, baseGroups, queryPaths });
      // Base groups first (provider then declaration order), followed by nested groups in their
      // breadth-first discovery order (shallower anchors first) — see `ContentSource.resolvedDeclarations`.
      // Nested paths are resolved from their prefixes' declared source classes, so paths are moved to
      // constraint classes only after nested expansion.
      return Promise.all(
        [
          ...baseGroups.map(({ providerId, declarationIndex, paths }) => ({ providerId, declarationIndex, paths })),
          ...nestedGroups,
        ].map(async (group) => ({ ...group, paths: await startPathsAtConstraints(group.paths) })),
      );
    }),
  );
  const resolvedExternalInputs = resolveExternalInputs({
    imodelAccess,
    target,
    externalFieldsProviders,
    queryPaths,
  }).pipe(
    mergeMap(async (groups) =>
      Promise.all(groups.map(async (group) => ({ ...group, paths: await startPathsAtConstraints(group.paths) }))),
    ),
  );
  return forkJoin({ target: of(target), resolvedPrimaryClasses, resolvedDeclarations, resolvedExternalInputs });
}

/**
 * Returns the class the step's relationship allows at the step's starting end — from the source constraint for
 * a forward step, the target constraint for a reversed one: its abstract class, or its only class. Returns
 * `undefined` when there's no such single class.
 *
 * @throws if the step's relationship isn't a relationship class.
 */
async function getStepSourceConstraintClassName(
  schemaProvider: ECSchemaProvider,
  step: Pick<RelationshipPath[number], "relationshipName" | "relationshipReverse">,
): Promise<EC.FullClassNameDotNotation | undefined> {
  const relationship = await getClass(schemaProvider, step.relationshipName);
  if (!relationship.isRelationshipClass()) {
    throw new Error(`Class "${step.relationshipName}" is not a relationship class.`);
  }
  const constraint = step.relationshipReverse ? relationship.target : relationship.source;
  if (constraint.abstractConstraint) {
    return constraint.abstractConstraint.fullName;
  }
  return constraint.constraintClasses.length === 1 ? constraint.constraintClasses[0].fullName : undefined;
}

/**
 * Creates a function that starts resolved paths at their first relationship's constraint class (see
 * `getStepSourceConstraintClassName`), so a relationship path resolved for different targets gets the same
 * description.
 *
 * Returns new objects rather than modifying `paths`, which may be shared through the resolution cache.
 */
function createPathStartNormalizer(
  schemaProvider: ECSchemaProvider,
  target: ContentTarget,
): (paths: ResolvedPath[]) => Promise<ResolvedPath[]> {
  const constraintClasses = new Map<string, Promise<EC.FullClassNameDotNotation | undefined>>();
  return async (paths) =>
    Promise.all(
      paths.map(async (resolved): Promise<ResolvedPath> => {
        const [firstStep, ...otherSteps] = resolved.path;
        const constraintClassName = await getOrCreate({
          map: constraintClasses,
          key: JSON.stringify([firstStep.relationshipName, !!firstStep.relationshipReverse]),
          createFunc: async () => getStepSourceConstraintClassName(schemaProvider, firstStep),
        });
        if (!constraintClassName || constraintClassName === firstStep.sourceClassName) {
          return resolved;
        }
        // A path that doesn't start at the target's class starts at its subclass: one it was declared for (see
        // `resolveEffectiveSourceClass`) or a custom `resolve` returned. That class restricts the primary
        // instances the path applies to, so it's only replaced by a constraint class deriving from it, which
        // restricts them further.
        if (
          firstStep.sourceClassName !== target.primaryClass &&
          !(await schemaProvider.classDerivesFrom(constraintClassName, firstStep.sourceClassName))
        ) {
          return resolved;
        }
        return { ...resolved, path: [{ ...firstStep, sourceClassName: constraintClassName }, ...otherSteps] };
      }),
    );
}

// --- Overlap detection ---

/**
 * Yields every pair of sources that could share an instance, each pair once, in `(i, j)` order. An
 * instance has exactly one concrete class, so two sources can only share one when they resolved the
 * same class name — no hierarchy lookup needed, just an index from class name to source indices.
 */
function* iterateCandidatePairs(sources: readonly ContentSource[]): Generator<[i: number, j: number]> {
  // `resolvedPrimaryClasses` holds the *concrete* class of every instance a target reaches (enumerated
  // with `GROUP BY ECClassId`, so a target on `bis.Element` lists `bis.PhysicalObject`, never
  // `bis.Element` itself), which is what makes the name-only index below sufficient.
  const sourcesByClass = new Map<EC.FullClassNameDotNotation, number[]>();
  for (const [index, source] of sources.entries()) {
    for (const className of source.resolvedPrimaryClasses) {
      getOrCreate({ map: sourcesByClass, key: className, createFunc: () => [] }).push(index);
    }
  }
  // Two sources may share more than one class; check each such pair only once. Indices were pushed in
  // ascending source order, so `indices[a] < indices[b]` already holds.
  const seen = new Set<string>();
  for (const indices of sourcesByClass.values()) {
    for (let a = 0; a < indices.length; ++a) {
      for (let b = a + 1; b < indices.length; ++b) {
        const key = `${indices[a]},${indices[b]}`;
        if (!seen.has(key)) {
          seen.add(key);
          yield [indices[a], indices[b]];
        }
      }
    }
  }
}

// One instance of `a`'s primary class that also satisfies `b`'s scope, if any. Anchored at `a` so
// the outer scan can reuse `a`'s own instance-id join / filter; `b`'s scope is checked via a
// subquery, built at a distinct alias so both targets' `instanceIds` joins/bindings can coexist.
function buildOverlapQuery(a: ContentTarget, b: ContentTarget): ECSqlQueryDef {
  /** The distinct alias used for the "other" target's scope in an overlap-check query's inner subquery. */
  const OVERLAP_OTHER_ALIAS = `${ECSQL_PREFIX}other`;

  const outerQuery = buildTargetQueryParts(a);
  const innerQuery = buildTargetQueryParts(b, { primaryAlias: OVERLAP_OTHER_ALIAS });
  const outerSource = namespaceBindings({
    sql: [outerQuery.from, ...outerQuery.joins].join("\n"),
    bindings: outerQuery.bindings ?? {},
    prefix: "outer_",
  });
  const outerWhere = namespaceBindings({
    sql: outerQuery.where ?? "",
    bindings: outerQuery.bindings ?? {},
    prefix: "outer_",
  });
  const innerSource = namespaceBindings({
    sql: [innerQuery.from, ...innerQuery.joins].join("\n"),
    bindings: innerQuery.bindings ?? {},
    prefix: "inner_",
  });
  const innerWhere = namespaceBindings({
    sql: innerQuery.where ?? "",
    bindings: innerQuery.bindings ?? {},
    prefix: "inner_",
  });
  const ecsql = `
    SELECT [${PRIMARY_CLASS_ALIAS}].[ECInstanceId]
    ${outerSource.sql}
    WHERE ${outerWhere.sql ? `(${outerWhere.sql}) AND ` : ""}[${PRIMARY_CLASS_ALIAS}].[ECInstanceId] IN (
      SELECT [${OVERLAP_OTHER_ALIAS}].[ECInstanceId]
      ${innerSource.sql}
      ${innerWhere.sql ? `WHERE ${innerWhere.sql}` : ""}
    )
    LIMIT 1
  `;
  const bindings = { ...outerSource.bindings, ...innerSource.bindings };
  Object.assign(bindings, outerWhere.bindings, innerWhere.bindings);
  return { ecsql, ...(Object.keys(bindings).length > 0 ? { bindings } : {}) };
}

/**
 * Emits an instance id shared by `a` and `b`'s scopes, or nothing when their scopes are disjoint.
 *
 * Returned as an `Observable` rather than a `Promise` so `assertNoOverlappingSources` can race every
 * candidate pair and, on unsubscribing after the first hit, cancel every other pair's still-running
 * query via `finalize`.
 */
function findOverlappingInstanceId({
  imodelAccess,
  a,
  b,
}: {
  imodelAccess: ECSqlQueryExecutor;
  a: ContentTarget;
  b: ContentTarget;
}): Observable<Id64String> {
  // Empty or disjoint ID sets prove that the scopes cannot overlap. A non-empty intersection does
  // not prove overlap: the IDs may not exist, belong to another concrete class, or be excluded by a
  // target filter, so every possible positive overlap must still be checked by ECSQL.
  if (a.instanceIds?.length === 0 || b.instanceIds?.length === 0) {
    return EMPTY;
  }
  if (a.instanceIds && b.instanceIds) {
    const bIds = new Set(b.instanceIds);
    const sharedId = a.instanceIds.find((id) => bIds.has(id));
    if (sharedId === undefined) {
      return EMPTY;
    }
  }

  // A query is required for every possible positive overlap so it can verify complete class and filter
  // scopes, including instance existence and membership in the selected class.
  const reader = imodelAccess.createQueryReader(buildOverlapQuery(a, b), { rowFormat: "Indexes" });
  return from(reader).pipe(
    map((row) => row[0] as Id64String),
    finalize(() => void reader.return?.(undefined)),
  );
}

/**
 * Throws when two resolved sources' targets can reach the same instance. Silently letting it
 * through would either emit the instance twice (unsorted paging) or throw later from
 * `mergeGroupValues` on a duplicated direct selector (sorted paging) — and de-duplicating would
 * drop one source's related properties for that instance. Only pairs that resolved a common concrete
 * class are checked (see `iterateCandidatePairs`); their checks run concurrently up to
 * `QUERY_CONCURRENCY`, and `take(1)` stops at the first confirmed overlap, cancelling the rest.
 */
async function assertNoOverlappingSources({
  imodelAccess,
  sources,
}: {
  imodelAccess: ECSqlQueryExecutor;
  sources: ContentSource[];
}): Promise<void> {
  const overlap = await lastValueFrom(
    from(iterateCandidatePairs(sources)).pipe(
      mergeMap(
        ([i, j]) =>
          findOverlappingInstanceId({ imodelAccess, a: sources[i].target, b: sources[j].target }).pipe(
            map((overlapId) => ({ i, j, overlapId })),
          ),
        QUERY_CONCURRENCY,
      ),
      take(1),
    ),
    { defaultValue: undefined },
  );
  if (overlap) {
    throw new Error(
      `Content targets #${overlap.i} (${sources[overlap.i].target.primaryClass}) and #${overlap.j} (${sources[overlap.j].target.primaryClass}) overlap: instance ${overlap.overlapId} is in both. Merge the targets or make their scopes disjoint.`,
    );
  }
}

// --- Public entry point ---

export async function resolveContentSourcesImpl(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  targets: ContentTarget[];
  imodelFieldsProviders: IModelFieldsProvider[];
  externalFieldsProviders: ExternalFieldsProvider[];
}): Promise<ContentSource[]> {
  validateExternalInputs(props.externalFieldsProviders);
  if (props.targets.length === 0) {
    return [];
  }

  const pathsQueries = await createDeclarationPathsQueries({
    imodelAccess: props.imodelAccess,
    targets: props.targets,
    queryPaths: queryDeclarationPaths,
  });
  return lastValueFrom(
    from(props.targets).pipe(
      mergeMap((target, idx) =>
        resolveTarget({
          imodelAccess: props.imodelAccess,
          providers: props.imodelFieldsProviders,
          externalFieldsProviders: props.externalFieldsProviders,
          target,
          queryPaths: pathsQueries[idx],
        }).pipe(map((source) => ({ source, idx }))),
      ),
      toArray(),
      map((items) => {
        items.sort((a, b) => a.idx - b.idx);
        return items.map(({ source }) => source);
      }),
      mergeMap(async (sources) => {
        await assertNoOverlappingSources({ imodelAccess: props.imodelAccess, sources });
        return sources;
      }),
    ),
  );
}
