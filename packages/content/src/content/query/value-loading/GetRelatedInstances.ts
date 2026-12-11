/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { lastValueFrom } from "rxjs";
import { assert } from "@itwin/core-bentley";
import { ECSql, getClass, parseInstanceLabel } from "@itwin/presentation-shared";
import { prepareSelectorDefinitions } from "../../definition-building/BuildContentDefinition.js";
import { computePropertySelectorId } from "../../definition-building/ValueSelector.js";
import {
  ECSQL_PREFIX,
  getLabelSelectClauseClassName,
  mergeBindings,
  PRIMARY_CLASS_ALIAS,
} from "../../InternalUtils.js";
import { serializeRelationshipPath } from "../../model/Utils.js";
import { namespaceBindings } from "../NamespaceBindings.js";
import { createNavigationValuePopulator } from "./NavigationValues.js";

import type {
  ConcatenatedValue,
  DeepReadonly,
  EC,
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
  RelationshipPath,
  Value,
} from "@itwin/presentation-shared";
import type { RelatedInstanceItem } from "../../Content.js";
import type { NonEmptyRelationshipPath } from "../../ContentTarget.js";
import type {
  ContentDefinition,
  PropertySelectorDefinition,
} from "../../definition-building/BuildContentDefinition.js";
import type { PropertyField, ReadonlyPropertyField } from "../../model/Field.js";
import type { GroupValues } from "./RowDecoder.js";

const PRIMARY_ID_BINDING = `${ECSQL_PREFIX}primary_id`;
const LIMIT_BINDING = `${ECSQL_PREFIX}limit`;
const OFFSET_BINDING = `${ECSQL_PREFIX}offset`;
const TARGET_ID_COL = `${ECSQL_PREFIX}target_id`;
const TARGET_BLOB_COL = `${ECSQL_PREFIX}target_blob`;
const TARGET_CLASS_COL = `${ECSQL_PREFIX}target_cls`;
const REL_ID_COL = `${ECSQL_PREFIX}rel_id`;
const REL_BLOB_COL = `${ECSQL_PREFIX}rel_blob`;
const REL_CLASS_COL = `${ECSQL_PREFIX}rel_cls`;
const LABEL_COL = `${ECSQL_PREFIX}label`;
const UNION_BATCH_SIZE = 20;

interface RelatedPathQuerySkeleton {
  fromAndJoins: string;
  where: string;
  bindings: Record<string, ECSqlBinding>;
  lastTargetAlias: string;
  lastRelationshipAlias?: string;
}

/**
 * Counts the related instances reached from `primaryKey` over `pathFromTarget`.
 */
export async function getRelatedInstancesSize(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  primaryKey: InstanceKey;
  pathFromTarget: NonEmptyRelationshipPath;
}): Promise<number> {
  const [count] = await getRelatedInstancesSizes({
    imodelAccess: props.imodelAccess,
    primaryKey: props.primaryKey,
    pathsFromTarget: [props.pathFromTarget],
  });
  return count;
}

/**
 * Counts the related instances reached from `primaryKey` over each path in `pathsFromTarget`,
 * returning counts aligned by index. Single-step paths that share a relationship and have no
 * filters or hidden target subclasses are batched into one `GROUP BY` query; remaining paths are
 * batched into `UNION ALL` queries.
 */
