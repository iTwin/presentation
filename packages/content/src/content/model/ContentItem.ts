/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { serializeRelationshipPath } from "./Utils.js";

import type { DeepReadonly, InstanceKey, Value } from "@itwin/presentation-shared";
import type { NonEmptyRelationshipPath } from "../ContentTarget.js";
import type { ContentDescriptor, ReadonlyContentDescriptor } from "./ContentDescriptor.js";
import type { Field, ReadonlyField, ReadonlyRelatedPropertyField } from "./Field.js";

/**
 * One related instance reached over a relationship path.
 */
export interface RelatedInstanceEntry {
  /** Key of the related (path target) instance. */
  key: InstanceKey;
  /** Key of the last step's relationship instance (when the path's fields include relationship-class properties). */
  relationshipKey?: InstanceKey;
}

/**
 * Raw data for one row of the content result.
 * A plain data bag — serializable, no behavior, no reference to the descriptor.
 *
 * All fields (property, SQL calculated, and external) are populated by the pipeline. `values` is sparse:
 * a field that doesn't apply to this instance's class or has no value gets no entry. That includes a
 * many-cardinality related field with no related instances or with no value on any of them.
 */
export interface ContentValues {
  /** The primary instance this row represents. */
  primaryKey: InstanceKey;
  /** Map of field ID → raw value. */
  values: Record<Field["id"], Value>;
  /**
   * Related instances reached by this item, keyed by the exact relationship path the values were
   * loaded over, including step instance filters and their binding values
   * ({@link serializeRelationshipPath} with `includeInstanceFilters: true`).
   *
   * Alignment contract: for a field whose `related.pathFromTarget` serializes to the same path key and whose
   * value is array-shaped due to path cardinality, `values[field.id]`, when present, has exactly as many
   * elements as that key's entry array here — element `i` comes from entry `i`, with `undefined` holes
   * where that instance has no value. For single-instance (`"one"`) paths the entry array has length 0 or
   * 1 and the field value is inlined.
   *
   * Order within an entry array is unspecified but consistent across this item's fields and
   * `relatedInstances` — index `i` always refers to the same related instance for every array-shaped
   * field on the same path and for the path's own entries.
   *
   * Entries exist for related paths that reached at least one instance, whether read by a field or
   * declared only as an external fields provider input, so a path key may be present with no field
   * aligned to it. A path that reached no instances may have no entry. Not exposed directly on the public `ContentItem` — see
   * {@link (ContentItem:interface).getRelatedInstances}, which reads this map scoped to one path.
   */
  relatedInstances: Record<string, RelatedInstanceEntry[]>;
}

/**
 * An accessor that pairs a descriptor with content values,
 * providing ergonomic typed access to field values.
 *
 * @public
 */
export interface ContentItem {
  /** The descriptor that defines the field schema for this item. */
  readonly descriptor: ReadonlyContentDescriptor;

  /** The primary instance this row represents. */
  readonly primaryKey: DeepReadonly<InstanceKey>;

  /** Sparse map of field ID → raw value. Fields without a value have no entry. */
  readonly values: DeepReadonly<Record<Field["id"], Value>>;

  /**
   * Retrieve a value of a field that isn't reached over a relationship path.
   * Returns `undefined` if the field doesn't apply to this item's class or has no value.
   *
   * Values of related property fields belong to related instances, so read them through
   * `getRelatedInstances` instead.
   */
  getValue(field: Exclude<ReadonlyField, ReadonlyRelatedPropertyField>): DeepReadonly<Value>;

  /**
   * Retrieve the related instances reached by a related property field or over an explicit relationship path, each paired with a
   * scoped `getValue` that reads that instance's value for a field on the same path.
   *
   * Returns an empty array when no related instance was reached over the path. Order within the
   * returned array is unspecified but consistent across this item's fields and across paths — index
   * `i` always refers to the same related instance for every array-shaped field on `path`.
   */
  getRelatedInstances(
    props: ReadonlyRelatedPropertyField | { pathFromTarget: DeepReadonly<NonEmptyRelationshipPath> },
  ): ReadonlyArray<{
    /** Key of the related instance. */
    key: DeepReadonly<InstanceKey>;
    /** Key of the last step's relationship instance, when present. */
    relationshipKey?: DeepReadonly<InstanceKey>;
    /**
     * Retrieve this related instance's value for the given field.
     * Returns `undefined` if the field isn't reached over this same path.
     */
    getValue(field: ReadonlyRelatedPropertyField): DeepReadonly<Value>;
  }>;
}

/**
 * Create a `ContentItem` accessor from a descriptor and raw content values.
 */
export function createContentItem({
  descriptor,
  contentValues,
}: {
  descriptor: ContentDescriptor;
  contentValues: ContentValues;
}): ContentItem {
  return {
    descriptor,
    primaryKey: contentValues.primaryKey,
    values: contentValues.values,
    getValue(field) {
      return contentValues.values[field.id];
    },
    getRelatedInstances(props) {
      const path = "kind" in props ? props.related.pathFromTarget : props.pathFromTarget;
      const pathKey = serializeRelationshipPath({ path, includeInstanceFilters: true });
      const entries = contentValues.relatedInstances[pathKey] ?? [];
      return entries.map((entry, index) => ({
        key: entry.key,
        relationshipKey: entry.relationshipKey,
        getValue(field) {
          if (
            serializeRelationshipPath({ path: field.related.pathFromTarget, includeInstanceFilters: true }) !== pathKey
          ) {
            return undefined;
          }
          const rawValue = contentValues.values[field.id];
          // `pathCardinality: "many"` is what distinguishes a path-induced array from a genuine EC array property.
          return field.related.pathCardinality === "many"
            ? Array.isArray(rawValue)
              ? rawValue[index]
              : undefined
            : rawValue;
        },
      }));
    },
  };
}
