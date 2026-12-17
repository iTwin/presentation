/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { ECSql, getClass } from "@itwin/presentation-shared";
import { getOrCreate, PRIMARY_CLASS_ALIAS } from "../InternalUtils.js";
import { serializeRelationshipPath } from "../model/Utils.js";
import { buildTargetQueryParts, createTargetFromClause } from "../query/TargetQuery.js";

import type { Id64String } from "@itwin/core-bentley";
import type { EC, ECSchemaProvider, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentTarget, NonEmptyRelationshipPath, ResolvedPath } from "../ContentTarget.js";

/** Queries a declaration's paths for a target, from the declaration's effective source class. */
export type DeclarationPathsQuery = (props: {
  target: ContentTarget;
  sourceClassName: EC.FullClassNameDotNotation;
  path: NonEmptyRelationshipPath;
}) => Promise<ResolvedPath[]>;

/** Queries the concrete paths of `path` that instances of `target` reach from `sourceClassName`. */
type PathsQuery = (props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  target: ContentTarget;
  sourceClassName: EC.FullClassNameDotNotation;
  path: NonEmptyRelationshipPath;
}) => Promise<ResolvedPath[]>;

// The class followed by its base classes.
function getClassChain(ecClass: EC.Class): EC.FullClassNameDotNotation[] {
  const chain: EC.FullClassNameDotNotation[] = [];
  for (let current: EC.Class | undefined = ecClass; current; current = current.baseClass) {
    chain.push(current.fullName);
  }
  return chain;
}

/**
 * Creates a paths query for each target. Targets of sibling entity classes are grouped, and targets of a group
 * share a batched query (see `createBatchedPathsQuery`). Other targets query their paths on their own. Targets of
 * a group share a root class and either all have instance IDs or none do. Targets of the same or related classes
 * aren't grouped, since resolved paths are split by class. Targets with instance filters aren't grouped either,
 * since a filter may use properties of the target's own class.
 */
export async function createDeclarationPathsQueries({
  imodelAccess,
  targets,
  queryPaths,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  targets: ContentTarget[];
  queryPaths: PathsQuery;
}): Promise<DeclarationPathsQuery[]> {
  const classes = await Promise.all(targets.map(async (target) => getClass(imodelAccess, target.primaryClass)));
  const groups = new Map<string, Array<{ idx: number; chain: EC.FullClassNameDotNotation[] }>>();
  targets.forEach((target, idx) => {
    if (!target.instanceFilter && classes[idx].isEntityClass()) {
      const chain = getClassChain(classes[idx]);
      const key = JSON.stringify([chain[chain.length - 1], !!target.instanceIds]);
      getOrCreate({ map: groups, key, createFunc: () => [] }).push({ idx, chain });
    }
  });

  const queries: DeclarationPathsQuery[] = targets.map(() => async (props) => queryPaths({ imodelAccess, ...props }));
  for (const members of groups.values()) {
    const memberCounts = new Map<EC.FullClassNameDotNotation, number>();
    members.forEach(({ chain: [className] }) => memberCounts.set(className, (memberCounts.get(className) ?? 0) + 1));
    const relatedClasses = new Set<EC.FullClassNameDotNotation>();
    for (const {
      chain: [className, ...baseClassNames],
    } of members) {
      const memberBaseClassNames = baseClassNames.filter((name) => memberCounts.has(name));
      if (memberCounts.get(className) !== 1 || memberBaseClassNames.length > 0) {
        relatedClasses.add(className);
      }
      memberBaseClassNames.forEach((name) => relatedClasses.add(name));
    }
    const siblings = members.filter(({ chain: [className] }) => !relatedClasses.has(className));
    if (siblings.length > 1) {
      const query = createBatchedPathsQuery({
        imodelAccess,
        queryPaths,
        targets: siblings.map(({ idx }) => targets[idx]),
        rootClassName: members[0].chain[members[0].chain.length - 1],
      });
      siblings.forEach(({ idx }) => (queries[idx] = query));
    }
  }
  return queries;
}

/**
 * Creates a paths query shared by targets of sibling classes. Requests for the same path are collected until the
 * next timer tick and resolved with one query from the nearest common base class of their source classes, filtered
 * to those classes. The resolved paths are then split by source class.
 */