export async function getRelatedInstancesSizes(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  primaryKey: InstanceKey;
  pathsFromTarget: ReadonlyArray<NonEmptyRelationshipPath>;
}): Promise<number[]> {
  const { imodelAccess, primaryKey, pathsFromTarget } = props;
  if (pathsFromTarget.length === 0) {
    return [];
  }
  const counts = Array.from({ length: pathsFromTarget.length }, () => 0);

  const groupedByRel = new Map<
    string,
    {
      relationshipName: EC.FullClassNameDotNotation;
      relationshipReverse: boolean;
      entries: Array<{ index: number; path: NonEmptyRelationshipPath }>;
    }
  >();
  const unionEntries: Array<{ index: number; path: NonEmptyRelationshipPath }> = [];

  for (const [index, path] of pathsFromTarget.entries()) {
    if (!(await imodelAccess.classDerivesFrom(primaryKey.className, path[0].sourceClassName))) {
      continue;
    }
    const step = path[0];
    if (
      path.length === 1 &&
      !step.instanceFilter &&
      (await imodelAccess.getHiddenClassesTree(step.targetClassName)).length === 0
    ) {
      const reverse = Boolean(step.relationshipReverse);
      const groupKey = `${step.relationshipName}:${reverse ? "R" : "F"}`;
      let group = groupedByRel.get(groupKey);
      if (!group) {
        group = { relationshipName: step.relationshipName, relationshipReverse: reverse, entries: [] };
        groupedByRel.set(groupKey, group);
      }
      group.entries.push({ index, path });
    } else {
      unionEntries.push({ index, path });
    }
  }

  for (const group of groupedByRel.values()) {
    if (group.entries.length < 2) {
      unionEntries.push(...group.entries);
      continue;
    }
    const baseTargetClassName = await getRelationshipBaseTargetClassName({
      imodelAccess,
      relationshipName: group.relationshipName,
      relationshipReverse: group.relationshipReverse,
    });
    if (!baseTargetClassName) {
      unionEntries.push(...group.entries);
      continue;
    }
    await countGroupedRelationshipPaths({
      imodelAccess,
      primaryKey,
      relationshipName: group.relationshipName,
      relationshipReverse: group.relationshipReverse,
      baseTargetClassName,
      entries: group.entries,
      counts,
    });
  }

  for (let start = 0; start < unionEntries.length; start += UNION_BATCH_SIZE) {
    const batch = unionEntries.slice(start, start + UNION_BATCH_SIZE);
    await countUnionPaths({ imodelAccess, primaryKey, entries: batch, counts });
  }

  return counts;
}

async function getRelationshipBaseTargetClassName(props: {
  imodelAccess: ECSchemaProvider;
  relationshipName: EC.FullClassNameDotNotation;
  relationshipReverse: boolean;
}): Promise<EC.FullClassNameDotNotation | undefined> {
  const { imodelAccess, relationshipName, relationshipReverse } = props;
  const relClass = await getClass(imodelAccess, relationshipName);
  assert(relClass.isRelationshipClass(), `Expected "${relationshipName}" to be a relationship class.`);
  const constraint = relationshipReverse ? relClass.source : relClass.target;
  if (constraint.abstractConstraint) {
    return constraint.abstractConstraint.fullName;
  }
  return constraint.constraintClasses.length === 1 ? constraint.constraintClasses[0].fullName : undefined;
}

