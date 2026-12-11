/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useRef, useState } from "react";
import { PropertyRecord, PropertyValueFormat, StandardTypeNames } from "@itwin/appui-abstract";
import { IModelApp } from "@itwin/core-frontend";
import {
  createDefaultValueFormatter,
  createIModelInstanceLabelSelectClauseFactory,
  formatConcatenatedValue,
  normalizeFullClassName,
  parseInstanceLabel,
} from "@itwin/presentation-shared";
import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { getInstanceClassLabel } from "./BisCoreIcons";
import { getRelationshipLabel } from "./RelationshipLabels";
import { NAVIGATION_LINK_RENDERER } from "./TransformToPropertyRecord";

import type { IPropertyValueRenderer } from "@itwin/components-react";
import type { IModelConnection } from "@itwin/core-frontend";
import type {
  ECSchemaProvider,
  ECSqlBinding,
  ECSqlQueryExecutor,
  ECSqlQueryRow,
  IInstanceLabelSelectClauseFactory,
  InstanceKey,
} from "@itwin/presentation-shared";

const PAGE_SIZE = 20;
const REFERENCE_PAGE_SIZE = 5;
const INITIAL_EAGER_GROUPS = 6;
const labelFormatter = createDefaultValueFormatter();

export const RELATED_LINKS_RENDERER = "related-links";
export const LOAD_REFERENCES_RENDERER = "load-related-elements";
export const REFERENCE_GROUP_TYPE = "related-element-group";

interface RelatedItemData {
  key: InstanceKey;
  label: string;
  url: string;
}

interface CollectionPage {
  items: RelatedItemData[];
  hasMore: boolean;
}

interface LinksCollection {
  label: string;
  target: InstanceKey;
  imodelAccess: ECSqlQueryExecutor;
  labelFactory: ReturnType<typeof createIModelInstanceLabelSelectClauseFactory>;
  preview: CollectionPage;
}

// The property grid copies records, but keeps their own properties.
function getLinksCollection(record: PropertyRecord): LinksCollection | undefined {
  return (record as { linksCollection?: LinksCollection }).linksCollection;
}

/** Renders the links row: the first link, and a "View all" action that opens the paged and searchable list. */
export const relatedLinksValueRenderer: IPropertyValueRenderer = {
  canRender: (record) => !!getLinksCollection(record),
  render: (record) => {
    const collection = getLinksCollection(record);
    return collection ? <LinksValue {...collection} /> : null;
  },
};

export interface DirectNavigationLink {
  key: InstanceKey;
  displayValue: string;
  roleLabel: string;
}

