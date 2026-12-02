/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { getClass } from "@itwin/presentation-shared";

import type {
  DeepReadonly,
  EC,
  ECSchemaProvider,
  ECSqlBinding,
  NonEmptyArray,
  RelationshipPath,
} from "@itwin/presentation-shared";
import type { CategoryContext, NonEmptyRelationshipPath, RelationshipMeaning } from "./ContentTarget.js";
import type { StepPropertySpec } from "./model/PropertySpec.js";

/**
 * Appends the classes named by step specs to inherited ancestry. Every `target` and `relationship` spec
 * counts, whether or not it selects properties, if `include` accepts it. Classes are ordered by path
 * step with relationship classes first, deduplicated, and offset by `stepIndexOffset` into full-path
 * indexes. Each entry records its step's relationship meaning: the spec's own, else `relationshipMeaning`. Inputs
 * are not modified.
 */
export function buildCategoryContext(props: {
  inheritedContext: Readonly<CategoryContext>;
  properties: DeepReadonly<StepPropertySpec[]>;
  /** The declaration's relationship meaning, used for steps that don't set their own. */
  relationshipMeaning: RelationshipMeaning;
  stepIndexOffset: number;
  include: (entry: CategoryContext[number]) => boolean;
}): CategoryContext {
  const entries = props.properties
    .flatMap((spec): CategoryContext => {
      const stepIndex = props.stepIndexOffset + spec.stepIndex;
      const relationshipMeaning = spec.relationshipMeaning ?? props.relationshipMeaning;
      return [
        ...(spec.relationship ? [{ stepIndex, kind: "relationshipClass" as const, relationshipMeaning }] : []),
        ...(spec.target ? [{ stepIndex, kind: "targetClass" as const, relationshipMeaning }] : []),
      ];
    })
    .filter(props.include)
    .sort(
      (first, second) =>
        first.stepIndex - second.stepIndex ||
        (first.kind === second.kind ? 0 : first.kind === "relationshipClass" ? -1 : 1),
    );
  const uniqueEntries = new Map(entries.map((entry) => [`${entry.stepIndex}:${entry.kind}`, entry]));
  return [...props.inheritedContext, ...uniqueEntries.values()];
}

/**
 * Serializes a category context into a key that is equal for contexts producing the same category placement. Only
 * the outermost entry's relationship meaning affects placement, so other entries' meanings are left out.
 */
export function getCategoryContextKey(context: Readonly<CategoryContext>): string {
  return JSON.stringify(
    context.map(({ stepIndex, kind, relationshipMeaning }, index) =>
      index === 0 ? [stepIndex, kind, relationshipMeaning] : [stepIndex, kind],
    ),
  );
}

/**
 * Prefix applied to internally generated ECSQL binding names
 * to avoid collisions with consumer-supplied filter bindings.
 *
 * @internal
 */
export const ECSQL_PREFIX = "pres_";

/**
 * Alias assigned to the primary (target) class in generated content queries. Matches the default
 * `primaryClassAlias` / `targetAlias` of the public `instanceFilter` / calculated-field APIs, so
 * consumer-authored expressions referencing `this.` resolve against the same alias.
 *
 * @internal
 */
export const PRIMARY_CLASS_ALIAS = "this";

/**
 * Rewrites references to `fromAlias` within a consumer-authored ECSQL expression to the query's actual
 * `toAlias`, handling both the bracketed (`[fromAlias].`) and bare (`fromAlias.`) forms. Only alias
 * references followed by a member access (a `.`) are rewritten; a bare occurrence not followed by `.`
 * is left untouched. Used to bind an expression's chosen alias (an instance filter's
 * `primaryClassAlias` or a calculated field's `targetAlias`) to {@link PRIMARY_CLASS_ALIAS}.
 *
 * @internal
 */
export function substituteExpressionAlias(props: { expression: string; fromAlias: string; toAlias: string }): string {
  const pattern = new RegExp(`(?:\\[${props.fromAlias}\\]|\\b${props.fromAlias})\\.`, "g");
  return props.expression.replace(pattern, `[${props.toAlias}].`);
}

/**
 * Gets the entry for `key` from `map`, or inserts and returns `createFunc()` when absent.
 * Accepts any map-like object — both `Map` and `WeakMap` satisfy the structural constraint.
 *
 * @internal
 */
export function getOrCreate<TKey, TValue>({
  map,
  key,
  createFunc,
}: {
  map: { get(key: TKey): TValue | undefined; set(key: TKey, value: TValue): unknown };
  key: TKey;
  createFunc: () => TValue;
}): TValue {
  let entry = map.get(key);
  if (entry === undefined) {
    entry = createFunc();
    map.set(key, entry);
  }
  return entry;
}

/**
 * Returns the class name to pass to an `IInstanceLabelSelectClauseFactory` when selecting labels of `className`
 * instances. Label factories pick label clauses by class inheritance, which doesn't work for mixins: the classes
 * implementing a mixin don't derive from its base classes (e.g. `BisCore.Element`). So for a mixin, this returns
 * `undefined`, making the factory include label clauses of all classes.
 */
