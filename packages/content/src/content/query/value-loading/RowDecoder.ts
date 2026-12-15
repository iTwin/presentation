/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { assert } from "@itwin/core-bentley";
import { parseInstanceLabel } from "@itwin/presentation-shared";
import { serializeRelationshipPath } from "../../model/Utils.js";
import { convertDateTimeValues, toDateValue } from "./DateValues.js";

import type { EC, ECSqlQueryRow, InstanceKey, Value, ValueDescriptor } from "@itwin/presentation-shared";
import type { CardinalityHint } from "../../ContentTarget.js";
import type { ContentDefinition } from "../../definition-building/BuildContentDefinition.js";
import type { ContentDescriptor } from "../../model/ContentDescriptor.js";
import type { ContentValues, RelatedInstanceEntry } from "../../model/ContentItem.js";
import type { PropertyField } from "../../model/Field.js";
import type { SelectProjection } from "../SelectBuilder.js";

/**
 * One primary instance's stitched SQL-backed values. Every selector stores one value per contributing
 * instance, regardless of query cardinality. Direct and calculated values have one entry; related
 * values align with their path's related-instance entries. EC array properties remain nested values.
 */
export interface GroupValues {
  selectorValues: Map<string, Value[]>;
  relatedInstances: Map<string, RelatedInstanceEntry[]>;
}

/**
 * Reads the primary instance key from a result row using the projection's class and instance column
 * aliases. The class column is projected via `ec_classname(..., 's.c')`, so it already holds the
 * dot-notation full class name expected by {@link InstanceKey}.
 */
export function decodePrimaryKey(props: {
  row: ECSqlQueryRow;
  columnNames: SelectProjection["columnNames"];
}): InstanceKey {
  const { row, columnNames } = props;
  return { className: row[columnNames.primaryKey.className], id: row[columnNames.primaryKey.id] };
}

/**
 * Serializes an instance key into a string that's unique across classes, unlike `ECInstanceId` alone —
 * e.g. a `bis.Model` and the `bis.Element` it models share an `ECInstanceId`, so keying by id alone would
 * merge their values.
 */
export function toInstanceKeyString(key: InstanceKey): string {
  return `${key.className}:${key.id}`;
}

export type RowDecoder = (row: ECSqlQueryRow) => {
  selectorValues: Map<string, Value>;
  relatedInstances: Map<string, RelatedInstanceEntry>;
};

export type PropertyValueReader = (className: string, value: Value | null) => Value;

interface PropertyRead {
  selectorId: string;
  read: PropertyValueReader;
  applicableClassNames?: ReadonlySet<string>;
}

interface ColumnPropertyReads {
  byProperty: Map<string, PropertyRead[]>;
  /** Lazily populated cache of `(className -> propertyName -> matching PropertyRead[])`. */
  byClassAndProperty: Map<string, Map<string, PropertyRead[]>>;
}

export function createRowDecoder(props: {
  columnNames: SelectProjection["columnNames"];
  selectors: ContentDefinition["selectors"];
}): RowDecoder {
  const { columnNames, selectors } = props;
  const propertyReadsByColumn = new Map<string, ColumnPropertyReads>();
  for (const [selectorId, column] of Object.entries(columnNames.propertyBlobs)) {
    assert(Object.hasOwn(selectors, selectorId), `Missing selector "${selectorId}".`);
    const selector = selectors[selectorId];
    assert(selector.kind === "property", `Selector "${selectorId}" is not a property selector.`);
    let columnReads = propertyReadsByColumn.get(column);
    if (!columnReads) {
      columnReads = { byProperty: new Map(), byClassAndProperty: new Map() };
      propertyReadsByColumn.set(column, columnReads);
    }
    let list = columnReads.byProperty.get(selector.propertyName);
    if (!list) {
      list = [];
      columnReads.byProperty.set(selector.propertyName, list);
    }
    list.push({ selectorId, read: selector.read, applicableClassNames: selector.applicableClassNames });
  }

  return (row) => decodeRow({ row, columnNames, propertyReadsByColumn });
}

/**
 * Decodes one result row into its selector values and the related-instance identities carried by its
 * related `$` blobs.
 */
