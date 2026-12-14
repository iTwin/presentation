/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";

import type {
  EC,
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";
import type { ReadonlyContentDescriptor } from "../../model/ContentDescriptor.js";
import type { ReadonlyPropertyField } from "../../model/Field.js";

const DEFAULT_SEARCH_ELEMENT_LIMIT = 25;
const labelFormatter = createDefaultValueFormatter();

/** @public */
export interface DirectNavigationLink {
  key: InstanceKey;
  displayValue: string;
  roleLabel: string;
}

/** @public */
export interface RelatedElementItem {
  key: InstanceKey;
  label: string;
  classLabel: string;
}

/** @public */
export interface RelatedElementGroup {
  key: string;
  roleLabel: string;
  targetClassLabel: string;
  targetClassName: EC.FullClassNameDotNotation;
  count: number;
  directItems: RelatedElementItem[];
  sources: ReadonlyArray<RelatedSource>;
}

/** @public */
export interface RelatedElementSearchHit {
  key: InstanceKey;
  label: string;
  roleLabel: string;
  targetClassLabel: string;
}

/** @public */
export interface RelatedLinkItem {
  key: InstanceKey;
  label: string;
  url: string;
}

/** @public */
export interface RelatedLinksPage {
  items: RelatedLinkItem[];
  hasMore: boolean;
}

/** @public */
export interface RelatedLinksCollection {
  label: string;
  count: number;
  preview: RelatedLinksPage;
  loadPage: (props: { pageSize: number; search?: string; afterId?: string }) => Promise<RelatedLinksPage>;
}

/** @public */
export interface RelatedElementsSearchResult {
  items: RelatedElementSearchHit[];
  hasMore: boolean;
  linkItems: RelatedLinkItem[];
  linksHasMore: boolean;
}

/** @public */
export interface RelatedElementsData {
  target: InstanceKey;
  groups: RelatedElementGroup[];
  linksCollection?: RelatedLinksCollection;
  totalCount: number;
  loadGroupPage: (group: RelatedElementGroup, offset: number, limit: number) => Promise<RelatedElementItem[]>;
  searchElements: (query: string, scopedGroup?: RelatedElementGroup) => Promise<RelatedElementsSearchResult>;
}

interface ReverseNavSpec {
  targetClassName: EC.FullClassNameDotNotation;
  ownerClassName: EC.FullClassNameDotNotation;
  relatedBaseClass: "BisCore.Element" | "BisCore.Model";
  propertyName: string;
  relationshipName: EC.FullClassNameDotNotation;
  /** Direction traversed from the displayed instance to the owning instance (`true` when displayed instance is Source). */
  forward: boolean;
  excludeSelf?: boolean;
}

const REVERSE_NAV_SPECS: readonly ReverseNavSpec[] = [
  {
    targetClassName: "BisCore.ISubModeledElement",
    ownerClassName: "BisCore.Model",
    relatedBaseClass: "BisCore.Model",
    propertyName: "ModeledElement",
    relationshipName: "BisCore.ModelModelsElement",
    forward: false,
  },
  {
    targetClassName: "BisCore.Element",
    ownerClassName: "BisCore.Element",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Parent",
    relationshipName: "BisCore.ElementOwnsChildElements",
    forward: true,
    excludeSelf: true,
  },
  {
    targetClassName: "BisCore.TypeDefinitionElement",
    ownerClassName: "BisCore.GeometricElement3d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "TypeDefinition",
    relationshipName: "BisCore.GeometricElement3dHasTypeDefinition",
    forward: false,
  },
  {
    targetClassName: "BisCore.TypeDefinitionElement",
    ownerClassName: "BisCore.GeometricElement2d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "TypeDefinition",
    relationshipName: "BisCore.GeometricElement2dHasTypeDefinition",
    forward: false,
  },
  {
    targetClassName: "BisCore.PhysicalMaterial",
    ownerClassName: "BisCore.PhysicalElement",
    relatedBaseClass: "BisCore.Element",
    propertyName: "PhysicalMaterial",
    relationshipName: "BisCore.PhysicalElementIsOfPhysicalMaterial",
    forward: false,
  },
  {
    targetClassName: "BisCore.PhysicalMaterial",
    ownerClassName: "BisCore.PhysicalType",
    relatedBaseClass: "BisCore.Element",
    propertyName: "PhysicalMaterial",
    relationshipName: "BisCore.PhysicalTypeIsOfPhysicalMaterial",
    forward: false,
  },
  {
    targetClassName: "BisCore.SpatialCategory",
    ownerClassName: "BisCore.GeometricElement3d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Category",
    relationshipName: "BisCore.GeometricElement3dIsInCategory",
    forward: false,
  },
  {
    targetClassName: "BisCore.DrawingCategory",
    ownerClassName: "BisCore.GeometricElement2d",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Category",
    relationshipName: "BisCore.GeometricElement2dIsInCategory",
    forward: false,
  },
  {
    targetClassName: "BisCore.Model",
    ownerClassName: "BisCore.Element",
    relatedBaseClass: "BisCore.Element",
    propertyName: "Model",
    relationshipName: "BisCore.ModelContainsElements",
    forward: true,
  },
];

type RelatedSource =
  | {
      kind: "reference";
      forward: boolean;
      classId: string;
      className: string;
      targetClassId: string;
      targetClassName: string;
      isUrlLink: boolean;
      count: number;
    }
  | {
      kind: "navigation";
      spec: ReverseNavSpec;
      classId: string | undefined;
      className: string;
      targetClassId: string;
      targetClassName: string;
      count: number;
    };

const urlLinkFilter = `[r].[ECClassId] IS (BisCore.ElementHasLinks) AND EXISTS (
  SELECT 1 FROM BisCore.UrlLink [u] WHERE [u].[ECInstanceId] = [r].[TargetECInstanceId] AND [u].[Url] <> ''
)`;

const classLabelCacheByProvider = new WeakMap<
  Pick<ECSchemaProvider, "getSchema">,
  Map<EC.FullClassNameDotNotation, string>
>();

async function tryGetClass(
  schemaProvider: Pick<ECSchemaProvider, "getSchema">,
  fullClassName: string,
): Promise<EC.Class | undefined> {
  const { schemaName, className } = parseFullClassName(fullClassName);
  const schema = await schemaProvider.getSchema(schemaName);
  return schema?.getClass(className);
}

async function getClassDisplayLabel(
  schemaProvider: Pick<ECSchemaProvider, "getSchema">,
  className: string,
): Promise<string> {
  const fullClassName = normalizeFullClassName(className);
  let cache = classLabelCacheByProvider.get(schemaProvider);
  if (!cache) {
    cache = new Map();
    classLabelCacheByProvider.set(schemaProvider, cache);
  }
  const cached = cache.get(fullClassName);
  if (cached) {
    return cached;
  }
  const ecClass = await tryGetClass(schemaProvider, fullClassName);
  const label = ecClass?.label ?? ecClass?.name ?? parseFullClassName(fullClassName).className;
  cache.set(fullClassName, label);
  return label;
}

function formatRelationshipRoleLabel(relationship: EC.Class | undefined, forward: boolean, fallback: string): string {
  const role = relationship?.isRelationshipClass()
    ? (forward ? relationship.source : relationship.target).roleLabel?.trim()
    : undefined;
  const label = role || fallback;
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

/**
 * Resolves display role labels for visible navigation fields in a content descriptor using EC relationship metadata.
 *
 * @public
 */
export async function getNavigationRoleLabels(
  imodelAccess: Pick<ECSchemaProvider, "getSchema">,
  descriptor: ReadonlyContentDescriptor,
): Promise<ReadonlyMap<string, string>> {
  const fields = Object.values(descriptor.fields).filter(
    (field): field is ReadonlyPropertyField =>
      field.kind === "property" && field.type.kind === "navigation" && !field.hidden,
  );
  const labels = new Map<string, string>();
  await Promise.all(
    fields.map(async (field) => {
      const ecClass = await tryGetClass(imodelAccess, field.propertyClassName);
      const property = ecClass?.getProperty(field.propertyName);
      if (property?.isNavigation()) {
        const role = formatRelationshipRoleLabel(property.relationshipClass, property.direction === "Forward", "");
        if (role) {
          labels.set(field.id, role);
        }
      }
    }),
  );
  return labels;
}

/**
 * Counts BisCore relationships for an instance without eagerly querying target elements, returning
 * class-grouped collections along with lazy paging and consolidated search helpers.
 *
 * @public
 */
export async function loadBisCoreRelatedElements(props: {
  target: InstanceKey;
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  linksLabel?: string;
  labelFactory?: IInstanceLabelSelectClauseFactory;
  directLinks?: DirectNavigationLink[];
  searchElementLimit?: number;
}): Promise<RelatedElementsData> {
  const {
    target,
    imodelAccess,
    linksLabel = "Links",
    directLinks = [],
    searchElementLimit = DEFAULT_SEARCH_ELEMENT_LIMIT,
  } = props;
  const labelFactory = props.labelFactory ?? createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const emptyResult: RelatedElementsData = {
    target,
    groups: [],
    totalCount: 0,
    loadGroupPage: async () => [],
    searchElements: async () => ({ items: [], hasMore: false, linkItems: [], linksHasMore: false }),
  };

  const [isElement, isModel] = await Promise.all([
    imodelAccess.classDerivesFrom(target.className, "BisCore.Element"),
    imodelAccess.classDerivesFrom(target.className, "BisCore.Model"),
  ]);
  if (!isElement && !isModel && directLinks.length === 0) {
    return emptyResult;
  }

  const applicableNavSpecs = (
    await Promise.all(
      REVERSE_NAV_SPECS.map(async (spec) =>
        (await tryGetClass(imodelAccess, spec.ownerClassName)) &&
        (await imodelAccess.classDerivesFrom(target.className, spec.targetClassName))
          ? spec
          : undefined,
      ),
    )
  ).filter((spec): spec is ReverseNavSpec => spec !== undefined);

  const [forward, backward, ...navSourceGroups] = await Promise.all([
    isElement ? countReferences(imodelAccess, target.id, true) : Promise.resolve([]),
    isElement ? countReferences(imodelAccess, target.id, false) : Promise.resolve([]),
    ...applicableNavSpecs.map(async (spec) => countReverseNavigations(imodelAccess, target.id, spec)),
  ]);

  interface MutableGroup extends Omit<RelatedElementGroup, "sources"> {
    sources: RelatedSource[];
  }
  const groupsMap = new Map<string, MutableGroup>();
  const seenDirectLinks = new Set<string>();
  for (const link of directLinks) {
    const normalizedClass = normalizeFullClassName(link.key.className);
    const dedupeKey = `${link.roleLabel}\0${normalizedClass}\0${link.key.id}`;
    if (seenDirectLinks.has(dedupeKey)) {
      continue;
    }
    seenDirectLinks.add(dedupeKey);
    const targetClassLabel = await getClassDisplayLabel(imodelAccess, normalizedClass);
    const key = `${link.roleLabel}\0${targetClassLabel}`;
    const group = groupsMap.get(key) ?? {
      key,
      roleLabel: link.roleLabel,
      targetClassLabel,
      targetClassName: normalizedClass,
      count: 0,
      directItems: [],
      sources: [],
    };
    group.directItems.push({
      key: { id: link.key.id, className: normalizedClass },
      label: link.displayValue,
      classLabel: targetClassLabel,
    });
    group.count += 1;
    groupsMap.set(key, group);
  }

  let linkCount = 0;
  for (const source of [...forward, ...backward, ...navSourceGroups.flat()]) {
    if (source.kind === "reference" && source.isUrlLink) {
      linkCount += source.count;
      continue;
    }
    const relationship = await tryGetClass(imodelAccess, source.className);
    const forwardDirection = source.kind === "reference" ? source.forward : source.spec.forward;
    const roleLabel = formatRelationshipRoleLabel(
      relationship,
      forwardDirection,
      relationship?.label || source.className,
    );
    const normalizedTargetClass = normalizeFullClassName(source.targetClassName);
    const targetClassLabel = await getClassDisplayLabel(imodelAccess, normalizedTargetClass);
    const key = `${roleLabel}\0${targetClassLabel}`;
    const group = groupsMap.get(key) ?? {
      key,
      roleLabel,
      targetClassLabel,
      targetClassName: normalizedTargetClass,
      count: 0,
      directItems: [],
      sources: [],
    };
    group.sources.push(source);
    group.count += source.count;
    groupsMap.set(key, group);
  }

  const labelClauses = new Map<string, Promise<string>>();
  const getLabelClause = async (baseClass: "BisCore.Element" | "BisCore.Model") => {
    let clause = labelClauses.get(baseClass);
    if (!clause) {
      clause = labelFactory.createSelectClause({ classAlias: "related", className: baseClass });
      labelClauses.set(baseClass, clause);
    }
    return clause;
  };

  const groups: RelatedElementGroup[] = [...groupsMap.values()].sort((lhs, rhs) =>
    `${lhs.roleLabel} › ${lhs.targetClassLabel}`.localeCompare(`${rhs.roleLabel} › ${rhs.targetClassLabel}`),
  );

  let totalCount = linkCount;
  for (const group of groups) {
    totalCount += group.count;
  }

  let linksCollection: RelatedLinksCollection | undefined;
  if (linkCount > 0) {
    const preview = await queryLinksPage({ target, imodelAccess, labelFactory, pageSize: 1, total: linkCount });
    if (!preview.items.length) {
      throw new Error("The element's links changed while loading its properties. Reload to refresh them.");
    }
    linksCollection = {
      label: linksLabel,
      count: linkCount,
      preview,
      loadPage: async ({ pageSize, search, afterId }) =>
        queryLinksPage({ target, imodelAccess, labelFactory, pageSize, search, afterId }),
    };
  }

  const loadGroupPage = async (
    group: RelatedElementGroup,
    offset: number,
    limit: number,
  ): Promise<RelatedElementItem[]> => {
    const directCount = group.directItems.length;
    const directSlice = offset < directCount ? group.directItems.slice(offset, offset + limit) : [];
    const remaining = limit - directSlice.length;
    if (remaining <= 0 || group.sources.length === 0) {
      return directSlice;
    }
    const queried = await queryRelatedPage({
      imodelAccess,
      target,
      sources: group.sources,
      targetClassLabel: group.targetClassLabel,
      getLabelClause,
      offset: Math.max(0, offset - directCount),
      limit: remaining,
    });
    return [...directSlice, ...queried];
  };

  const searchElements = async (
    query: string,
    scopedGroup?: RelatedElementGroup,
  ): Promise<RelatedElementsSearchResult> => {
    const [elementMatches, linkMatches] = await Promise.all([
      searchRelatedElements({
        imodelAccess,
        target,
        groups: scopedGroup ? [scopedGroup] : groups,
        scoped: !!scopedGroup,
        getLabelClause,
        query,
        limit: searchElementLimit,
      }),
      !scopedGroup && linksCollection
        ? queryLinksPage({ target, imodelAccess, labelFactory, pageSize: searchElementLimit, search: query })
        : Promise.resolve({ items: [], hasMore: false }),
    ]);
    return {
      items: elementMatches.items,
      hasMore: elementMatches.hasMore,
      linkItems: linkMatches.items,
      linksHasMore: linkMatches.hasMore,
    };
  };

  return { target, groups, linksCollection, totalCount, loadGroupPage, searchElements };
}

function referenceSource(forward: boolean) {
  const ownerColumn = forward ? "SourceECInstanceId" : "TargetECInstanceId";
  const relatedColumn = forward ? "TargetECInstanceId" : "SourceECInstanceId";
  return `FROM BisCore.ElementRefersToElements [r]
    JOIN BisCore.Element [t] ON [t].[ECInstanceId] = [r].[${relatedColumn}]
    WHERE [r].[${ownerColumn}] = ?`;
}

async function countReferences(imodelAccess: ECSqlQueryExecutor, targetId: string, forward: boolean) {
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT [r].[ECClassId], ec_classname([r].[ECClassId], 's.c'), [t].[ECClassId], ec_classname([t].[ECClassId], 's.c'), ${forward ? `CASE WHEN ${urlLinkFilter} THEN 1 ELSE 0 END` : "0"} AS [isUrl], COUNT(*)
      ${referenceSource(forward)} GROUP BY [r].[ECClassId], [t].[ECClassId], [isUrl] ORDER BY [r].[ECClassId], [t].[ECClassId]`,
      bindings: [{ type: "id", value: targetId }],
    },
    { rowFormat: "Indexes" },
  );
  const sources: RelatedSource[] = [];
  for await (const row of reader) {
    sources.push({
      kind: "reference",
      forward,
      classId: row[0] as string,
      className: row[1] as string,
      targetClassId: row[2] as string,
      targetClassName: row[3] as string,
      isUrlLink: !!row[4],
      count: row[5] as number,
    });
  }
  return sources;
}

async function countReverseNavigations(imodelAccess: ECSqlQueryExecutor, targetId: string, spec: ReverseNavSpec) {
  const { ownerClassName, propertyName, relationshipName, excludeSelf } = spec;
  const bindings: ECSqlBinding[] = [{ type: "id", value: targetId }];
  if (excludeSelf) {
    bindings.push({ type: "id", value: targetId });
  }
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT [t].[${propertyName}].[RelECClassId], ec_classname([t].[${propertyName}].[RelECClassId], 's.c'), [t].[ECClassId], ec_classname([t].[ECClassId], 's.c'), COUNT(*)
      FROM ${ownerClassName} [t]
      WHERE [t].[${propertyName}].[Id] = ?${excludeSelf ? " AND [t].[ECInstanceId] <> ?" : ""}
      GROUP BY [t].[${propertyName}].[RelECClassId], [t].[ECClassId]
      ORDER BY [t].[${propertyName}].[RelECClassId], [t].[ECClassId]`,
      bindings,
    },
    { rowFormat: "Indexes" },
  );
  const sources: RelatedSource[] = [];
  for await (const row of reader) {
    const relClassId = (row[0] as string | undefined) ?? undefined;
    sources.push({
      kind: "navigation",
      spec,
      classId: relClassId,
      className: (row[1] as string | undefined) || relationshipName,
      targetClassId: row[2] as string,
      targetClassName: row[3] as string,
      count: row[4] as number,
    });
  }
  return sources;
}