export async function getLabelSelectClauseClassName(
  schemaProvider: ECSchemaProvider,
  className: EC.FullClassNameDotNotation,
): Promise<EC.FullClassNameDotNotation | undefined> {
  const ecClass = await getClass(schemaProvider, className);
  return ecClass.isMixin() ? undefined : className;
}

/**
 * Resolves the class a declaration scoped to `declaredClass` starts from within a request for
 * `requestedClass`: the more derived of the two classes, or `undefined` when neither derives from
 * the other (the declaration cannot apply to any requested instance).
 */
export async function resolveEffectiveSourceClass(
  schemaProvider: Pick<ECSchemaProvider, "classDerivesFrom">,
  requestedClass: EC.FullClassNameDotNotation,
  declaredClass: EC.FullClassNameDotNotation,
): Promise<EC.FullClassNameDotNotation | undefined> {
  if (requestedClass === declaredClass || (await schemaProvider.classDerivesFrom(requestedClass, declaredClass))) {
    return requestedClass;
  }
  return (await schemaProvider.classDerivesFrom(declaredClass, requestedClass)) ? declaredClass : undefined;
}

/**
 * Returns the class the step's relationship allows at the step's starting end — from the source constraint for
 * a forward step, the target constraint for a reversed one: its abstract class, or its only class. Returns
 * `undefined` when there's no such single class.
 *
 * @throws if the step's relationship isn't a relationship class.
 */
export async function getStepSourceConstraintClassName(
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
 * Returns whether a schema version is at or above a `read.write.minor` version (inclusive).
 * Comparison order is write, then read, then minor.
 *
 * @internal
 */
export function isSchemaVersionAtLeast(version: EC.SchemaVersion, minVersion: string): boolean {
  const [minRead, minWrite, minMinor] = minVersion.split(".").map(Number);
  if (version.write !== minWrite) {
    return version.write > minWrite;
  }
  if (version.read !== minRead) {
    return version.read > minRead;
  }
  return version.minor >= minMinor;
}

/**
 * Returns whether a schema version is below a `read.write.minor` version (exclusive).
 * Comparison order is write, then read, then minor.
 *
 * @internal
 */
export function isSchemaVersionBelow(version: EC.SchemaVersion, maxVersion: string): boolean {
  const [maxRead, maxWrite, maxMinor] = maxVersion.split(".").map(Number);
  if (version.write !== maxWrite) {
    return version.write < maxWrite;
  }
  if (version.read !== maxRead) {
    return version.read < maxRead;
  }
  return version.minor < maxMinor;
}

/**
 * Runs `expand` over every input in parallel and concatenates the resulting arrays into a single
 * flat array (preserving input order). A concise replacement for `(await Promise.all(...)).flat()`.
 *
 * @internal
 */
export async function collectInParallel<TInput, TOutput>({
  inputs,
  expand,
}: {
  inputs: readonly TInput[];
  expand: (input: TInput) => Promise<TOutput[]>;
}): Promise<TOutput[]> {
  return (await Promise.all(inputs.map(expand))).flat();
}

/**
 * Produces a stable JSON representation with recursively sorted object keys, so key order does not
 * affect the result. ID sets are represented as sorted arrays, and undefined object properties are
 * omitted like in `JSON.stringify`. Useful for hashing or structural equality comparisons of plain data.
 *
 * @internal
 */
export function stableStringify(value: unknown): string {
  if (value instanceof Set) {
    // lexicographical sorting is expected here
    // oxlint-disable-next-line typescript/require-array-sort-compare
    return stableStringify([...value].sort());
  }
  if (value === null || value === undefined || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/**
 * Resolves a class's display label (its label, else its name).
 *
 * @internal
 */
export async function getClassLabel({
  imodelAccess,
  className,
}: {
  imodelAccess: ECSchemaProvider;
  className: EC.FullClassNameDotNotation;
}): Promise<string> {
  const ecClass = await getClass(imodelAccess, className);
  return ecClass.label ?? ecClass.name;
}

/**
 * Merges `source` ECSQL bindings into `target` in place. A binding name may repeat only with an
 * identical value (harmless — e.g. a shared join prefix or a repeated selector contributing the same
 * binding); the same name reused with a *different* value is a real conflict that would misbind the
 * query, so it throws.
 *
 * @internal
 */
export function mergeBindings(
  target: Record<string, ECSqlBinding>,
  source: Record<string, ECSqlBinding> | undefined,
): void {
  if (!source) {
    return;
  }
  for (const [name, binding] of Object.entries(source)) {
    if (name in target && stableStringify(target[name]) !== stableStringify(binding)) {
      throw new Error(`Duplicate ECSQL binding name "${name}" with different values.`);
    }
    target[name] = binding;
  }
}

/**
 * Returns the given relationship path typed as {@link NonEmptyArray}, e.g. for use as a related property
 * field's or selector's `pathFromTarget`.
 *
 * @throws Error if `path` is empty.
 */
export function toNonEmptyRelationshipPath(path: RelationshipPath): NonEmptyRelationshipPath {
  if (!isNonEmptyArray(path)) {
    throw new Error("Expected a non-empty relationship path.");
  }
  return path;
}

/** Narrows an array to {@link NonEmptyArray} when it has at least one element. */
export function isNonEmptyArray<T>(array: T[]): array is NonEmptyArray<T> {
  return array.length > 0;
}