function decodeRow(props: {
  row: ECSqlQueryRow;
  columnNames: SelectProjection["columnNames"];
  propertyReadsByColumn: Map<string, ColumnPropertyReads>;
}): { selectorValues: Map<string, Value>; relatedInstances: Map<string, RelatedInstanceEntry> } {
  const { row, columnNames, propertyReadsByColumn } = props;

  // Property selectors sharing a table alias read from the same `$` blob column, so each blob is parsed
  // once here and reused both for those selectors' values and for the related-instance identity below. A
  // `null` blob (outer-join miss, or a class/group that doesn't supply the value) leaves its selectors
  // out of the map and contributes no identity.
  const parsedBlobs = new Map<string, Record<string, Value | null> | undefined>();
  const parseBlob = (column: string): Record<string, Value | null> | undefined => {
    if (parsedBlobs.has(column)) {
      return parsedBlobs.get(column);
    }
    const raw: unknown = row[column];
    let parsed: Record<string, Value | null> | undefined;
    if (raw !== undefined && raw !== null) {
      assert(typeof raw === "string", `Expected JSON blob for column "${column}", got ${typeof raw}.`);
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        throw new Error(`Failed to parse instance JSON for column "${column}".`);
      }
      assert(isPropertyObject(value), `Expected an instance JSON object for column "${column}".`);
      parsed = value;
    }
    parsedBlobs.set(column, parsed);
    return parsed;
  };

  const selectorValues = new Map<string, Value>();
  for (const [column, { byProperty, byClassAndProperty }] of propertyReadsByColumn) {
    const blob = parseBlob(column);
    if (!blob) {
      continue;
    }
    const classColumn =
      column in columnNames.relatedBlobs
        ? columnNames.relatedBlobs[column].className
        : columnNames.primaryKey.className;
    const className: unknown = row[classColumn];
    assert(typeof className === "string", `Expected string class name in column "${classColumn}".`);
    let classCache = byClassAndProperty.get(className);
    if (!classCache) {
      classCache = new Map();
      byClassAndProperty.set(className, classCache);
    }
    for (const [propertyName, rawValue] of Object.entries(blob)) {
      if (rawValue === undefined || rawValue === null) {
        continue;
      }
      let reads = classCache.get(propertyName);
      if (reads === undefined) {
        const candidates = byProperty.get(propertyName);
        if (!candidates) {
          reads = [];
        } else {
          reads = [];
          for (const candidate of candidates) {
            if (!candidate.applicableClassNames || candidate.applicableClassNames.has(className)) {
              reads.push(candidate);
            }
          }
        }
        classCache.set(propertyName, reads);
      }
      for (const { selectorId, read } of reads) {
        const value = read(className, rawValue);
        if (value !== undefined) {
          selectorValues.set(selectorId, value);
        }
      }
    }
  }
  for (const [selectorId, { column }] of Object.entries(columnNames.instanceLabels ?? {})) {
    const raw: unknown = row[column];
    assert(
      raw === undefined || raw === null || typeof raw === "string",
      `Expected label string in column "${column}".`,
    );
    selectorValues.set(selectorId, parseInstanceLabel(typeof raw === "string" ? raw : undefined));
  }
  // Calculated selectors read directly from their scalar column, no blob involved.
  for (const [selectorId, column] of Object.entries(columnNames.calculatedValues)) {
    const value = row[column];
    if (value !== undefined && value !== null) {
      selectorValues.set(selectorId, value);
    }
  }

  const relatedInstances = new Map<string, RelatedInstanceEntry>();
  const relationshipKeys = new Map<string, InstanceKey>();
  for (const [column, { className: classNameColumn, pathKey, role }] of Object.entries(columnNames.relatedBlobs)) {
    const blob = parseBlob(column);
    if (!blob) {
      continue;
    }
    const id = blob.ECInstanceId;
    assert(typeof id === "string", `Expected string "ECInstanceId" in blob column "${column}".`);
    const className: unknown = row[classNameColumn];
    assert(typeof className === "string", `Expected string class name in column "${classNameColumn}".`);
    const key: InstanceKey = { className: className as EC.FullClassNameDotNotation, id };
    if (role === "target") {
      relatedInstances.set(pathKey, { key });
    } else {
      relationshipKeys.set(pathKey, key);
    }
  }
  // `buildSelectProjection` always projects a path's target blob alongside its relationship blob, so
  // every `relationshipKey` here finds a matching entry already in `relatedInstances`.
  for (const [pathKey, relationshipKey] of relationshipKeys) {
    const entry = relatedInstances.get(pathKey);
    if (entry) {
      entry.relationshipKey = relationshipKey;
    }
  }
  for (const { id: idColumn, className: classNameColumn, pathKey } of Object.values(columnNames.relatedKeys ?? {})) {
    const id: unknown = row[idColumn];
    if (id === undefined || id === null) {
      continue;
    }
    assert(typeof id === "string", `Expected string "ECInstanceId" in column "${idColumn}".`);
    const className: unknown = row[classNameColumn];
    assert(typeof className === "string", `Expected string class name in column "${classNameColumn}".`);
    relatedInstances.set(pathKey, { key: { className: className as EC.FullClassNameDotNotation, id } });
  }

  return { selectorValues, relatedInstances };
}

