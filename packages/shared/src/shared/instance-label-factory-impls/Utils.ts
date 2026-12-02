/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import {
  createConcatenatedValueJsonSelector,
  createRawPropertyValueSelector,
} from "../ecsql-snippets/ECSqlValueSelectorSnippets.js";

import type { TypedValueSelectClauseProps } from "../ecsql-snippets/ECSqlValueSelectorSnippets.js";

export const ALIAS_PREFIX = "pres_";

/**
 * Creates an ECSQL selector that reads the property from the actual class of the instance, rather than from
 * the class the alias is selected from. This allows reading properties of subclasses when selecting from a base
 * class or a mixin.
 *
 * The property is marked optional, so that rows whose class doesn't have the property are not filtered out,
 * and `NULL` is selected for them instead.
 *
 * Note: Navigation property components (e.g. `Parent.Id`) can't be accessed this way - use
 * `createInstanceNavigationPropertyIdSelector` instead.
 */
export function createInstancePropertyValueSelector(classAlias: string, propertyName: string): string {
  return `[${classAlias}].$->[${propertyName}]?`;
}

/**
 * Same as `createInstancePropertyValueSelector`, but selects the target instance ID of a navigation property.
 *
 * Instance access returns navigation property values as JSON, so the ID has to be extracted from it and converted
 * from hex string, to be comparable with `ECInstanceId`.
 */
export function createInstanceNavigationPropertyIdSelector(classAlias: string, propertyName: string): string {
  return `HexToId(json_extract(${createInstancePropertyValueSelector(classAlias, propertyName)}, '$.Id'))`;
}

export function createECInstanceIdSuffixSelectors(classAlias: string): TypedValueSelectClauseProps[] {
  return [
    { value: ` [`, type: "String" },
    { selector: `CAST(base36(${createRawPropertyValueSelector(classAlias, "ECInstanceId")} >> 40) AS TEXT)` },
    { value: `-`, type: "String" },
    {
      selector: `CAST(base36(${createRawPropertyValueSelector(classAlias, "ECInstanceId")} & ((1 << 40) - 1)) AS TEXT)`,
    },
    { value: `]`, type: "String" },
  ];
}

export function concatenate(
  props: { selectorsConcatenator?: (selectors: TypedValueSelectClauseProps[], checkSelector?: string) => string },
  selectors: TypedValueSelectClauseProps[],
  checkSelector?: string,
): string {
  return (props.selectorsConcatenator ?? createConcatenatedValueJsonSelector)(selectors, checkSelector);
}
