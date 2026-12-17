/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import deepEqual from "fast-deep-equal/es6/index.js";
import { InstanceKey } from "@itwin/presentation-shared";
import { getOrCreate } from "../InternalUtils.js";
import { serializeRelationshipPath } from "../model/Utils.js";

import type { DeepReadonly, Value } from "@itwin/presentation-shared";
import type { ReadonlyContentDescriptor } from "../model/ContentDescriptor.js";
import type { ContentItem } from "../model/ContentItem.js";
import type { ReadonlyField, ReadonlyRelatedPropertyField } from "../model/Field.js";

/**
 * Content shaped by `transformContent` for a property grid. Holds one entry per displayed field (or group of fields),
 * each carrying raw values of all transformed content items.
 *
 * @public
 */
export interface PropertyGridEntries {
  /** Entries in descriptor field order. */
  entries: PropertyGridEntry[];
}

/**
 * An entry of `PropertyGridEntries`.
 * @public
 */
export type PropertyGridEntry = PropertyGridFieldEntry | PropertyGridRelatedInstancesEntry;

/**
 * Attributes shared by all `PropertyGridEntry` kinds.
 * @public
 */
interface PropertyGridEntryBase {
  /**
   * Whether content items the entry applies to have different values for it. When `false`, all items the entry
   * applies to have the same value, and the rest have no values.
   */
  varies: boolean;
}

/**
 * An entry for a single field.
 * @public
 */
interface PropertyGridFieldEntry extends PropertyGridEntryBase {
  /** Discriminator of the entry kind. */
  kind: "field";
  /** The field this entry represents. */
  field: ReadonlyField;
  /**
   * Raw values of the field, one per transformed content item: `values[i]` belongs to `items[i]`. Items the field
   * doesn't apply to have `undefined` values.
   */
  values: Array<DeepReadonly<Value>>;
}

/**
 * An entry grouping fields of a many-cardinality relationship path by related instance.
 * @public
 */
interface PropertyGridRelatedInstancesEntry extends PropertyGridEntryBase {
  /** Discriminator of the entry kind. */
  kind: "related-instances";
  /**
   * Fields of the related instances, in display order. There's at least one field, and all fields share the same
   * `related.pathFromTarget` - the relationship path from content target to the related instances - and `category`.
   */
  fields: ReadonlyRelatedPropertyField[];
  /**
   * Related instances of each transformed content item, as returned by `ContentItem.getRelatedInstances`:
   * `values[i]` belongs to `items[i]`. Use `getValue` of a related instance to get its value of one of `fields`.
   */
  values: Array<ReturnType<ContentItem["getRelatedInstances"]>>;
}

/**
 * Transforms content for displaying it in a property grid - content of one or more instances is shown as a single
 * set of entries:
 *
 * - Fields marked as `hidden` are dropped.
 * - Only fields that apply to all items are kept, unless `fields` is `"all"`. A field applies to an item when the
 *   item's primary class is in the field's `primaryClassNames`; external fields apply to all items.
 * - Values of fields reached over many-cardinality relationship paths are reshaped. When every item reaches at most
 *   one related instance over the path, values are unwrapped from arrays. Otherwise, fields of the path within the
 *   same category are grouped into a single `related-instances` entry holding the related instances of every item.
 * - Each entry's `varies` tells whether its values differ between items it applies to. Values are compared deeply,
 *   and related instances are compared regardless of their order.
 *
 * @public
 */
export interface PropertyGridTransformConfig {
  /** Discriminator of the transformation type. */
  type: "propertyGrid";
  /**
   * Which fields to keep when content has items of different classes:
   * - `"common"` keeps only fields that apply to all items, i.e. the intersection of item fields.
   * - `"all"` keeps all fields, i.e. the union of item fields.
   *
   * @default "common"
   */
  fields?: "common" | "all";
}

/** Transforms content for a property grid. See `PropertyGridTransformConfig` for what's done. */
export function transformForPropertyGrid({
  descriptor,
  items,
  config,
}: {
  descriptor: ReadonlyContentDescriptor;
  items: ContentItem[];
  config: PropertyGridTransformConfig;
}): PropertyGridEntries {
  const visibleFields = removeHiddenFields(createFieldValues({ descriptor, items }));
  const keptFields = (config.fields ?? "common") === "common" ? keepCommonFields(visibleFields, items) : visibleFields;
  return { entries: identifyVaryingEntries(collapseRelatedInstances(keptFields, items), items) };
}

/** A field's values, before they are compared across items. */
type ResolvedFieldValues = Omit<PropertyGridFieldEntry, "varies">;

/** Related fields have no values until after filtering. */
type FieldValues = ResolvedFieldValues | { kind: "field"; field: ReadonlyRelatedPropertyField; values: undefined };

/** Related instances of every content item, before it's known whether they vary. */
type RelatedInstancesValues = Omit<PropertyGridRelatedInstancesEntry, "varies">;