function isPropertyObject(value: unknown): value is Record<string, Value> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type PropertyValueDecoder = (value: Value | null) => Value;

export function createPropertyValueDecoder(type: ValueDescriptor): PropertyValueDecoder {
  const decode = createNonNullPropertyValueDecoder(type);
  return (value) => (value === undefined || value === null ? undefined : decode(value));
}

function createNonNullPropertyValueDecoder(type: ValueDescriptor): (value: NonNullable<Value>) => Value {
  switch (type.kind) {
    case "navigation":
      return (value) => {
        assert(
          isPropertyObject(value) && typeof value.Id === "string",
          "Expected a navigation property object with a string Id.",
        );
        return value.Id;
      };
    case "array": {
      const decodeElement = createPropertyValueDecoder(type.elementType);
      return (value) => {
        assert(Array.isArray(value), "Expected an array property value.");
        return value.map(decodeElement);
      };
    }
    case "struct": {
      const members = type.members.map((member) => ({
        name: member.name,
        decode: createPropertyValueDecoder(member.type),
      }));
      return (value) => {
        assert(isPropertyObject(value), "Expected a struct property object.");
        return Object.fromEntries(
          members
            .filter((member) => value[member.name] !== undefined)
            .map((member) => [member.name, member.decode(value[member.name])]),
        );
      };
    }
    case "primitive":
      if (type.type === "Point2d" || type.type === "Point3d") {
        return (value) => {
          assert(
            isPropertyObject(value) && typeof value.X === "number" && typeof value.Y === "number",
            "Expected a point property object with numeric X and Y coordinates.",
          );
          if (type.type === "Point3d") {
            assert(typeof value.Z === "number", "Expected a point property object with a numeric Z coordinate.");
            return { x: value.X, y: value.Y, z: value.Z };
          }
          return { x: value.X, y: value.Y };
        };
      }
      if (type.type === "DateTime") {
        return toDateValue;
      }
      return (value) => value;
  }
}

/**
 * Decodes one query group's rows into `instance key -> values` (keyed by {@link toInstanceKeyString}),
 * storing each selector's values in an instance-aligned array. A `"one"` group accepts at most one
 * row per primary; a `"many"` group appends one entry per row. A missing property contributes
 * `undefined`, while a missing related instance contributes no entry.
 */
