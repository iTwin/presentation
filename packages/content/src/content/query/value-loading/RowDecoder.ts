/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { assert } from "@itwin/core-bentley";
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
 * One primary instance's stitched SQL-backed values. Values are sparse: a selector with no value on any
 * contributing instance has no map entry. Direct and calculated values are stored as a one-element
 * array. Related values are indexed like their path's related-instance entries, but may have holes and
 * end early where instances have no value; read them with {@link getRelatedSelectorValues} for an
 * aligned array. EC array properties remain nested values.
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

/** Property readers of one `$` blob column, keyed by the blob's property name. */
interface BlobReaders {
  column: string;
  classColumn: string;
  byPropertyName: Map<
    string,
    Array<{
      selectorId: string;
      read: PropertyValueDecoder;
      applicableClassNames: ReadonlySet<EC.FullClassNameDotNotation>;
    }>
  >;
  byClassName: Map<EC.FullClassNameDotNotation, Map<string, Array<{ selectorId: string; read: PropertyValueDecoder }>>>;
}

export function createRowDecoder(props: {
  columnNames: SelectProjection["columnNames"];
  selectors: ContentDefinition["selectors"];
}): RowDecoder {
  const { columnNames, selectors } = props;
  // Wide descriptors project thousands of selectors while a row's blobs hold only its own class's
  // properties, so index readers by blob key and let each row's blob drive decoding.
  const blobReaders = new Map<string, BlobReaders>();
  for (const [selectorId, column] of Object.entries(columnNames.propertyBlobs)) {
    assert(Object.hasOwn(selectors, selectorId), `Missing selector "${selectorId}".`);
    const selector = selectors[selectorId];
    assert(selector.kind === "property", `Selector "${selectorId}" is not a property selector.`);
    let readers = blobReaders.get(column);
    if (!readers) {
      const classColumn =
        column in columnNames.relatedBlobs
          ? columnNames.relatedBlobs[column].className
          : columnNames.primaryKey.className;
      readers = { column, classColumn, byPropertyName: new Map(), byClassName: new Map() };
      blobReaders.set(column, readers);
    }
    let propertyReaders = readers.byPropertyName.get(selector.propertyName);
    if (!propertyReaders) {
      propertyReaders = [];
      readers.byPropertyName.set(selector.propertyName, propertyReaders);
    }
    propertyReaders.push({ selectorId, read: selector.read, applicableClassNames: selector.applicableClassNames });
  }

  const readersList = [...blobReaders.values()];
  return (row) => decodeRow({ row, columnNames, blobReaders: readersList });
}

/**
 * Decodes one result row into its selector values and the related-instance identities carried by its
 * related `$` blobs.
 */
