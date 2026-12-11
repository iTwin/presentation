/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { getClass } from "@itwin/presentation-shared";
import { ECSQL_PREFIX, getLabelSelectClauseClassName, mergeBindings } from "../InternalUtils.js";
import { serializeRelationshipPath } from "../model/Utils.js";
import { renderCalculatedExpression } from "./CalculatedFieldSources.js";

import type {
  EC,
  ECSchemaProvider,
  ECSqlBinding,
  IInstanceLabelSelectClauseFactory,
  RelationshipPath,
} from "@itwin/presentation-shared";
import type {
  CalculatedValueSelector,
  PropertyValueSelector,
  InstanceLabelValueSelector,
  ValueSelector,
} from "../definition-building/ValueSelector.js";
import type { CalculatedField, PropertyField } from "../model/Field.js";
import type { BaseQueryGroup } from "./BaseQuery.js";

export interface ContentQuerySort {
  field: PropertyField | CalculatedField;
  direction: "asc" | "desc";
}

/**
 * The columns selected for one `BaseQueryGroup`, together with the information required to locate
 * descriptor selectors in the returned row.
 */
export interface SelectProjection {
  /** ECSQL clause fragments contributed by this group's projection. */
  clauses: {
    /** Complete `SELECT` clause, including the keyword. */
    select: string;
    /** ORDER BY clause, including stable primary-key tie-breakers, when sorting was requested. */
    orderBy?: string;
  };
  /** Bindings referenced by calculated expressions. */
  bindings?: Record<string, ECSqlBinding>;
  /**
   * Names of the result columns each descriptor value is read from. Rows should be read with
   * `{ rowFormat: "ECSqlPropertyNames" }`, so the loader locates values by these aliases rather than by
   * position. Property selectors sharing a table alias map to the same `$`-blob column; the loader parses
   * that blob once and reads each selector's `propertyName` from it. Calculated selectors map to their own
   * scalar column.
   */
  columnNames: {
    /** Aliases of the primary instance identity columns. */
    primaryKey: { className: string; classId: string; id: string };
    /** Property selector id -> alias of the `$` blob column it is read from. */
    propertyBlobs: Record<string, string>;
    /** Calculated selector id -> alias of its scalar column. */
    calculatedValues: Record<string, string>;
    /** Instance-label selector id -> alias of its computed label column. */
    instanceLabels?: Record<string, { column: string; pathKey: string }>;
    /**
     * Projected related `$`-blob column -> its identity columns, one entry per related blob column
     * actually projected (never `this`'s own blob). `pathKey` is the owned join-path key
     * ({@link serializeRelationshipPath} with `includeInstanceFilters: true`) the blob belongs to;
     * `role` says whether it's the path's target instance or its last step's relationship instance;
     * `className` is the blob's `ec_classname(...)` column. See the projection loop below for how
     * `"target"`/`"relationship"` entries pair up.
     *
     * Example: a path `A-[Rel]->B` with a projected `B` property and a projected `Rel` property yields two
     * entries, one per blob column: `{ b_alias: { className: "b_alias_cls", pathKey: "A-[Rel]->B", role:
     * "target" }, rel_alias: { className: "rel_alias_cls", pathKey: "A-[Rel]->B", role: "relationship" } }`.
     */
    relatedBlobs: Record<string, { className: string; pathKey: string; role: "target" | "relationship" }>;
    /**
     * Related target identity columns projected without a `$` blob (for paths that only have
     * `instanceLabel` selectors and no `property` selectors). Keyed by target alias.
     */
    relatedKeys?: Record<string, { id: string; className: string; pathKey: string }>;
  };
  /** Private sort-key columns read by the keyset cursor and re-emitted in the ECSQL `ORDER BY`. */
  sort: { fieldId: string; column: string; direction: "asc" | "desc" }[];
}

/**
 * Builds the SELECT projection for one base-query group. Property selectors sharing one table alias
 * read from a single `$` blob; each calculated selector has its own scalar result column.
 */