/** Counts relationships without loading their targets, then shares a single preview budget across the category. */
export async function createRelatedRecords(props: {
  target: InstanceKey;
  imodel: IModelConnection;
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor & { imodelKey: string };
  linksLabel: string;
  labelFactory?: IInstanceLabelSelectClauseFactory;
  directLinks?: DirectNavigationLink[];
  replaceRecord: (previous: PropertyRecord, next: PropertyRecord) => void;
}): Promise<{ records: PropertyRecord[]; totalCount: number }> {
  const { target, imodel, imodelAccess, linksLabel, directLinks = [] } = props;
  const [isElement, isModel] = await Promise.all([
    imodelAccess.classDerivesFrom(target.className, "BisCore.Element"),
    imodelAccess.classDerivesFrom(target.className, "BisCore.Model"),
  ]);
  if (!isElement && !isModel && directLinks.length === 0) {
    return { records: [], totalCount: 0 };
  }
  const schema = await imodel.getSchemaView();
  const applicableNavSpecs = (
    await Promise.all(
      REVERSE_NAV_SPECS.map(async (spec) =>
        schema.findClass(spec.ownerClassName) &&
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
  interface RoleClassGroup {
    key: string;
    roleLabel: string;
    displayLabel: string;
    directItems: PropertyRecord[];
    count: number;
    sources: RelatedSource[];
  }
  const groups = new Map<string, RoleClassGroup>();
  const seenDirectLinks = new Set<string>();
  for (const link of directLinks) {
    const dedupeKey = `${link.roleLabel}\0${normalizeFullClassName(link.key.className)}\0${link.key.id}`;
    if (seenDirectLinks.has(dedupeKey)) {
      continue;
    }
    seenDirectLinks.add(dedupeKey);
    const targetClassLabel = await getInstanceClassLabel(imodelAccess, link.key.className);
    const key = `${link.roleLabel}\0${targetClassLabel}`;
    const group = groups.get(key) ?? {
      key,
      roleLabel: link.roleLabel,
      displayLabel: `${link.roleLabel} › ${targetClassLabel}`,
      directItems: [],
      count: 0,
      sources: [],
    };
    const indexLabel = `[${group.directItems.length + 1}]`;
    const record = new PropertyRecord(
      {
        valueFormat: PropertyValueFormat.Primitive,
        value: { id: link.key.id, className: normalizeFullClassName(link.key.className) },
        displayValue: link.displayValue,
      },
      {
        name: indexLabel,
        displayLabel: indexLabel,
        typename: StandardTypeNames.Navigation,
        renderer: { name: NAVIGATION_LINK_RENDERER },
      },
    );
    Object.assign(record, { imodelKey: imodelAccess.imodelKey });
    record.isReadonly = true;
    group.directItems.push(record);
    groups.set(key, group);
  }
  let linkCount = 0;
  for (const source of [...forward, ...backward, ...navSourceGroups.flat()]) {
    if (source.kind === "reference" && source.isUrlLink) {
      linkCount += source.count;
      continue;
    }
    const relationship = schema.findClass(source.className);
    const forwardDirection = source.kind === "reference" ? source.forward : source.spec.forward;
    const roleLabel = getRelationshipLabel(relationship, forwardDirection, relationship?.label || source.className);
    const targetClassLabel = await getInstanceClassLabel(imodelAccess, source.targetClassName);
    const key = `${roleLabel}\0${targetClassLabel}`;
    const group = groups.get(key) ?? {
      key,
      roleLabel,
      displayLabel: `${roleLabel} › ${targetClassLabel}`,
      directItems: [],
      count: 0,
      sources: [],
    };
    group.sources.push(source);
    group.count += source.count;
    groups.set(key, group);
  }
  const labelFactory = props.labelFactory ?? createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const labelClauses = new Map<string, Promise<string>>();
  const getLabelClause = async (baseClass: "BisCore.Element" | "BisCore.Model") => {
    let clause = labelClauses.get(baseClass);
    if (!clause) {
      clause = labelFactory.createSelectClause({ classAlias: "related", className: baseClass });
      labelClauses.set(baseClass, clause);
    }
    return clause;
  };
  const sortedGroups = [...groups.values()].sort((lhs, rhs) => lhs.displayLabel.localeCompare(rhs.displayLabel));
  let eagerRemaining = INITIAL_EAGER_GROUPS;
  const initialSizeByKey = new Map<string, number>();
  for (const group of sortedGroups) {
    if (group.count > 0 && eagerRemaining > 0) {
      initialSizeByKey.set(group.key, Math.min(group.count, REFERENCE_PAGE_SIZE));
      eagerRemaining--;
    }
  }

  let totalCount = linkCount;
  const records = await Promise.all(
    sortedGroups.map(async (group) => {
      const directCount = group.directItems.length;
      const totalGroupCount = directCount + group.count;
      totalCount += totalGroupCount;
      const size = initialSizeByKey.get(group.key) ?? 0;
      const load = async (offset: number, limit: number) =>
        queryRelatedPage({
          imodelAccess,
          target,
          sources: group.sources,
          getLabelClause,
          offset: offset - directCount,
          indexOffset: offset,
          limit,
        });
      const initialQueried = size ? await load(directCount, size) : [];
      return createRoleRecord(
        {
          key: group.key,
          roleLabel: group.roleLabel,
          displayLabel: group.displayLabel,
          count: totalGroupCount,
          load,
          replaceRecord: props.replaceRecord,
        },
        [...group.directItems, ...initialQueried],
      );
    }),
  );
  if (linkCount) {
    const preview = await queryLinksPage({ target, imodelAccess, labelFactory, pageSize: 1, total: linkCount });
    if (!preview.items.length) {
      throw new Error("The element's links changed while loading its properties. Reload to refresh them.");
    }
    const record = new PropertyRecord(
      { valueFormat: PropertyValueFormat.Primitive, value: preview.items[0].url, displayValue: preview.items[0].label },
      {
        name: "related-links",
        displayLabel: linksLabel,
        typename: "string",
        renderer: { name: RELATED_LINKS_RENDERER },
      },
    );
    record.isReadonly = true;
    Object.assign(record, { linksCollection: { label: linksLabel, target, imodelAccess, labelFactory, preview } });
    records.push(record);
  }
  return { records, totalCount };
}

function createRoleRecord(
  group: {
    key: string;
    roleLabel: string;
    displayLabel: string;
    count: number;
    load: (offset: number, limit: number) => Promise<PropertyRecord[]>;
    replaceRecord: (previous: PropertyRecord, next: PropertyRecord) => void;
  },
  items: PropertyRecord[],
): PropertyRecord {
  const { key, roleLabel, displayLabel, count } = group;
  const children = [...items];
  let record: PropertyRecord;
  if (items.length < count) {
    const autoLoad = items.length === 0;
    const progress = autoLoad
      ? IModelApp.localization.getLocalizedString("Sample:controls.notifications.loading", {
          defaultValue: "Loading...",
        })
      : IModelApp.localization.getLocalizedString("Sample:property-grid.collection-progress", {
          loaded: items.length,
          count,
          defaultValue: "{{loaded}} of {{count}}",
        });
    const action = new PropertyRecord(
      { valueFormat: PropertyValueFormat.Primitive },
      { name: "load-more", displayLabel: progress, typename: "string", renderer: { name: LOAD_REFERENCES_RENDERER } },
    );
    action.isReadonly = true;
    Object.assign(action, {
      autoLoad,
      loadPage: async () => {
        const page = await group.load(items.length, Math.min(REFERENCE_PAGE_SIZE, count - items.length));
        group.replaceRecord(record, createRoleRecord(group, [...items, ...page]));
      },
    });
    children.push(action);
  }
  // Keep multi-item groups as structs throughout paging so existing item keys stay stable when the final page loads.
  record = new PropertyRecord(
    { valueFormat: PropertyValueFormat.Struct, members: Object.fromEntries(children.map((r) => [r.property.name, r])) },
    { name: key, displayLabel: `${displayLabel} (${count})`, typename: REFERENCE_GROUP_TYPE },
  );
  Object.assign(record, { roleLabel });
  record.isReadonly = true;
  record.autoExpand = true;
  return record;
}

interface ReverseNavSpec {
  targetClassName: `${string}.${string}`;
  ownerClassName: `${string}.${string}`;
  relatedBaseClass: "BisCore.Element" | "BisCore.Model";
  propertyName: string;
  relationshipName: `${string}.${string}`;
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
  imodelAccess: ECSqlQueryExecutor & { imodelKey: string };
  target: InstanceKey;
  sources: RelatedSource[];
  getLabelClause: (baseClass: "BisCore.Element" | "BisCore.Model") => Promise<string>;
  offset: number;
  indexOffset: number;
  limit: number;
}) {
  const { imodelAccess, target, sources, getLabelClause, indexOffset, limit } = props;
  let skip = props.offset;
  const items: PropertyRecord[] = [];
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
      const indexLabel = `[${indexOffset + items.length + 1}]`;
      const record = new PropertyRecord(
        {
          valueFormat: PropertyValueFormat.Primitive,
          value: { id: row[0] as string, className: normalizeFullClassName(row[1] as string) },
          displayValue: await formatConcatenatedValue({
            value: parseInstanceLabel(row[2] as string | undefined),
            valueFormatter: labelFormatter,
          }),
        },
        {
          name: indexLabel,
          displayLabel: indexLabel,
          typename: StandardTypeNames.Navigation,
          renderer: { name: NAVIGATION_LINK_RENDERER },
        },
      );
      Object.assign(record, { imodelKey: imodelAccess.imodelKey });
      record.isReadonly = true;
      items.push(record);
    }
    if (items.length === limit) {
      return items;
    }
    skip = 0;
  }
  throw new Error("Related elements changed while loading this page. Reload the properties to refresh them.");
}