async function queryRelatedPage(props: {
  imodelAccess: ECSqlQueryExecutor;
  target: InstanceKey;
  sources: ReadonlyArray<RelatedSource>;
  targetClassLabel: string;
  getLabelClause: (baseClass: "BisCore.Element" | "BisCore.Model") => Promise<string>;
  offset: number;
  limit: number;
}): Promise<RelatedElementItem[]> {
  const { imodelAccess, target, sources, targetClassLabel, getLabelClause, limit } = props;
  let skip = props.offset;
  const items: RelatedElementItem[] = [];
  for (const source of sources) {
    if (skip >= source.count) {
      skip -= source.count;
      continue;
    }
    let reader: AsyncIterableIterator<ECSqlQueryRow>;
    if (source.kind === "reference") {
      const labelClause = await getLabelClause("BisCore.Element");
      reader = imodelAccess.createQueryReader(
        {
          ecsql: `SELECT [related].[ECInstanceId], ec_classname([related].[ECClassId], 's.c'), (${labelClause})
          FROM (SELECT [t].[ECInstanceId] AS [relatedId], [r].[ECInstanceId] AS [relId]
            ${referenceSource(source.forward)} AND [r].[ECClassId] = ? AND [t].[ECClassId] = ? ${source.forward ? `AND NOT (${urlLinkFilter})` : ""}
            ORDER BY [r].[ECInstanceId] LIMIT ? OFFSET ?) [p]
          JOIN BisCore.Element [related] ON [related].[ECInstanceId] = [p].[relatedId] ORDER BY [p].[relId]`,
          bindings: [
            { type: "id", value: target.id },
            { type: "id", value: source.classId },
            { type: "id", value: source.targetClassId },
            { type: "int", value: limit - items.length },
            { type: "int", value: skip },
          ],
        },
        { rowFormat: "Indexes" },
      );
    } else {
      const { ownerClassName, propertyName, relatedBaseClass, excludeSelf } = source.spec;
      const labelClause = await getLabelClause(relatedBaseClass);
      const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
      if (excludeSelf) {
        bindings.push({ type: "id", value: target.id });
      }
      bindings.push({ type: "id", value: source.targetClassId });
      if (source.classId !== undefined) {
        bindings.push({ type: "id", value: source.classId });
      }
      bindings.push({ type: "int", value: limit - items.length }, { type: "int", value: skip });
      reader = imodelAccess.createQueryReader(
        {
          ecsql: `SELECT [related].[ECInstanceId], ec_classname([related].[ECClassId], 's.c'), (${labelClause})
          FROM (SELECT [t].[ECInstanceId] AS [relatedId]
            FROM ${ownerClassName} [t]
            WHERE [t].[${propertyName}].[Id] = ?${excludeSelf ? " AND [t].[ECInstanceId] <> ?" : ""}
              AND [t].[ECClassId] = ?
              AND [t].[${propertyName}].[RelECClassId] ${source.classId !== undefined ? "= ?" : "IS NULL"}
            ORDER BY [t].[ECInstanceId] LIMIT ? OFFSET ?) [p]
          JOIN ${relatedBaseClass} [related] ON [related].[ECInstanceId] = [p].[relatedId] ORDER BY [p].[relatedId]`,
          bindings,
        },
        { rowFormat: "Indexes" },
      );
    }
    for await (const row of reader) {
      items.push({
        key: { id: row[0] as string, className: normalizeFullClassName(row[1] as string) },
        label: await formatConcatenatedValue({
          value: parseInstanceLabel(row[2] as string | undefined),
          valueFormatter: labelFormatter,
        }),
        classLabel: targetClassLabel,
      });
    }
    if (items.length === limit) {
      return items;
    }
    skip = 0;
  }
  throw new Error("Related elements changed while loading this page. Reload the properties to refresh them.");
}