export async function buildSelectProjection(props: {
  schemaProvider: ECSchemaProvider;
  selectors: Record<ValueSelector["id"], ValueSelector>;
  group: BaseQueryGroup;
  sorting?: ContentQuerySort[];
  /**
   * Join-path keys (`serializeRelationshipPath(path, { includeInstanceFilters: true })`) this group owns
   * for `SELECT` projection — a selector whose path is not in this set is skipped even if `group`'s alias
   * map can resolve it (e.g. a path that overflowed into another group). Direct properties and calculated
   * selectors share the key `""`, owned by whichever group's set contains it — normally the anchor only.
   */
  ownedPathKeys: Set<string>;
  /** Selects computed Presentation labels for related instances. */
  labelsFactory?: IInstanceLabelSelectClauseFactory;
}): Promise<SelectProjection> {
  const { schemaProvider, selectors, group, sorting = [], ownedPathKeys, labelsFactory } = props;
  const primaryKey = {
    className: `${ECSQL_PREFIX}primary_class_name`,
    classId: `${ECSQL_PREFIX}primary_class_id`,
    id: `${ECSQL_PREFIX}primary_instance_id`,
  };
  const select = [
    `ec_classname([${group.parts.primaryClassAlias}].[ECClassId], 's.c') AS [${primaryKey.className}]`,
    // Ordering and paging by the numeric class id lets SQLite use an index, unlike the computed class name.
    `[${group.parts.primaryClassAlias}].[ECClassId] AS [${primaryKey.classId}]`,
    `[${group.parts.primaryClassAlias}].[ECInstanceId] AS [${primaryKey.id}]`,
  ];

  const propertyBlobs: Record<string, string> = {};
  const instanceLabels: NonNullable<SelectProjection["columnNames"]["instanceLabels"]> = {};
  const propertySelectors = Object.values(selectors).filter(
    (selector): selector is PropertyValueSelector => selector.kind === "property",
  );
  const relationshipClassNames = await collectRelationshipClassNames({ schemaProvider, selectors: propertySelectors });
  const projectedAliases = new Set<string>();
  const relatedBlobs: SelectProjection["columnNames"]["relatedBlobs"] = {};
  const projectBlob = (alias: string): void => {
    if (!projectedAliases.has(alias)) {
      select.push(`[${alias}].$ AS [${alias}]`);
      projectedAliases.add(alias);
    }
  };
  // Projects an alias's `$` blob plus its class-name column and `relatedBlobs` entry, once per alias.
  const projectRelatedBlob = (relatedBlobProps: {
    alias: string;
    pathKey: string;
    role: "target" | "relationship";
  }): void => {
    const { alias, pathKey, role } = relatedBlobProps;
    if (alias in relatedBlobs) {
      return;
    }
    projectBlob(alias);
    const classNameColumn = `${alias}_cls`;
    select.push(`ec_classname([${alias}].[ECClassId], 's.c') AS [${classNameColumn}]`);
    relatedBlobs[alias] = { className: classNameColumn, pathKey, role };
  };
  for (const selector of propertySelectors) {
    const key = serializeRelationshipPath({ path: selector.pathFromTarget, includeInstanceFilters: true });
    if (!ownedPathKeys.has(key)) {
      continue;
    }
    const alias = resolvePropertyAlias({
      pathFromTarget: selector.pathFromTarget,
      isRelationshipProperty: relationshipClassNames.has(selector.propertyClassName),
      group,
    });
    if (!alias) {
      continue;
    }
    if (!selector.pathFromTarget) {
      projectBlob(alias);
    } else {
      const role = relationshipClassNames.has(selector.propertyClassName) ? "relationship" : "target";
      // A `"target"` entry is projected for every owned related path key that has at least one projected
      // selector, even one with only relationship-class selectors below — so a `"relationship"` entry
      // never exists without a paired `"target"` one.
      projectRelatedBlob({ alias, pathKey: key, role });
      if (role === "relationship") {
        const targetAlias = group.parts.relatedClassAliases.get(key)!.target;
        projectRelatedBlob({ alias: targetAlias, pathKey: key, role: "target" });
      }
    }
    propertyBlobs[selector.id] = alias;
  }

  const instanceLabelSelectors = Object.values(selectors).filter(
    (selector): selector is InstanceLabelValueSelector => selector.kind === "instanceLabel",
  );
  const relatedKeys: NonNullable<SelectProjection["columnNames"]["relatedKeys"]> = {};
  for (const [index, selector] of instanceLabelSelectors.entries()) {
    const key = serializeRelationshipPath({ path: selector.pathFromTarget, includeInstanceFilters: true });
    if (!ownedPathKeys.has(key)) {
      continue;
    }
    const aliases = group.parts.relatedClassAliases.get(key);
    if (!aliases) {
      continue;
    }
    if (!labelsFactory) {
      throw new Error("An instance-label selector requires an instance label select clause factory.");
    }
    const targetClassName = selector.pathFromTarget[selector.pathFromTarget.length - 1].targetClassName;
    const className = await getLabelSelectClauseClassName(schemaProvider, targetClassName);
    const labelClause = await labelsFactory.createSelectClause({ classAlias: aliases.target, className });
    const column = `${ECSQL_PREFIX}label_${index}`;
    select.push(`${labelClause} AS [${column}]`);
    instanceLabels[selector.id] = { column, pathKey: key };
    if (!(aliases.target in relatedBlobs) && !(aliases.target in relatedKeys)) {
      const idColumn = `${aliases.target}_id`;
      const classNameColumn = `${aliases.target}_cls`;
      select.push(
        `[${aliases.target}].[ECInstanceId] AS [${idColumn}]`,
        `ec_classname([${aliases.target}].[ECClassId], 's.c') AS [${classNameColumn}]`,
      );
      relatedKeys[aliases.target] = { id: idColumn, className: classNameColumn, pathKey: key };
    }
  }

  const bindings: Record<string, ECSqlBinding> = {};
  const calculatedValues: Record<string, string> = {};
  // A calculated field the group has no alias for doesn't apply to its source: its value is omitted and
  // its sort column selects NULL, preserving the shared UNION/keyset column layout.
  const { calculatedFieldAliases } = group.parts;
  const calculatedSelectors = ownedPathKeys.has("")
    ? Object.values(selectors).filter(
        (selector): selector is CalculatedValueSelector =>
          selector.kind === "calculated" && calculatedFieldAliases.has(selector.id),
      )
    : [];
  for (const [index, selector] of calculatedSelectors.entries()) {
    // Alias by a controlled name rather than the raw selector id so ids with special characters (e.g. `:`)
    // stay addressable under the name-based row format.
    const column = `${ECSQL_PREFIX}calc_${index}`;
    const expression = renderCalculatedExpression({
      field: selector,
      alias: calculatedFieldAliases.get(selector.id)!,
      primaryAlias: group.parts.primaryClassAlias,
    });
    select.push(`${expression} AS [${column}]`);
    calculatedValues[selector.id] = column;
    mergeBindings(bindings, selector.bindings);
  }

  const sort: SelectProjection["sort"] = [];
  for (const [index, entry] of sorting.entries()) {
    const column = `${ECSQL_PREFIX}sort_${index}`;
    const selector =
      entry.field.kind === "calculated" && !calculatedFieldAliases.has(entry.field.id)
        ? { selector: "NULL" }
        : resolveSortSelector({ field: entry.field, group });
    // Emit the sort key as a private column so the loader can read its value into the keyset cursor.
    select.push(`${selector.selector} AS [${column}]`);
    mergeBindings(bindings, selector.bindings);
    sort.push({ fieldId: entry.field.id, column, direction: entry.direction });
  }
  const orderBy =
    sort.length > 0
      ? `ORDER BY ${sort.map((entry) => `[${entry.column}] ${entry.direction.toUpperCase()}`).join(", ")}, [${primaryKey.classId}] ASC, [${primaryKey.id}] ASC`
      : undefined;

  return {
    clauses: { select: `SELECT ${select.join(",\n")}`, ...(orderBy ? { orderBy } : undefined) },
    ...(Object.keys(bindings).length > 0 ? { bindings } : undefined),
    columnNames: {
      primaryKey,
      propertyBlobs,
      calculatedValues,
      instanceLabels,
      relatedBlobs,
      ...(Object.keys(relatedKeys).length > 0 ? { relatedKeys } : undefined),
    },
    sort,
  };
}