export function decodeGroupRows(props: {
  rows: ECSqlQueryRow[];
  rowDecoder: RowDecoder;
  cardinality: CardinalityHint;
  columnNames: SelectProjection["columnNames"];
  /**
   * The complete set of primaries this group describes; rows for any other instance key are ignored.
   * An additional group's value query is restricted only by an `ECInstanceId` IN-list and its own
   * source's target — not by class, nor by the anchor's value filters — so it can return
   * rows for a primary belonging to another source (overlapping targets) or another plan entirely (two
   * classes sharing an `ECInstanceId`). Omit to accept every row.
   */
  keys?: readonly InstanceKey[];
}): Map<string, GroupValues> {
  const { rows, rowDecoder, cardinality, columnNames, keys } = props;
  const byKey = new Map<string, GroupValues>();
  const keyOf = (row: ECSqlQueryRow) => toInstanceKeyString(decodePrimaryKey({ row, columnNames }));
  const allowedKeys = keys && new Set(keys.map(toInstanceKeyString));
  const ownRows = allowedKeys ? rows.filter((row) => allowedKeys.has(keyOf(row))) : rows;

  const relatedPathKeys = [
    ...new Set([
      ...Object.values(columnNames.relatedBlobs).map((blob) => blob.pathKey),
      ...Object.values(columnNames.relatedKeys ?? {}).map((key) => key.pathKey),
    ]),
  ];

  if (cardinality === "one") {
    // One row per primary — a second row means a `"one"` cardinality hint was wrong for this path.
    // Keep `selectorValues` sparse: absent selectors read as `undefined` (or `[undefined]` when their
    // related path matched an instance), avoiding O(primaries * totalDescriptorFields) allocations.
    for (const row of ownRows) {
      const key = keyOf(row);
      if (byKey.has(key)) {
        throw new Error(
          `Instance "${key}" has more than one row in a "one"-cardinality group (path keys: ${relatedPathKeys.join(", ")}). ` +
            `A "one" cardinality hint was given for a path that reaches more than one instance.`,
        );
      }
      const { selectorValues, relatedInstances } = rowDecoder(row);
      const sparseValues = new Map<string, Value[]>();
      for (const [selectorId, value] of selectorValues) {
        const instanceLabel = columnNames.instanceLabels?.[selectorId];
        if (instanceLabel?.pathKey !== undefined && !relatedInstances.has(instanceLabel.pathKey)) {
          continue;
        }
        sparseValues.set(selectorId, [value]);
      }
      byKey.set(key, {
        selectorValues: sparseValues,
        relatedInstances: new Map(Array.from(relatedInstances, ([pathKey, entry]) => [pathKey, [entry]])),
      });
    }
    return byKey;
  }

  const pathKeys = relatedPathKeys;
  // Keep `"many"` groups sparse: primaries with zero matching rows are omitted instead of pre-seeding
  // empty `[]` maps for every selector and path, and selectors with no values across a primary's rows are
  // omitted too. Aligned length with `relatedInstances` is preserved for every selector that appears.
  const rowCounts = new Map<string, number>();
  for (const row of ownRows) {
    const key = keyOf(row);
    let target = byKey.get(key);
    if (!target) {
      target = { selectorValues: new Map(), relatedInstances: new Map(pathKeys.map((pathKey) => [pathKey, []])) };
      byKey.set(key, target);
    }
    const prevCount = rowCounts.get(key) ?? 0;
    const { selectorValues, relatedInstances } = rowDecoder(row);
    for (const [selectorId, existing] of target.selectorValues) {
      existing.push(selectorValues.get(selectorId));
    }
    for (const [selectorId, value] of selectorValues) {
      if (!target.selectorValues.has(selectorId)) {
        const arr: Value[] = Array.from({ length: prevCount }, () => undefined);
        arr.push(value);
        target.selectorValues.set(selectorId, arr);
      }
    }
    for (const pathKey of pathKeys) {
      const entry = relatedInstances.get(pathKey);
      // The group inner-joins its path, so the target identity is present on every row; a miss would
      // silently break the `values[i] <-> relatedInstances[i]` alignment.
      assert(entry !== undefined, `Row for related path "${pathKey}" is missing its target identity.`);
      target.relatedInstances.get(pathKey)!.push(entry);
    }
    rowCounts.set(key, prevCount + 1);
  }
  return byKey;
}

/**
 * Merges `source` into `target` in place. Every selector and every join-path key is owned by exactly one
 * query group, so one already present in `target` is a stitching-ownership bug and throws.
 */
export function mergeGroupValues(target: GroupValues, source: GroupValues): void {
  for (const [selectorId, value] of source.selectorValues) {
    if (target.selectorValues.has(selectorId)) {
      throw new Error(`Selector "${selectorId}" was populated by more than one query group.`);
    }
    target.selectorValues.set(selectorId, value);
  }
  for (const [pathKey, entries] of source.relatedInstances) {
    if (target.relatedInstances.has(pathKey)) {
      throw new Error(`Related instances for path "${pathKey}" were populated by more than one query group.`);
    }
    target.relatedInstances.set(pathKey, entries);
  }
}

/** Returns one value per related instance without flattening EC array properties or dropping missing values. */
export function getRelatedSelectorValues(props: { values: GroupValues; selectorId: string; pathKey: string }): Value[] {
  const { values, selectorId, pathKey } = props;
  const count = values.relatedInstances.get(pathKey)?.length ?? 0;
  const selectorValues = values.selectorValues.get(selectorId);
  if (!selectorValues) {
    return count > 0 ? Array.from({ length: count }, () => undefined) : [];
  }
  assert(selectorValues.length === count, `Expected aligned values for selector "${selectorId}".`);
  return selectorValues;
}

export type ContentValuesProjector = (props: { primaryKey: InstanceKey; values: GroupValues }) => ContentValues;

interface FieldProjector {
  fieldId: string;
  project: (props: { primaryKey: InstanceKey; values: GroupValues }) => Value;
}

/**
 * Creates a projector of decoded selector values onto descriptor fields through private field bindings,
 * producing the `ContentValues` for one instance. External fields have no binding and are left `undefined`.
 * Property fields apply their own cardinality and value-class scope without changing shared selector values.
 * Field bindings, serialized path keys, and per-primary-class field lists are prepared once and reused for
 * every projected instance.
 */