function escapeLikePattern(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

async function searchRelatedElements(props: {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  target: InstanceKey;
  groups: ReadonlyArray<RelatedElementGroup>;
  scoped: boolean;
  getLabelClause: (baseClass: "BisCore.Element" | "BisCore.Model") => Promise<string>;
  query: string;
  limit: number;
}): Promise<{ items: RelatedElementSearchHit[]; hasMore: boolean }> {
  const { imodelAccess, target, groups, scoped, getLabelClause, query, limit } = props;
  const lower = query.toLowerCase();
  const likePattern = `%${escapeLikePattern(query)}%`;
  const hits: RelatedElementSearchHit[] = [];
  const seen = new Set<string>();

  const pushHit = (hit: RelatedElementSearchHit): boolean => {
    const dedupeKey = `${hit.roleLabel}\0${hit.key.className}\0${hit.key.id}`;
    if (seen.has(dedupeKey)) {
      return false;
    }
    seen.add(dedupeKey);
    hits.push(hit);
    return hits.length > limit;
  };

  for (const group of groups) {
    for (const item of group.directItems) {
      if (item.label.toLowerCase().includes(lower)) {
        if (
          pushHit({
            key: item.key,
            label: item.label,
            roleLabel: group.roleLabel,
            targetClassLabel: group.targetClassLabel,
          })
        ) {
          return { items: hits.slice(0, limit), hasMore: true };
        }
      }
    }
  }

  const allSources = groups.flatMap((g) => g.sources);
  for (const forward of [true, false]) {
    const refSources = allSources.filter(
      (s): s is Extract<RelatedSource, { kind: "reference" }> => s.kind === "reference" && s.forward === forward,
    );
    if (refSources.length === 0) {
      continue;
    }
    const labelClause = await getLabelClause("BisCore.Element");
    const ownerColumn = forward ? "SourceECInstanceId" : "TargetECInstanceId";
    const relatedColumn = forward ? "TargetECInstanceId" : "SourceECInstanceId";
    const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
    let scopeClause = "";
    if (scoped) {
      scopeClause = ` AND (${refSources.map(() => "([r].[ECClassId] = ? AND [related].[ECClassId] = ?)").join(" OR ")})`;
      for (const s of refSources) {
        bindings.push({ type: "id", value: s.classId }, { type: "id", value: s.targetClassId });
      }
    }
    bindings.push({ type: "string", value: likePattern }, { type: "int", value: limit + 1 - hits.length });
    const reader = imodelAccess.createQueryReader(
      {
        ecsql: `SELECT [id], [cls], [relCls], [lbl] FROM (
          SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c') AS [cls], ec_classname([r].[ECClassId], 's.c') AS [relCls], (${labelClause}) AS [lbl]
          FROM BisCore.ElementRefersToElements [r]
          JOIN BisCore.Element [related] ON [related].[ECInstanceId] = [r].[${relatedColumn}]
          WHERE [r].[${ownerColumn}] = ?${forward ? ` AND NOT (${urlLinkFilter})` : ""}${scopeClause}
        ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`,
        bindings,
      },
      { rowFormat: "Indexes" },
    );
    for await (const row of reader) {
      const label = await formatConcatenatedValue({
        value: parseInstanceLabel(row[3] as string | undefined),
        valueFormatter: labelFormatter,
      });
      if (!label.toLowerCase().includes(lower)) {
        continue;
      }
      const className = normalizeFullClassName(row[1] as string);
      const relClassName = row[2] as string;
      const relationship = await tryGetClass(imodelAccess, relClassName);
      const roleLabel = formatRelationshipRoleLabel(relationship, forward, relationship?.label || relClassName);
      const targetClassLabel = await getClassDisplayLabel(imodelAccess, className);
      if (pushHit({ key: { id: row[0] as string, className }, label, roleLabel, targetClassLabel })) {
        return { items: hits.slice(0, limit), hasMore: true };
      }
    }
  }

  const navBySpec = new Map<ReverseNavSpec, Array<Extract<RelatedSource, { kind: "navigation" }>>>();
  for (const s of allSources) {
    if (s.kind === "navigation") {
      const list = navBySpec.get(s.spec) ?? [];
      list.push(s);
      navBySpec.set(s.spec, list);
    }
  }
  for (const [spec, specSources] of navBySpec) {
    const labelClause = await getLabelClause(spec.relatedBaseClass);
    const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
    if (spec.excludeSelf) {
      bindings.push({ type: "id", value: target.id });
    }
    let scopeClause = "";
    if (scoped) {
      scopeClause = ` AND (${specSources
        .map(
          (s) =>
            `([related].[ECClassId] = ? AND [related].[${spec.propertyName}].[RelECClassId] ${s.classId !== undefined ? "= ?" : "IS NULL"})`,
        )
        .join(" OR ")})`;
      for (const s of specSources) {
        bindings.push({ type: "id", value: s.targetClassId });
        if (s.classId !== undefined) {
          bindings.push({ type: "id", value: s.classId });
        }
      }
    }
    bindings.push({ type: "string", value: likePattern }, { type: "int", value: limit + 1 - hits.length });
    const reader = imodelAccess.createQueryReader(
      {
        ecsql: `SELECT [id], [cls], [relCls], [lbl] FROM (
          SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c') AS [cls], ec_classname([related].[${spec.propertyName}].[RelECClassId], 's.c') AS [relCls], (${labelClause}) AS [lbl]
          FROM ${spec.ownerClassName} [related]
          WHERE [related].[${spec.propertyName}].[Id] = ?${spec.excludeSelf ? " AND [related].[ECInstanceId] <> ?" : ""}${scopeClause}
        ) WHERE [lbl] LIKE ? ESCAPE '\\' ORDER BY [lbl], [id] LIMIT ?`,
        bindings,
      },
      { rowFormat: "Indexes" },
    );
    for await (const row of reader) {
      const label = await formatConcatenatedValue({
        value: parseInstanceLabel(row[3] as string | undefined),
        valueFormatter: labelFormatter,
      });
      if (!label.toLowerCase().includes(lower)) {
        continue;
      }
      const className = normalizeFullClassName(row[1] as string);
      const relClassName = (row[2] as string | undefined) || spec.relationshipName;
      const relationship = await tryGetClass(imodelAccess, relClassName);
      const roleLabel = formatRelationshipRoleLabel(relationship, spec.forward, relationship?.label || relClassName);
      const targetClassLabel = await getClassDisplayLabel(imodelAccess, className);
      if (pushHit({ key: { id: row[0] as string, className }, label, roleLabel, targetClassLabel })) {
        return { items: hits.slice(0, limit), hasMore: true };
      }
    }
  }

  return { items: hits, hasMore: false };
}

async function queryLinksPage(props: {
  target: InstanceKey;
  imodelAccess: ECSqlQueryExecutor;
  labelFactory: IInstanceLabelSelectClauseFactory;
  pageSize: number;
  total?: number;
  search?: string;
  afterId?: string;
}): Promise<RelatedLinksPage> {
  const { target, imodelAccess, labelFactory, pageSize, search, afterId } = props;
  const labelClause = await labelFactory.createSelectClause({ classAlias: "related", className: "BisCore.UrlLink" });
  const filters = ["[relationship].[SourceECInstanceId] = ?", "[related].[Url] IS NOT NULL", "[related].[Url] <> ''"];
  const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
  if (afterId) {
    filters.push("[related].[ECInstanceId] > ?");
    bindings.push({ type: "id", value: afterId });
  }
  if (search) {
    bindings.push({ type: "string", value: `%${escapeLikePattern(search)}%` });
  }
  bindings.push({ type: "int", value: pageSize + (props.total === undefined ? 1 : 0) });
  // Instance-property expressions are supported in SELECT, not in WHERE.
  const query = `SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c'), (${labelClause}) AS [label], [related].[Url] FROM BisCore.ElementHasLinks [relationship] JOIN BisCore.UrlLink [related] ON [relationship].[TargetECInstanceId] = [related].[ECInstanceId] WHERE ${filters.join(" AND ")}`;
  const reader = imodelAccess.createQueryReader(
    {
      ecsql: `SELECT * FROM (${query})${search ? " WHERE [label] LIKE ? ESCAPE '\\'" : ""} ORDER BY [id] LIMIT ?`,
      bindings,
    },
    { rowFormat: "Indexes" },
  );
  const rows: ECSqlQueryRow[] = [];
  for await (const row of reader) {
    rows.push(row);
  }
  const items = await Promise.all(
    rows
      .slice(0, pageSize)
      .map(async (row) => ({
        key: { id: row[0] as string, className: normalizeFullClassName(row[1] as string) },
        label: await formatConcatenatedValue({
          value: parseInstanceLabel(row[2] as string | undefined),
          valueFormatter: labelFormatter,
        }),
        url: row[3] as string,
      })),
  );
  return { items, hasMore: (props.total ?? rows.length) > pageSize };
}