/**
 * Checks whether the field applies to the item, based on whether the item's primary class is in the field's
 * `primaryClassNames`. External fields apply to all items.
 */
function isFieldApplicable(field: ReadonlyField, item: ContentItem): boolean {
  return field.kind === "external" || field.primaryClassNames.includes(item.primaryKey.className);
}

/**
 * Pairs fields with item values in descriptor order. Related fields start with undefined values so
 * `collapseRelatedInstances` only looks up instances for fields that survive filtering.
 */
function createFieldValues({
  descriptor,
  items,
}: {
  descriptor: ReadonlyContentDescriptor;
  items: ContentItem[];
}): FieldValues[] {
  return Object.values(descriptor.fields).map((field): FieldValues =>
    field.kind === "property" && field.related
      ? { kind: "field", field, values: undefined }
      : { kind: "field", field, values: items.map((item) => item.getValue(field)) },
  );
}

/** Drops fields marked as `hidden`. */
function removeHiddenFields(fields: FieldValues[]): FieldValues[] {
  return fields.filter(({ field }) => !field.hidden);
}

/** Keeps only fields applicable to every content item (see `isFieldApplicable`). */
function keepCommonFields(fields: FieldValues[], items: ContentItem[]): FieldValues[] {
  return fields.filter(({ field }) => items.every((item) => isFieldApplicable(field, item)));
}

type RelatedInstancesPerItem = RelatedInstancesValues["values"];

/**
 * Resolves related fields after filtering:
 *
 * - When every item reaches at most one related instance, the field gets that instance's value or `undefined`.
 * - Otherwise, fields of the path within the same category are grouped into a single `RelatedInstancesValues`,
 *   positioned where the first of them was, holding related instances of every item.
 *
 * Related instances of an item are looked up by the field's `related.pathFromTarget`.
 */
function collapseRelatedInstances(
  fields: FieldValues[],
  items: ContentItem[],
): Array<ResolvedFieldValues | RelatedInstancesValues> {
  const instancesByPath = new Map<string, RelatedInstancesPerItem>();
  const groups = new Map<string, RelatedInstancesValues>();
  const result: Array<ResolvedFieldValues | RelatedInstancesValues> = [];
  for (const fieldValues of fields) {
    if (fieldValues.values !== undefined) {
      result.push(fieldValues);
      continue;
    }
    const { field } = fieldValues;
    const { related, category } = field;
    const { pathFromTarget } = related;
    const pathKey = serializeRelationshipPath({ path: pathFromTarget });
    const instances = getOrCreate({
      map: instancesByPath,
      key: pathKey,
      createFunc: () => items.map((item) => item.getRelatedInstances({ pathFromTarget })),
    });
    if (related.pathCardinality === "one" || instances.every((itemInstances) => itemInstances.length <= 1)) {
      result.push({ ...fieldValues, values: instances.map((itemInstances) => itemInstances.at(0)?.getValue(field)) });
      continue;
    }
    const group = getOrCreate({
      map: groups,
      key: JSON.stringify([pathKey, category.type === "category" ? category.id : undefined]),
      createFunc: (): RelatedInstancesValues => {
        // The group takes the place of its first field; fields found later are added to it.
        const newGroup: RelatedInstancesValues = { kind: "related-instances", fields: [], values: instances };
        result.push(newGroup);
        return newGroup;
      },
    });
    group.fields.push(field);
  }
  return result;
}

/**
 * Turns field values and related instances into content entries, setting `varies` on whether their values differ
 * between content items the entry applies to (see `isFieldApplicable`). Items the entry doesn't apply to are ignored.
 *
 * Values are compared deeply. Related instances of every item are compared as a whole by their field values, ignoring
 * instance keys. As the order of related instances is unspecified, they're sorted by instance key before comparing,
 * so that the same related instances in different order don't vary.
 */
function identifyVaryingEntries(
  entries: Array<ResolvedFieldValues | RelatedInstancesValues>,
  items: ContentItem[],
): PropertyGridEntry[] {
  return entries.map((entry) => {
    const fields = entry.kind === "field" ? [entry.field] : entry.fields;
    const values: unknown[] = items.flatMap((item, index) => {
      if (!fields.some((field) => isFieldApplicable(field, item))) {
        return [];
      }
      return [
        entry.kind === "field" ? entry.values[index] : getSortedInstanceValues(entry.values[index], entry.fields),
      ];
    });
    return { ...entry, varies: values.some((value) => !deepEqual(value, values[0])) };
  });
}

function getSortedInstanceValues(
  instances: RelatedInstancesValues["values"][number],
  fields: ReadonlyRelatedPropertyField[],
) {
  return [...instances]
    .sort((lhs, rhs) => InstanceKey.compare(lhs.key, rhs.key))
    .map((instance) => fields.map((field) => instance.getValue(field)));
}