async function countGroupedRelationshipPaths(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  primaryKey: InstanceKey;
  relationshipName: EC.FullClassNameDotNotation;
  relationshipReverse: boolean;
  baseTargetClassName: EC.FullClassNameDotNotation;
  entries: Array<{ index: number; path: NonEmptyRelationshipPath }>;
  counts: number[];
}): Promise<void> {
  const { imodelAccess, primaryKey, relationshipName, relationshipReverse, baseTargetClassName, entries, counts } =
    props;
  const targetAlias = `${ECSQL_PREFIX}t0`;
  const relationshipAlias = `${ECSQL_PREFIX}r0`;
  const joinInfo = await ECSql.createRelationshipPathJoinInfo({
    schemaProvider: imodelAccess,
    path: [
      {
        sourceClassName: primaryKey.className,
        relationshipName,
        relationshipReverse,
        targetClassName: baseTargetClassName,
        sourceAlias: PRIMARY_CLASS_ALIAS,
        targetAlias,
        relationshipAlias,
        joinType: "inner",
      },
    ],
  });
  const rendered = ECSql.createRelationshipPathJoinClause(joinInfo);
  const bindings: Record<string, ECSqlBinding> = { [PRIMARY_ID_BINDING]: { type: "id", value: primaryKey.id } };
  mergeBindings(bindings, rendered.bindings);

  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT ec_classname([${targetAlias}].[ECClassId], 's.c') AS [targetClass], COUNT(*) AS [count] FROM ${ECSql.createClassSelector(primaryKey.className)} [${PRIMARY_CLASS_ALIAS}] ${rendered.joins} WHERE [${PRIMARY_CLASS_ALIAS}].[ECInstanceId] = :${PRIMARY_ID_BINDING} GROUP BY [${targetAlias}].[ECClassId]`,
      bindings,
    },
    { rowFormat: "ECSqlPropertyNames" },
  );
  const classCounts: Array<{ className: EC.FullClassNameDotNotation; count: number }> = [];
  for await (const row of reader) {
    const className = row.targetClass;
    const count = row.count;
    assert(typeof className === "string", `Expected string targetClass, got ${typeof className}.`);
    assert(typeof count === "number", `Expected numeric count, got ${typeof count}.`);
    classCounts.push({ className: className as EC.FullClassNameDotNotation, count });
  }
  for (const { index, path } of entries) {
    const targetClassName = path[0].targetClassName;
    for (const entry of classCounts) {
      if (await imodelAccess.classDerivesFrom(entry.className, targetClassName)) {
        counts[index] += entry.count;
      }
    }
  }
}

async function countUnionPaths(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  primaryKey: InstanceKey;
  entries: Array<{ index: number; path: NonEmptyRelationshipPath }>;
  counts: number[];
}): Promise<void> {
  const { imodelAccess, primaryKey, entries, counts } = props;
  const branches: string[] = [];
  const bindings: Record<string, ECSqlBinding> = { [PRIMARY_ID_BINDING]: { type: "id", value: primaryKey.id } };
  for (const [branchIdx, { index, path }] of entries.entries()) {
    const skeleton = await buildRelatedPathSkeleton({ imodelAccess, primaryKey, pathFromTarget: path });
    assert(skeleton !== undefined, "Applicable path must produce a query skeleton.");
    const extraBindings: Record<string, ECSqlBinding> = {};
    for (const [key, value] of Object.entries(skeleton.bindings)) {
      if (key !== PRIMARY_ID_BINDING) {
        extraBindings[key] = value;
      }
    }
    const branchSql = `SELECT ${index} AS [pathIndex], COUNT(*) AS [count] ${skeleton.fromAndJoins} ${skeleton.where}`;
    const namespaced = namespaceBindings({ sql: branchSql, bindings: extraBindings, prefix: `p${branchIdx}_` });
    branches.push(namespaced.sql);
    mergeBindings(bindings, namespaced.bindings);
  }

  const reader = imodelAccess.createQueryReader(
    { ecsql: branches.join("\nUNION ALL\n"), bindings },
    { rowFormat: "ECSqlPropertyNames" },
  );
  for await (const row of reader) {
    const pathIndex = row.pathIndex;
    const count = row.count;
    assert(typeof pathIndex === "number", `Expected numeric pathIndex, got ${typeof pathIndex}.`);
    assert(typeof count === "number", `Expected numeric count, got ${typeof count}.`);
    counts[pathIndex] = count;
  }
}

/**
 * Loads related instances reached from `primaryKey` over `pathFromTarget` on demand, with optional
 * pagination and Presentation instance labels.
 */
export async function* getRelatedInstances(props: {
  imodelAccess: ECSqlQueryExecutor & ECSchemaProvider;
  getContentDefinition: () => Promise<ContentDefinition>;
  labelsFactory: IInstanceLabelSelectClauseFactory;
  primaryKey: InstanceKey;
  pathFromTarget: NonEmptyRelationshipPath;
  page?: { start: number; size: number };
  includeLabels?: boolean;
}): AsyncIterable<RelatedInstanceItem> {
  const { imodelAccess, getContentDefinition, labelsFactory, primaryKey, pathFromTarget, page, includeLabels } = props;
  const skeleton = await buildRelatedPathSkeleton({ imodelAccess, primaryKey, pathFromTarget });
  if (!skeleton) {
    return;
  }

  const pathKey = serializeRelationshipPath({ path: pathFromTarget, includeInstanceFilters: true });
  const contentDefinition = await getContentDefinition();
  const matchingFields = Object.values(contentDefinition.descriptor.fields).filter(
    (field): field is PropertyField =>
      field.kind === "property" &&
      field.related !== undefined &&
      serializeRelationshipPath({ path: field.related.pathFromTarget, includeInstanceFilters: true }) === pathKey,
  );
  const targetFields = matchingFields.filter((field) => field.related!.propertyClassKind === "target");
  const relationshipFields = matchingFields.filter((field) => field.related!.propertyClassKind === "relationship");

  const rawSelectors = Object.fromEntries(
    matchingFields.map((field) => {
      const id = computePropertySelectorId({
        propertyClassName: field.propertyClassName,
        propertyName: field.propertyName,
        pathFromTarget: field.related!.pathFromTarget,
      });
      return [
        id,
        {
          kind: "property" as const,
          id,
          propertyClassName: field.propertyClassName,
          propertyName: field.propertyName,
          pathFromTarget: field.related!.pathFromTarget,
        },
      ];
    }),
  );
  const selectors = await prepareSelectorDefinitions({
    imodelAccess,
    selectors: rawSelectors,
    fields: contentDefinition.descriptor.fields,
  });
  const fieldSelectorIds = new Map<string, string>(
    matchingFields.map((field) => [
      field.id,
      computePropertySelectorId({
        propertyClassName: field.propertyClassName,
        propertyName: field.propertyName,
        pathFromTarget: field.related!.pathFromTarget,
      }),
    ]),
  );

  const select: string[] = [
    `ec_classname([${skeleton.lastTargetAlias}].[ECClassId], 's.c') AS [${TARGET_CLASS_COL}]`,
    ...(targetFields.length > 0
      ? [`[${skeleton.lastTargetAlias}].$ AS [${TARGET_BLOB_COL}]`]
      : [`[${skeleton.lastTargetAlias}].[ECInstanceId] AS [${TARGET_ID_COL}]`]),
  ];
  const hasRelationshipAlias = skeleton.lastRelationshipAlias !== undefined;
  const selectRelationshipBlob = hasRelationshipAlias && relationshipFields.length > 0;
  if (hasRelationshipAlias) {
    select.push(
      `ec_classname([${skeleton.lastRelationshipAlias}].[ECClassId], 's.c') AS [${REL_CLASS_COL}]`,
      selectRelationshipBlob
        ? `[${skeleton.lastRelationshipAlias}].$ AS [${REL_BLOB_COL}]`
        : `[${skeleton.lastRelationshipAlias}].[ECInstanceId] AS [${REL_ID_COL}]`,
    );
  }
  if (includeLabels) {
    const lastStep = pathFromTarget[pathFromTarget.length - 1];
    const className = await getLabelSelectClauseClassName(imodelAccess, lastStep.targetClassName);
    const labelClause = await labelsFactory.createSelectClause({ classAlias: skeleton.lastTargetAlias, className });
    select.push(`${labelClause} AS [${LABEL_COL}]`);
  }

  const bindings: Record<string, ECSqlBinding> = { ...skeleton.bindings };
  const orderBy = `ORDER BY ${
    hasRelationshipAlias ? `[${skeleton.lastRelationshipAlias}].[ECInstanceId], ` : ""
  }[${skeleton.lastTargetAlias}].[ECInstanceId]`;
  let limitClause = "";
  if (page) {
    limitClause = `LIMIT :${LIMIT_BINDING} OFFSET :${OFFSET_BINDING}`;
    bindings[LIMIT_BINDING] = { type: "int", value: page.size };
    bindings[OFFSET_BINDING] = { type: "int", value: page.start };
  }

  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT ${select.join(", ")} ${skeleton.fromAndJoins} ${skeleton.where} ${orderBy} ${limitClause}`,
      bindings,
    },
    { rowFormat: "ECSqlPropertyNames" },
  );

  const decodedRows: Array<{
    key: InstanceKey;
    relationshipKey?: InstanceKey;
    label?: ConcatenatedValue | string;
    selectorValues: GroupValues["selectorValues"];
  }> = [];

  for await (const row of reader) {
    decodedRows.push(
      decodeRelatedRow({
        row,
        targetFields,
        relationshipFields,
        hasRelationshipAlias,
        selectRelationshipBlob,
        includeLabels: includeLabels === true,
        selectors,
        fieldSelectorIds,
      }),
    );
  }

  if (decodedRows.length === 0) {
    return;
  }

  const populateNavigationValues = createNavigationValuePopulator({ imodelAccess, selectors, labelsFactory });
  if (populateNavigationValues) {
    await lastValueFrom(populateNavigationValues(decodedRows.map((entry) => entry.selectorValues)));
  }

  for (const entry of decodedRows) {
    yield {
      key: entry.key,
      ...(entry.relationshipKey ? { relationshipKey: entry.relationshipKey } : undefined),
      ...(entry.label !== undefined ? { label: entry.label } : undefined),
      getValue(field: ReadonlyPropertyField): DeepReadonly<Value> {
        const selectorId = fieldSelectorIds.get(field.id);
        return selectorId ? entry.selectorValues.get(selectorId)?.[0] : undefined;
      },
    };
  }
}