function createBatchedPathsQuery({
  imodelAccess,
  queryPaths,
  targets,
  rootClassName,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  queryPaths: PathsQuery;
  targets: ContentTarget[];
  rootClassName: EC.FullClassNameDotNotation;
}): DeclarationPathsQuery {
  let validInstanceIds: Promise<Id64String[] | undefined> | undefined;

  async function queryBatch(
    path: NonEmptyRelationshipPath,
    requests: Map<EC.FullClassNameDotNotation, ContentTarget>,
  ): Promise<Map<EC.FullClassNameDotNotation, ResolvedPath[]>> {
    const instanceIds =
      requests.size > 1 && targets[0].instanceIds
        ? await (validInstanceIds ??= queryValidInstanceIds({ imodelAccess, targets, rootClassName }))
        : undefined;
    if (requests.size === 1 || (targets[0].instanceIds && !instanceIds)) {
      return new Map(
        await Promise.all(
          [...requests].map(
            async ([sourceClassName, target]) =>
              [sourceClassName, await queryPaths({ imodelAccess, target, sourceClassName, path })] as const,
          ),
        ),
      );
    }
    const sourceClassNames = [...requests.keys()];
    const chains = await Promise.all(
      sourceClassNames.map(async (className) => getClassChain(await getClass(imodelAccess, className))),
    );
    // Sibling classes share at least the root class.
    const commonBaseClassName = chains[0].find((className) => chains.every((chain) => chain.includes(className)))!;
    const paths = await queryPaths({
      imodelAccess,
      target: {
        primaryClass: commonBaseClassName,
        ...(instanceIds ? { instanceIds } : undefined),
        instanceFilter: {
          expression: `[${PRIMARY_CLASS_ALIAS}].[ECClassId] IS (${sourceClassNames.map((className) => ECSql.createClassSelector(className)).join(", ")})`,
        },
      },
      sourceClassName: commonBaseClassName,
      path,
    });

    const result = new Map<EC.FullClassNameDotNotation, ResolvedPath[]>();
    for (const {
      path: [firstStep, ...otherSteps],
      targetClassNames,
    } of paths) {
      const classNamesBySource = new Map<EC.FullClassNameDotNotation, EC.FullClassNameDotNotation[]>();
      for (const className of targetClassNames) {
        // The query only selects instances of the requested source classes. Requests from a class and from its
        // subclass both match the subclass instances.
        const chain = getClassChain(await getClass(imodelAccess, className));
        for (const sourceClassName of chain.filter((name) => requests.has(name))) {
          getOrCreate({ map: classNamesBySource, key: sourceClassName, createFunc: () => [] }).push(className);
        }
      }
      for (const [sourceClassName, classNames] of classNamesBySource) {
        getOrCreate({ map: result, key: sourceClassName, createFunc: () => [] }).push({
          path: [{ ...firstStep, sourceClassName }, ...otherSteps],
          targetClassNames: classNames,
        });
      }
    }
    return result;
  }

  const batches = new Map<
    string,
    {
      requests: Map<EC.FullClassNameDotNotation, ContentTarget>;
      result: Promise<Map<EC.FullClassNameDotNotation, ResolvedPath[]>>;
    }
  >();
  return async ({ target, sourceClassName, path }) => {
    // Targets request the same path with their own first-step source classes.
    const [firstStep, ...otherSteps] = path;
    const key = serializeRelationshipPath({ path: [{ ...firstStep, sourceClassName: rootClassName }, ...otherSteps] });
    const batch = getOrCreate({
      map: batches,
      key,
      createFunc: () => {
        const requests = new Map<EC.FullClassNameDotNotation, ContentTarget>();
        // Other targets resolve concurrently, so waiting for a timer tick lets them add their requests.
        // shortcut: requests arriving after the timer form another batch, collect them per resolution phase if
        // providers finishing far apart makes that common.
        const result = new Promise((resolve) => setTimeout(resolve, 0)).then(async () => {
          batches.delete(key);
          return queryBatch(path, requests);
        });
        return { requests, result };
      },
    });
    batch.requests.set(sourceClassName, target);
    return (await batch.result).get(sourceClassName) ?? [];
  };
}

/**
 * Selects the instance IDs that belong to the target whose class they're instances of, so splitting merged
 * results by class attributes every instance to the target that requested it. Returns `undefined` when an instance
 * that no target requested has one of those IDs, since the merged query would match it too.
 */
async function queryValidInstanceIds({
  imodelAccess,
  targets,
  rootClassName,
}: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  targets: ContentTarget[];
  rootClassName: EC.FullClassNameDotNotation;
}): Promise<Id64String[] | undefined> {
  const idsByClass = new Map(targets.map((target) => [target.primaryClass, new Set(target.instanceIds)]));
  const query = buildTargetQueryParts({
    primaryClass: rootClassName,
    instanceIds: [...idsByClass.values()].flatMap((ids) => [...ids]),
  });
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `
        SELECT [${PRIMARY_CLASS_ALIAS}].[ECInstanceId], ec_classname([${PRIMARY_CLASS_ALIAS}].[ECClassId], 's.c')
        ${createTargetFromClause(query.source)}
      `,
      bindings: query.bindings,
    },
    { rowFormat: "Indexes" },
  );
  const validIds = new Set<Id64String>();
  const otherIds = new Set<Id64String>();
  for await (const row of reader) {
    const ids = getClassChain(await getClass(imodelAccess, row[1] as EC.FullClassNameDotNotation))
      .map((name) => idsByClass.get(name))
      .find((classIds) => classIds !== undefined);
    (ids?.has(row[0] as Id64String) ? validIds : otherIds).add(row[0] as Id64String);
  }
  return [...otherIds].some((id) => validIds.has(id)) ? undefined : [...validIds];
}