export function createContentValuesProjector(props: {
  descriptor: ContentDescriptor;
  fieldSelectorIds: Partial<Record<string, string>>;
}): ContentValuesProjector {
  const { descriptor, fieldSelectorIds } = props;
  const projectorsBySelectorId = new Map<string, FieldProjector[]>();
  const oneCardinalityFieldByPathKey = new Map<string, PropertyField>();

  for (const field of Object.values(descriptor.fields)) {
    const selectorId = fieldSelectorIds[field.id];
    if (selectorId === undefined) {
      continue;
    }
    let projector: FieldProjector;
    if (field.kind !== "property") {
      projector = {
        fieldId: field.id,
        project: ({ values }) => convertDateTimeValues(values.selectorValues.get(selectorId)?.[0], field.type),
      };
    } else {
      const valueClassNames = new Set(field.valueClassNames);
      const hasValueClass = (className: EC.FullClassNameDotNotation) => valueClassNames.has(className);
      const pathKey = field.related
        ? serializeRelationshipPath({ path: field.related.pathFromTarget, includeInstanceFilters: true })
        : undefined;
      if (
        field.related?.pathCardinality === "one" &&
        pathKey !== undefined &&
        !oneCardinalityFieldByPathKey.has(pathKey)
      ) {
        oneCardinalityFieldByPathKey.set(pathKey, field);
      }
      projector = {
        fieldId: field.id,
        project: ({ primaryKey, values }) =>
          projectPropertyFieldValue({ field, primaryKey, selectorId, pathKey, groupValues: values, hasValueClass }),
      };
    }
    let list = projectorsBySelectorId.get(selectorId);
    if (!list) {
      list = [];
      projectorsBySelectorId.set(selectorId, list);
    }
    list.push(projector);
  }

  return ({ primaryKey, values: groupValues }) => {
    for (const [pathKey, entries] of groupValues.relatedInstances) {
      if (entries.length > 1) {
        const oneField = oneCardinalityFieldByPathKey.get(pathKey);
        if (oneField) {
          throw new Error(
            `Field "${oneField.id}" has more than one related instance for primary "${toInstanceKeyString(primaryKey)}" despite "one" path cardinality.`,
          );
        }
      }
    }
    const values: Record<string, Value> = {};
    for (const selectorId of groupValues.selectorValues.keys()) {
      const projectors = projectorsBySelectorId.get(selectorId);
      if (!projectors) {
        continue;
      }
      for (const { fieldId, project } of projectors) {
        const value = project({ primaryKey, values: groupValues });
        if (value !== undefined) {
          values[fieldId] = value;
        }
      }
    }
    return { primaryKey, values, relatedInstances: Object.fromEntries(groupValues.relatedInstances) };
  };
}

function projectPropertyFieldValue(props: {
  field: PropertyField;
  primaryKey: InstanceKey;
  selectorId: string;
  pathKey: string | undefined;
  groupValues: GroupValues;
  hasValueClass: (className: EC.FullClassNameDotNotation) => boolean;
}): Value {
  const { field, primaryKey, selectorId, pathKey, groupValues, hasValueClass } = props;
  const { related } = field;
  if (!related || pathKey === undefined) {
    return hasValueClass(primaryKey.className) ? groupValues.selectorValues.get(selectorId)?.[0] : undefined;
  }

  const entries = groupValues.relatedInstances.get(pathKey);
  if (!entries || entries.length === 0) {
    return undefined;
  }
  if (related.pathCardinality === "one" && entries.length > 1) {
    throw new Error(
      `Field "${field.id}" has more than one related instance for primary "${toInstanceKeyString(primaryKey)}" despite "one" path cardinality.`,
    );
  }
  if (!groupValues.selectorValues.has(selectorId)) {
    return undefined;
  }
  const values = getRelatedSelectorValues({ values: groupValues, selectorId, pathKey });
  const appliesToEntry = (entry: RelatedInstanceEntry | undefined): boolean => {
    const key = related.propertyClassKind === "relationship" ? entry?.relationshipKey : entry?.key;
    return key !== undefined && hasValueClass(key.className);
  };
  if (related.pathCardinality === "many") {
    // Mask rather than filter so values stay aligned with the path's related-instance entries.
    let hasAnyValue = false;
    const masked: Value[] = [];
    for (let index = 0; index < values.length; index++) {
      const element = values[index];
      if (appliesToEntry(entries[index]) && element !== undefined) {
        hasAnyValue = true;
        masked.push(element);
      } else {
        masked.push(undefined);
      }
    }
    return hasAnyValue ? masked : undefined;
  }
  return appliesToEntry(entries[0]) ? values[0] : undefined;
}