function resolvePropertyAlias(props: {
  pathFromTarget: RelationshipPath | undefined;
  isRelationshipProperty: boolean;
  group: BaseQueryGroup;
}): string | undefined {
  const { pathFromTarget, isRelationshipProperty, group } = props;
  if (!pathFromTarget?.length) {
    return group.parts.primaryClassAlias;
  }
  // Keys in `relatedClassAliases` include per-step `instanceFilter`, so the lookup must serialize the path
  // the same way; otherwise a filtered path fails to match its alias.
  const aliases = group.parts.relatedClassAliases.get(
    serializeRelationshipPath({ path: pathFromTarget, includeInstanceFilters: true }),
  );
  if (!aliases) {
    return undefined;
  }
  return isRelationshipProperty ? aliases.relationship : aliases.target;
}

async function collectRelationshipClassNames(props: {
  schemaProvider: ECSchemaProvider;
  selectors: PropertyValueSelector[];
}): Promise<Set<EC.FullClassNameDotNotation>> {
  const classNames = new Set(
    props.selectors
      .filter((selector) => selector.pathFromTarget !== undefined)
      .map((selector) => selector.propertyClassName),
  );
  const classes = await Promise.all(
    classNames.values().map(async (className) => getClass(props.schemaProvider, className)),
  );
  return new Set(classes.filter((ecClass) => ecClass.isRelationshipClass()).map((ecClass) => ecClass.fullName));
}

function resolveSortSelector(props: { field: PropertyField | CalculatedField; group: BaseQueryGroup }): {
  selector: string;
  bindings?: Record<string, ECSqlBinding>;
} {
  if (props.field.kind === "property") {
    const alias = resolvePropertyAlias({
      pathFromTarget: props.field.related?.pathFromTarget,
      isRelationshipProperty: props.field.related?.propertyClassKind === "relationship",
      group: props.group,
    });
    if (!alias) {
      throw new Error(
        `Cannot sort by field "${props.field.id}" because its relationship path is not joined by this query group.`,
      );
    }
    return { selector: `[${alias}].$->[${props.field.propertyName}]` };
  }
  const expression = renderCalculatedExpression({
    field: props.field,
    alias: props.group.parts.calculatedFieldAliases.get(props.field.id)!,
    primaryAlias: props.group.parts.primaryClassAlias,
  });
  return { selector: expression, bindings: props.field.bindings };
}