function decodeRow(props: {
  row: ECSqlQueryRow;
  columnNames: SelectProjection["columnNames"];
  blobReaders: BlobReaders[];
}): { selectorValues: Map<string, Value>; relatedInstances: Map<string, RelatedInstanceEntry> } {
  const { row, columnNames, blobReaders } = props;

  // Property selectors sharing a table alias read from the same `$` blob column, so each blob is parsed
  // once here and reused both for those selectors' values and for the related-instance identity below. A
  // `null` blob (outer-join miss, or a class/group that doesn't supply the value) leaves its selectors
  // out of the map and contributes no identity.
  const parsedBlobs = new Map<string, Record<string, Value> | undefined>();
  const parseBlob = (column: string): Record<string, Value> | undefined => {
    if (parsedBlobs.has(column)) {
      return parsedBlobs.get(column);
    }
    const raw: unknown = row[column];
    let parsed: Record<string, Value> | undefined;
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
  for (const { column, classColumn, byPropertyName, byClassName } of blobReaders) {
    const blob = parseBlob(column);
    if (!blob) {
      continue;
    }
    const className = readBlobClassName(row, classColumn);
    let classReaders = byClassName.get(className);
    if (!classReaders) {
      classReaders = new Map();
      for (const [propertyName, propertyReaders] of byPropertyName) {
        const applicableReaders = propertyReaders.filter((reader) => reader.applicableClassNames.has(className));
        if (applicableReaders.length > 0) {
          classReaders.set(propertyName, applicableReaders);
        }
      }
      byClassName.set(className, classReaders);
    }
    // A property absent from the blob decodes to `undefined`, so only the blob's own keys need reading.
    for (const propertyName in blob) {
      const readers = classReaders.get(propertyName);
      if (!readers) {
        continue;
      }
      for (const { selectorId, read } of readers) {
        const value = read(blob[propertyName]);
        if (value !== undefined) {
          selectorValues.set(selectorId, value);
        }
      }
    }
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
    const key: InstanceKey = { className: readBlobClassName(row, classNameColumn), id };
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

  return { selectorValues, relatedInstances };
}

function readBlobClassName(row: ECSqlQueryRow, column: string): EC.FullClassNameDotNotation {
  const className: unknown = row[column];
  assert(typeof className === "string", `Expected string class name in column "${column}".`);
  // The projection uses ec_classname(..., 's.c'), so names already match the schema's spelling.
  return className as EC.FullClassNameDotNotation;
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
 * Decodes one query group's rows into `instance key -> values` (keyed by {@link toInstanceKeyString}).
 * Only selectors with a value get an entry (see {@link GroupValues}). A `"one"` group accepts at most
 * one row per primary; a `"many"` group stores row `i`'s values at index `i`, matching its related-instance
 * entries. A primary without rows in a `"many"` group gets no entry at all.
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

  if (cardinality === "one") {
    // One row per primary — a second row means a `"one"` cardinality hint was wrong for this path.
    for (const row of ownRows) {
      const key = keyOf(row);
      if (byKey.has(key)) {
        const conflictingPathKeys = [...new Set(Object.values(columnNames.relatedBlobs).map((blob) => blob.pathKey))];
        throw new Error(
          `Instance "${key}" has more than one row in a "one"-cardinality group (path keys: ${conflictingPathKeys.join(", ")}). ` +
            `A "one" cardinality hint was given for a path that reaches more than one instance.`,
        );
      }
      const { selectorValues, relatedInstances } = rowDecoder(row);
      byKey.set(key, {
        selectorValues: new Map(Array.from(selectorValues, ([selectorId, value]) => [selectorId, [value]])),
        relatedInstances: new Map(Array.from(relatedInstances, ([pathKey, entry]) => [pathKey, [entry]])),
      });
    }
    return byKey;
  }

  const pathKeys = [...new Set(Object.values(columnNames.relatedBlobs).map((blob) => blob.pathKey))];
  const rowCounts = new Map<string, number>();
  for (const row of ownRows) {
    const key = keyOf(row);
    let target = byKey.get(key);
    if (!target) {
      target = { selectorValues: new Map(), relatedInstances: new Map(pathKeys.map((pathKey) => [pathKey, []])) };
      byKey.set(key, target);
    }
    const index = rowCounts.get(key) ?? 0;
    rowCounts.set(key, index + 1);
    const { selectorValues, relatedInstances } = rowDecoder(row);
    for (const [selectorId, value] of selectorValues) {
      let values = target.selectorValues.get(selectorId);
      if (!values) {
        values = [];
        target.selectorValues.set(selectorId, values);
      }
      values[index] = value;
    }
    for (const pathKey of pathKeys) {
      const entry = relatedInstances.get(pathKey);
      // The group inner-joins its path, so the target identity is present on every row; a miss would
      // silently break the `values[i] <-> relatedInstances[i]` alignment.
      assert(entry !== undefined, `Row for related path "${pathKey}" is missing its target identity.`);
      target.relatedInstances.get(pathKey)!.push(entry);
    }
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

/**
 * Returns one value per related instance reached over `pathKey`, with `undefined` where an instance has no
 * value, without flattening EC array properties.
 */
export function getRelatedSelectorValues(props: { values: GroupValues; selectorId: string; pathKey: string }): Value[] {
  const { values, selectorId, pathKey } = props;
  const count = values.relatedInstances.get(pathKey)?.length ?? 0;
  const selectorValues = values.selectorValues.get(selectorId);
  assert(
    (selectorValues?.length ?? 0) <= count,
    `Expected selector "${selectorId}" values to align with related instances of "${pathKey}".`,
  );
  return Array.from({ length: count }, (_, index) => selectorValues?.[index]);
}

export type ContentValuesProjector = (props: { primaryKey: InstanceKey; values: GroupValues }) => ContentValues;

type FieldProjector = (props: Parameters<ContentValuesProjector>[0]) => Value;

/**
 * Creates a projector of decoded selector values onto descriptor fields through private field bindings,
 * producing the `ContentValues` for one instance. External fields have no binding and are left `undefined`.
 * Property fields apply their own cardinality and value-class scope without changing shared selector values.
 * A field gets no `values` entry when it has no value, including a `"many"` field with no related instance
 * or no related instance value. Field bindings, path keys and value-class lookups are prepared once, and
 * each instance only visits the selectors it has values for.
 */
export function createContentValuesProjector(props: {
  descriptor: ContentDescriptor;
  fieldSelectorIds: Partial<Record<string, string>>;
}): ContentValuesProjector {
  const { descriptor, fieldSelectorIds } = props;
  const projectorsBySelector = new Map<string, Array<{ fieldId: string; project: FieldProjector }>>();
  // A `"one"` field must reject multiple related instances even when none of them has a value, so the check
  // runs over reached paths rather than over the instance's selector values.
  const oneFieldIdsByPath = new Map<string, string>();
  for (const field of Object.values(descriptor.fields)) {
    const selectorId = fieldSelectorIds[field.id];
    if (selectorId === undefined) {
      continue;
    }
    let project: FieldProjector;
    if (field.kind !== "property") {
      project = ({ values }) => convertDateTimeValues(values.selectorValues.get(selectorId)?.[0], field.type);
    } else {
      const valueClassNames = new Set(field.valueClassNames);
      const hasValueClass = (className: EC.FullClassNameDotNotation) => valueClassNames.has(className);
      let pathKey: string | undefined;
      if (field.related) {
        pathKey = serializeRelationshipPath({ path: field.related.pathFromTarget, includeInstanceFilters: true });
        if (field.related.pathCardinality === "one" && !oneFieldIdsByPath.has(pathKey)) {
          oneFieldIdsByPath.set(pathKey, field.id);
        }
      }
      project = ({ primaryKey, values }) =>
        projectPropertyFieldValue({ field, pathKey, primaryKey, selectorId, groupValues: values, hasValueClass });
    }
    let projectors = projectorsBySelector.get(selectorId);
    if (!projectors) {
      projectors = [];
      projectorsBySelector.set(selectorId, projectors);
    }
    projectors.push({ fieldId: field.id, project });
  }

  return ({ primaryKey, values: groupValues }) => {
    for (const [pathKey, entries] of groupValues.relatedInstances) {
      const oneFieldId = entries.length > 1 ? oneFieldIdsByPath.get(pathKey) : undefined;
      if (oneFieldId !== undefined) {
        throw new Error(
          `Field "${oneFieldId}" has more than one related instance for primary "${toInstanceKeyString(primaryKey)}" despite "one" path cardinality.`,
        );
      }
    }
    const values: Record<string, Value> = {};
    for (const selectorId of groupValues.selectorValues.keys()) {
      for (const { fieldId, project } of projectorsBySelector.get(selectorId) ?? []) {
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
  /** Filter-aware key of the field's related path; `undefined` for a direct field. */
  pathKey: string | undefined;
  primaryKey: InstanceKey;
  selectorId: string;
  groupValues: GroupValues;
  hasValueClass: (className: EC.FullClassNameDotNotation) => boolean;
}): Value {
  const { field, pathKey, primaryKey, selectorId, groupValues, hasValueClass } = props;
  const { related } = field;
  if (!related) {
    return hasValueClass(primaryKey.className) ? groupValues.selectorValues.get(selectorId)?.[0] : undefined;
  }
  assert(pathKey !== undefined, `Missing related path key for field "${field.id}".`);

  const entries = groupValues.relatedInstances.get(pathKey) ?? [];
  const values = getRelatedSelectorValues({ values: groupValues, selectorId, pathKey });
  const appliesToEntry = (entry: RelatedInstanceEntry | undefined): boolean => {
    const key = related.propertyClassKind === "relationship" ? entry?.relationshipKey : entry?.key;
    return key !== undefined && hasValueClass(key.className);
  };
  if (related.pathCardinality === "many") {
    // Mask rather than filter so values stay aligned with the path's related-instance entries.
    const masked = values.map((element, index) => (appliesToEntry(entries[index]) ? element : undefined));
    return masked.some((element) => element !== undefined) ? masked : undefined;
  }
  return appliesToEntry(entries[0]) ? values[0] : undefined;
}