export const loadReferencesRenderer: IPropertyValueRenderer = {
  canRender: (record) => "loadPage" in record && typeof record.loadPage === "function",
  render: (record) => {
    const { loadPage, autoLoad } = record as PropertyRecord & { loadPage: () => Promise<void>; autoLoad?: boolean };
    return <LoadMoreReferences load={loadPage} autoLoad={autoLoad} />;
  },
};

function LoadMoreReferences({ load, autoLoad }: { load: () => Promise<void>; autoLoad?: boolean }) {
  const [loading, setLoading] = useState(!!autoLoad);
  const [error, setError] = useState<unknown>();
  const started = useRef(false);

  const runLoad = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      await load();
    } catch (reason) {
      setError(reason);
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    if (autoLoad && !started.current) {
      started.current = true;
      void runLoad();
    }
  }, [autoLoad, runLoad]);

  if (autoLoad && loading && error === undefined) {
    return <CircularProgress size={14} />;
  }

  return (
    <>
      <Button size="small" disabled={loading} onClick={() => void runLoad()}>
        {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-load-more", {
          defaultValue: "Load more",
        })}
      </Button>
      {error !== undefined && (
        <Typography role="alert" color="error">
          {getErrorMessage(error)}
        </Typography>
      )}
    </>
  );
}