async function buildRelatedPathSkeleton(props: {
  imodelAccess: ECSchemaProvider;
  primaryKey: InstanceKey;
  pathFromTarget: NonEmptyRelationshipPath;
}): Promise<RelatedPathQuerySkeleton | undefined> {
  const { imodelAccess, primaryKey, pathFromTarget } = props;
  if (!(await imodelAccess.classDerivesFrom(primaryKey.className, pathFromTarget[0].sourceClassName))) {
    return undefined;
  }

  const stepsWithAliases = await Promise.all(
    pathFromTarget.map(async (step, index) => {
      const hiddenClassesFilter = await ECSql.createHiddenClassesFilter({
        schemaProvider: imodelAccess,
        baseClassName: step.targetClassName,
      });
      const instanceFilter = excludeHiddenClasses(step.instanceFilter, hiddenClassesFilter);
      return {
        ...step,
        ...(index === 0 ? { sourceClassName: primaryKey.className } : undefined),
        ...(instanceFilter ? { instanceFilter } : undefined),
        sourceAlias: index === 0 ? PRIMARY_CLASS_ALIAS : `${ECSQL_PREFIX}t${index - 1}`,
        targetAlias: `${ECSQL_PREFIX}t${index}`,
        relationshipAlias: `${ECSQL_PREFIX}r${index}`,
        joinType: "inner" as const,
      };
    }),
  );

  const joinInfo = await ECSql.createRelationshipPathJoinInfo({ schemaProvider: imodelAccess, path: stepsWithAliases });
  const rendered = ECSql.createRelationshipPathJoinClause(joinInfo);
  const lastIndex = pathFromTarget.length - 1;
  const lastTargetAlias = `${ECSQL_PREFIX}t${lastIndex}`;
  const candidateRelAlias = `${ECSQL_PREFIX}r${lastIndex}`;
  const hasRelationshipAlias = joinInfo.steps[lastIndex].joins.some((join) => join.joinAlias === candidateRelAlias);

  const bindings: Record<string, ECSqlBinding> = { [PRIMARY_ID_BINDING]: { type: "id", value: primaryKey.id } };
  mergeBindings(bindings, rendered.bindings);

  return {
    fromAndJoins: `FROM ${ECSql.createClassSelector(primaryKey.className)} [${PRIMARY_CLASS_ALIAS}] ${rendered.joins}`,
    where: `WHERE [${PRIMARY_CLASS_ALIAS}].[ECInstanceId] = :${PRIMARY_ID_BINDING}`,
    bindings,
    lastTargetAlias,
    ...(hasRelationshipAlias ? { lastRelationshipAlias: candidateRelAlias } : undefined),
  };
}

