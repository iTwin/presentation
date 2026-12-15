/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { ECSql } from "@itwin/presentation-shared";
import { ECSQL_PREFIX, mergeBindings, PRIMARY_CLASS_ALIAS, substituteExpressionAlias } from "../InternalUtils.js";

import type { Id64String } from "@itwin/core-bentley";
import type { EC, ECSqlBinding } from "@itwin/presentation-shared";
import type { ContentTarget } from "../ContentTarget.js";

export const TARGET_FILTER_JOIN_ALIAS = `${ECSQL_PREFIX}TargetInstanceIds`;

interface BuildTargetQueryPartsOptions {
  /** Class to select from. Defaults to `target.primaryClass`; source resolution may select a narrower class. */
  primaryClassName?: EC.FullClassNameDotNotation;
  /** Whether to include subclasses. Defaults to true. */
  polymorphic?: boolean;
  /** Alias of the primary class in the query. */
  primaryAlias?: string;
}

/** Where a target-scoped query reads its primary instances from. Render it with {@link createTargetFromClause}. */
export interface TargetQuerySource {
  /** `[ONLY ]<class>` selector of the primary class. */
  primaryClassSelector: string;
  /** Alias of the primary class. */
  primaryClassAlias: string;
  /** The `IdSet` binding the query starts from and its IDs, when the target has explicit instance IDs. */
  instanceIds?: { binding: string; ids: ReadonlySet<Id64String> };
}

/**
 * Builds the source, filter and bindings of a target-scoped query.
 *
 * `primaryAlias` defaults to {@link PRIMARY_CLASS_ALIAS} — the alias used everywhere else in
 * generated queries. Pass a different alias when the target is scoped to a different alias in the
 * same query (e.g. the inner scope of a two-target overlap check); the ID-set alias and binding
 * name are suffixed with it so two calls in one query never collide.
 */
export function buildTargetQueryParts(
  target: ContentTarget,
  options: BuildTargetQueryPartsOptions = {},
): TargetQuerySource & { where?: string; bindings?: Record<string, ECSqlBinding> } {
  const primaryClassAlias = options.primaryAlias ?? PRIMARY_CLASS_ALIAS;
  const primaryClassSelector = `${options.polymorphic === false ? "ONLY " : ""}${ECSql.createClassSelector(options.primaryClassName ?? target.primaryClass)}`;

  const bindings: Record<string, ECSqlBinding> = {};
  let instanceIds: TargetQuerySource["instanceIds"];
  let where: string | undefined;

  if (target.instanceIds) {
    const binding =
      primaryClassAlias === PRIMARY_CLASS_ALIAS
        ? TARGET_FILTER_JOIN_ALIAS
        : `${TARGET_FILTER_JOIN_ALIAS}_${primaryClassAlias}`;
    instanceIds = { binding, ids: new Set(target.instanceIds) };
    mergeBindings(bindings, { [binding]: { type: "idset", value: target.instanceIds } });
  }

  if (target.instanceFilter) {
    const alias = target.instanceFilter.primaryClassAlias ?? PRIMARY_CLASS_ALIAS;
    where = substituteExpressionAlias({
      expression: target.instanceFilter.expression,
      fromAlias: alias,
      toAlias: primaryClassAlias,
    });
    mergeBindings(bindings, target.instanceFilter.bindings);
  }

  return {
    primaryClassSelector,
    primaryClassAlias,
    ...(instanceIds ? { instanceIds } : undefined),
    ...(where ? { where } : undefined),
    ...(Object.keys(bindings).length > 0 ? { bindings } : undefined),
  };
}

/**
 * Renders the `FROM` clause of a target-scoped query. With an `idSetBinding` (by default, the target's own)
 * the query starts from that `IdSet` and looks up the primary instances by ID.
 */
export function createTargetFromClause(
  source: TargetQuerySource,
  idSetBinding: string | undefined = source.instanceIds?.binding,
): string {
  const primary = `${source.primaryClassSelector} [${source.primaryClassAlias}]`;
  if (!idSetBinding) {
    return `FROM ${primary}`;
  }
  // CROSS JOIN keeps IdSet first so SQLite looks up selected IDs instead of scanning the class.
  return `FROM IdSet(:${idSetBinding}) [${idSetBinding}] CROSS JOIN ${primary} ON [${source.primaryClassAlias}].[ECInstanceId] = [${idSetBinding}].[id]`;
}