function LinksValue({ label, target, imodelAccess, labelFactory, preview }: LinksCollection) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState({ value: "" });
  const [page, setPage] = useState<CollectionPage>();
  const [isPageLoading, setIsPageLoading] = useState(false);
  const [pageError, setPageError] = useState<unknown>();
  const pageRequest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch({ value: search }), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    let cancelled = false;
    const request = ++pageRequest.current;
    // oxlint-disable-next-line react/set-state-in-effect
    setPage(undefined);
    // oxlint-disable-next-line react/set-state-in-effect
    setIsPageLoading(true);
    // oxlint-disable-next-line react/set-state-in-effect
    setPageError(undefined);
    void queryLinksPage({
      target,
      imodelAccess,
      labelFactory,
      pageSize: PAGE_SIZE,
      search: debouncedSearch.value,
    }).then(
      (result) => {
        if (!cancelled && request === pageRequest.current) {
          setPage(result);
          setIsPageLoading(false);
        }
      },
      (reason: unknown) => {
        if (!cancelled && request === pageRequest.current) {
          setPageError(reason);
          setIsPageLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, imodelAccess, isOpen, labelFactory, target]);

  const loadMore = async () => {
    if (!page?.hasMore || !page.items.length) {
      return;
    }
    const request = pageRequest.current;
    setIsPageLoading(true);
    setPageError(undefined);
    try {
      const result = await queryLinksPage({
        target,
        imodelAccess,
        labelFactory,
        pageSize: PAGE_SIZE,
        search: debouncedSearch.value,
        afterId: page.items.at(-1)!.key.id,
      });
      if (request === pageRequest.current) {
        setPage((previous) =>
          previous ? { items: [...previous.items, ...result.items], hasMore: result.hasMore } : result,
        );
      }
    } catch (reason) {
      if (request === pageRequest.current) {
        setPageError(reason);
      }
    } finally {
      if (request === pageRequest.current) {
        setIsPageLoading(false);
      }
    }
  };

  const isSearchPending = search !== debouncedSearch.value;
  const pageItems = isSearchPending ? [] : (page?.items ?? []);
  const hasMore = !isSearchPending && page?.hasMore;
  const isDialogLoading = isPageLoading || isSearchPending;

  return (
    <Stack direction="row" className="ContentPropertiesWidget-related-value">
      <LinkItem item={preview.items[0]} />
      {preview.hasMore ? (
        <Link
          render={<button type="button" />}
          variant="body-sm"
          className="ContentPropertiesWidget-related-view-all"
          aria-haspopup="dialog"
          onClick={() => setIsOpen(true)}
        >
          {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-view-all", {
            defaultValue: "View all",
          })}
        </Link>
      ) : null}
      <Dialog
        open={isOpen}
        onClose={() => setIsOpen(false)}
        fullWidth
        maxWidth="sm"
        aria-labelledby="related-links-title"
      >
        <DialogTitle id="related-links-title">{label}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label={IModelApp.localization.getLocalizedString("Sample:property-grid.collection-search", {
              defaultValue: "Search",
            })}
            value={search}
            onChange={(event) => {
              ++pageRequest.current;
              setSearch(event.target.value);
              setPage(undefined);
              setPageError(undefined);
            }}
          />
          {pageError !== undefined ? <Typography color="error">{getErrorMessage(pageError)}</Typography> : null}
          <ul
            className="ContentPropertiesWidget-related-list ContentPropertiesWidget-related-results"
            aria-label={label}
          >
            {!isDialogLoading && !pageError && !pageItems.length ? (
              <li>
                <Typography variant="body-sm">
                  {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-no-results", {
                    defaultValue: "No items found",
                  })}
                </Typography>
              </li>
            ) : null}
            {pageItems.map((item) => (
              <li key={item.key.id}>
                <LinkItem item={item} />
              </li>
            ))}
          </ul>
          {isDialogLoading ? <CircularProgress size={24} /> : null}
          {hasMore && !isDialogLoading ? (
            <Link render={<button type="button" />} variant="body-sm" onClick={() => void loadMore()}>
              {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-load-more", {
                defaultValue: "Load more",
              })}
            </Link>
          ) : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setIsOpen(false)}>
            {IModelApp.localization.getLocalizedString("Sample:property-grid.collection-close", {
              defaultValue: "Close",
            })}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function LinkItem({ item }: { item: RelatedItemData }) {
  const url = URL.canParse(item.url) ? new URL(item.url) : undefined;
  const label = item.label || item.url;
  return (
    <Tooltip describeChild title={<>{item.url}</>}>
      {url && ["http:", "https:", "mailto:", "pw:"].includes(url.protocol) ? (
        <Link href={item.url} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>
          {label}
        </Link>
      ) : (
        <Typography variant="body-sm">{label}</Typography>
      )}
    </Tooltip>
  );
}