type HiddenClassesFilter = Awaited<ReturnType<typeof ECSql.createHiddenClassesFilter>>;

function excludeHiddenClasses(
  instanceFilter: RelationshipPath[number]["instanceFilter"],
  hiddenClassesFilter: HiddenClassesFilter,
): RelationshipPath[number]["instanceFilter"] {
  const condition = hiddenClassesFilter.createWhereClause(instanceFilter?.targetAlias ?? "this");
  if (!condition) {
    return instanceFilter;
  }
  return instanceFilter
    ? { ...instanceFilter, expression: `(${instanceFilter.expression}) AND (${condition})` }
    : { expression: condition };
}

function decodeRelatedRow(props: {
  row: ECSqlQueryRow;
  targetFields: PropertyField[];
  relationshipFields: PropertyField[];
  hasRelationshipAlias: boolean;
  selectRelationshipBlob: boolean;
  includeLabels: boolean;
  selectors: ContentDefinition["selectors"];
  fieldSelectorIds: Map<string, string>;
}): {
  key: InstanceKey;
  relationshipKey?: InstanceKey;
  label?: ConcatenatedValue | string;
  selectorValues: GroupValues["selectorValues"];
} {
  const {
    row,
    targetFields,
    relationshipFields,
    hasRelationshipAlias,
    selectRelationshipBlob,
    includeLabels,
    selectors,
    fieldSelectorIds,
  } = props;

  const targetClassName: unknown = row[TARGET_CLASS_COL];
  assert(typeof targetClassName === "string", `Expected string class name in column "${TARGET_CLASS_COL}".`);

  const selectorValues: GroupValues["selectorValues"] = new Map();
  let targetId: string;
  if (targetFields.length > 0) {
    const blob = parseInstanceBlob(row[TARGET_BLOB_COL], TARGET_BLOB_COL);
    assert(typeof blob.ECInstanceId === "string", `Expected string "ECInstanceId" in column "${TARGET_BLOB_COL}".`);
    targetId = blob.ECInstanceId;
    for (const field of targetFields) {
      const selectorId = fieldSelectorIds.get(field.id)!;
      const selector = selectors[selectorId] as PropertySelectorDefinition;
      const value = selector.read(targetClassName, blob[field.propertyName]);
      selectorValues.set(selectorId, [value]);
    }
  } else {
    const rawId: unknown = row[TARGET_ID_COL];
    assert(typeof rawId === "string", `Expected string "ECInstanceId" in column "${TARGET_ID_COL}".`);
    targetId = rawId;
  }

  let relationshipKey: InstanceKey | undefined;
  if (hasRelationshipAlias) {
    const relClassName: unknown = row[REL_CLASS_COL];
    assert(typeof relClassName === "string", `Expected string class name in column "${REL_CLASS_COL}".`);
    if (selectRelationshipBlob) {
      const blob = parseInstanceBlob(row[REL_BLOB_COL], REL_BLOB_COL);
      assert(typeof blob.ECInstanceId === "string", `Expected string "ECInstanceId" in column "${REL_BLOB_COL}".`);
      relationshipKey = { className: relClassName as EC.FullClassNameDotNotation, id: blob.ECInstanceId };
      for (const field of relationshipFields) {
        const selectorId = fieldSelectorIds.get(field.id)!;
        const selector = selectors[selectorId] as PropertySelectorDefinition;
        const value = selector.read(relClassName, blob[field.propertyName]);
        selectorValues.set(selectorId, [value]);
      }
    } else {
      const rawRelId: unknown = row[REL_ID_COL];
      assert(typeof rawRelId === "string", `Expected string "ECInstanceId" in column "${REL_ID_COL}".`);
      relationshipKey = { className: relClassName as EC.FullClassNameDotNotation, id: rawRelId };
    }
  }

  let label: ConcatenatedValue | string | undefined;
  if (includeLabels) {
    const rawLabel: unknown = row[LABEL_COL];
    assert(
      rawLabel === undefined || rawLabel === null || typeof rawLabel === "string",
      `Expected label string in column "${LABEL_COL}".`,
    );
    label = parseInstanceLabel(typeof rawLabel === "string" ? rawLabel : undefined);
  }

  return {
    key: { className: targetClassName as EC.FullClassNameDotNotation, id: targetId },
    ...(relationshipKey ? { relationshipKey } : undefined),
    ...(label !== undefined ? { label } : undefined),
    selectorValues,
  };
}

function parseInstanceBlob(raw: unknown, column: string): Record<string, Value> {
  assert(typeof raw === "string", `Expected JSON blob for column "${column}", got ${typeof raw}.`);
  const parsed: unknown = JSON.parse(raw);
  assert(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    `Expected an instance JSON object for column "${column}".`,
  );
  return parsed as Record<string, Value>;
}