async function queryLinksPage(props: {
  target: InstanceKey;
  imodelAccess: ECSqlQueryExecutor;
  labelFactory: ReturnType<typeof createIModelInstanceLabelSelectClauseFactory>;
  pageSize: number;
  total?: number;
  search?: string;
  afterId?: string;
}): Promise<CollectionPage> {
  const { target, imodelAccess, labelFactory, pageSize, search, afterId } = props;
  const labelClause = await labelFactory.createSelectClause({ classAlias: "related", className: "BisCore.UrlLink" });
  const filters = ["[relationship].[SourceECInstanceId] = ?", "[related].[Url] IS NOT NULL", "[related].[Url] <> ''"];
  const bindings: ECSqlBinding[] = [{ type: "id", value: target.id }];
  if (afterId) {
    filters.push("[related].[ECInstanceId] > ?");
    bindings.push({ type: "id", value: afterId });
  }
  if (search) {
    bindings.push({ type: "string", value: `%${search}%` });
  }
  bindings.push({ type: "int", value: pageSize + (props.total === undefined ? 1 : 0) });
  // Instance-property expressions are supported in SELECT, not in WHERE.
  const query = `SELECT [related].[ECInstanceId] AS [id], ec_classname([related].[ECClassId], 's.c'), (${labelClause}) AS [label], [related].[Url] FROM BisCore.ElementHasLinks [relationship] JOIN BisCore.UrlLink [related] ON [relationship].[TargetECInstanceId] = [related].[ECInstanceId] WHERE ${filters.join(" AND ")}`;
  const reader = imodelAccess.createQueryReader(
    { ecsql: `SELECT * FROM (${query})${search ? " WHERE [label] LIKE ?" : ""} ORDER BY [id] LIMIT ?`, bindings },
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

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
