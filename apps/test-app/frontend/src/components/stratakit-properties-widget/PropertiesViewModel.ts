/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { transformContent } from "@itwin/presentation-content";
import { formatConcatenatedValue, InstanceKey, TypedPrimitiveValue } from "@itwin/presentation-shared";
import { joinLabels } from "./CompactGroups";
import { getInstanceKeyString } from "./InstanceLabels";
import { INTEGER_LIMITS, LONG_LIMITS, splitQuantity, toEditedNumber } from "./Numbers";

import type {
  ContentItem,
  DirectNavigationLink,
  Field,
  PropertyGridEntry,
  ReadonlyContentDescriptor,
  ReadonlyPropertyField,
} from "@itwin/presentation-content";
import type {
  DeepReadonly,
  EC,
  ECSchemaProvider,
  IPrimitiveValueFormatter,
  NavigationValue,
  PrimitiveValue,
  PrimitiveValueDescriptor,
  Value,
  ValueDescriptor,
} from "@itwin/presentation-shared";
import type { NumberFormat } from "./Numbers";

/** Value of a single property row, ready to be rendered. */
export type PropertyValueModel =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  /** A reference to another instance, e.g. a navigation property value. */
  | { kind: "link"; text: string; key: DeepReadonly<InstanceKey> }
  /** Values of the selected instances differ. Holds distinct display values. */
  | { kind: "varies"; values: string[] }
  /**
   * A struct or array value, whose members or items are child rows. `count` is the number of array items, and
   * `preview` is a short text made of the first members or items, so the value can be read without expanding it.
   * `varyingMembers` lists members of a struct whose values differ between the instances, as paths of member labels,
   * e.g. "Insulation › Thickness", so it's clear what differs without expanding the struct.
   */
  | { kind: "nested"; count?: number; preview: string; varyingMembers?: string[] }
  /** References to related instances, whose labels are loaded when rendering. */
  | { kind: "instances"; keys: Array<DeepReadonly<InstanceKey>> };

/**
 * How a value can be edited, with the value in a form suitable for an input control. Numbers with kinds of quantities
 * are edited as formatted, in display units.
 */
export type PropertyEditorModel =
  | { kind: "text"; value: string; isUri?: boolean }
  /** A number, as typed in its field (see `Numbers.ts`). */
  | { kind: "number"; value: string; format: NumberFormat }
  | { kind: "boolean"; value: boolean | undefined }
  | { kind: "enum"; value: string | number | undefined; options: Array<{ value: string | number; label: string }> }
  /**
   * A date in `YYYY-MM-DD` format, as used by date inputs, or a date and time in `YYYY-MM-DDTHH:mm` format, as used by
   * date and time inputs, in local time.
   */
  | { kind: "date"; value: string; withTime: boolean }
  | { kind: "point"; value: { x: number; y: number; z?: number } | undefined; is3d: boolean }
  /** A reference to another instance, e.g. the category of an element, picked from instances of the target class. */
  | {
      kind: "instance";
      value: { key: DeepReadonly<InstanceKey>; label: string } | undefined;
      targetClassName: string;
      required?: boolean;
      readOnly?: boolean;
    };

export interface PropertyRowModel {
  id: string;
  label: string;
  value: PropertyValueModel;
  /** Struct members, array items, or properties of a related instance. */
  children?: PropertyRowModel[];
  /** When set, the row represents a related instance, and its label is replaced with the instance's label. */
  instanceKey?: DeepReadonly<InstanceKey>;
  /** ID used for pinning the property, when it differs from `id` (e.g. for copies of rows). */
  pinId?: string;
  /**
   * When set, the row is one of distinct values of a property, whose values differ between the instances, and holds
   * keys of the instances having the value. Such rows are children of rows with a `"varies"` value.
   */
  instancesWithValue?: Array<DeepReadonly<InstanceKey>>;
  /**
   * For arrays: an item without a value, which new items are created from while editing. Its ID is the array's ID with
   * `ITEM_TEMPLATE_ID` appended.
   */
  itemTemplate?: PropertyRowModel;
  /** For structs without a value: their members, without values, which are filled in while editing. */
  emptyMembers?: PropertyRowModel[];
  /** Set while editing for an item of an array, which can be removed from the array. */
  arrayItem?: { array: PropertyRowModel; itemId: string };
  /** Set while editing for the row after the items of an array, which adds an item to the array. */
  addsItemTo?: PropertyRowModel;
  /**
   * Set for primitive values and references to other instances, which are edited with an input control (see
   * `isEditableField`). When values differ between the instances, the editor has no value. Rows of differing values
   * have editors with their value, as it's in the iModel. Structs and arrays are edited through their members and items.
   */
  editor?: PropertyEditorModel;
  /**
   * Set when the value belongs to one of multiple shown instances, e.g. when they're shown separately, so editing it
   * changes that instance only.
   */
  elementKey?: DeepReadonly<InstanceKey>;
  /**
   * Set when the value belongs to some of the shown instances, e.g. to the instances of a class, when they're shown by
   * class, so editing it changes these instances only.
   */
  elementKeys?: Array<DeepReadonly<InstanceKey>>;
}

export interface PropertyCategoryModel {
  id: string;
  label: string;
  description?: string;
  rows: PropertyRowModel[];
  childCategories: PropertyCategoryModel[];
  /** Categories with own properties of the selected instances are expanded by default, others are collapsed. */
  defaultExpanded: boolean;
  /** The element whose properties the category has, when elements are shown separately (see `createElementTrees`). */
  elementKey?: DeepReadonly<InstanceKey>;
  /**
   * The element's iModel, or iModels of the class's elements, when elements of different iModels are shown separately,
   * or by class: a name, or e.g. "2 iModels", with a tooltip.
   */
  imodel?: { text: string; title: string };
  /** The class whose elements' properties the category has, when elements are shown by class (see `createClassTrees`). */
  classGroup?: { className: string; instanceKeys: Array<DeepReadonly<InstanceKey>> };
  /** The iModel whose elements' properties the category has, when elements are shown by iModel (see `createIModelTrees`). */
  imodelGroup?: { name: string; instanceKeys: Array<DeepReadonly<InstanceKey>> };
  /** Shown after the label of a class or an iModel, rather than the number of properties, e.g. "2 elements". */
  summary?: string;
}

export interface PropertiesViewModel {
  /** Keys of the instances, whose properties are shown. */
  instanceKeys: Array<DeepReadonly<InstanceKey>>;
  categories: PropertyCategoryModel[];
  /** Related elements, shown as links instead of their properties. */
  relatedElements: PropertyRowModel[];
}

export interface PropertiesViewModelOptions {
  /** Whether to show only properties that apply to every selected instance, or all of them. */
  fields: "common" | "all";
  /** Label of the category with own properties of the selected instances. */
  targetCategoryLabel: string;
  /** Label of the category that groups categories of owned aspects, when they're shown separately. */
  aspectsCategoryLabel: string;
  /** Text shown in previews of struct values for members, whose values differ between the instances. */
  formatVaries: (valuesCount: number) => string;
}

export const TARGET_CATEGORY_ID = "/target/";
export const ASPECTS_CATEGORY_ID = "/aspects/";
export const RELATED_ELEMENTS_CATEGORY_ID = "/related-elements/";
const labelCollator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Creates a UI-independent model of properties of the given content items. */
export async function createPropertiesViewModel(props: {
  descriptor: ReadonlyContentDescriptor;
  items: ContentItem[];
  formatter: IPrimitiveValueFormatter;
  schemaProvider: Pick<ECSchemaProvider, "classDerivesFrom">;
  options: PropertiesViewModelOptions;
}): Promise<PropertiesViewModel> {
  const { descriptor, items, formatter, schemaProvider, options } = props;
  const { entries } = transformContent({ descriptor, items, config: { type: "propertyGrid", fields: options.fields } });
  const isAspectField = await createAspectFieldPredicate({ descriptor, schemaProvider });
  const tree = createCategoryTree({
    descriptor,
    targetCategoryLabel: options.targetCategoryLabel,
    aspectsCategoryLabel: options.aspectsCategoryLabel,
    aspectCategoryIds: findAspectCategoryIds(descriptor, isAspectField),
  });

  const relatedCategoryIds = new Set<string>();
  const relatedElements: PropertyRowModel[] = [];
  for (const { categoryId, label, anchorField } of findRelatedElementCategories(descriptor, isAspectField)) {
    relatedCategoryIds.add(categoryId);
    relatedElements.push({
      id: `related/${categoryId}`,
      label,
      value: { kind: "instances", keys: getUniqueRelatedInstanceKeys(items, anchorField) },
    });
  }

  for (const entry of entries) {
    const fieldCategory = getEntryCategory(entry);
    const rootCategoryId = getRootCategoryId(descriptor, fieldCategory);
    if (rootCategoryId !== undefined && relatedCategoryIds.has(rootCategoryId)) {
      continue;
    }
    const category = tree.get(fieldCategory);
    category.rows.push(...(await createEntryRows({ entry, items, formatter, formatVaries: options.formatVaries })));
    category.hasOwnFields ||= isOwnEntry(entry);
  }

  return {
    instanceKeys: items.map((item) => item.primaryKey),
    categories: tree.finalize(),
    relatedElements: relatedElements
      .filter((row) => row.value.kind === "instances" && row.value.keys.length > 0)
      .sort((lhs, rhs) => labelCollator.compare(lhs.label, rhs.label)),
  };
}

/** Entries take their category from their field. All fields of a related instances entry share the same category. */
function getEntryCategory(entry: PropertyGridEntry): DeepReadonly<Field["category"]> {
  return entry.kind === "field" ? entry.field.category : entry.fields[0].category;
}

function isOwnEntry(entry: PropertyGridEntry) {
  return entry.kind === "field" && !(entry.field.kind === "property" && entry.field.related);
}

/** Returns ID of the top-level category containing the given category, or `undefined` for the target's category. */
function getRootCategoryId(
  descriptor: ReadonlyContentDescriptor,
  reference: DeepReadonly<Field["category"]>,
): string | undefined {
  let current = reference;
  while (current.type === "category") {
    const definition = descriptor.categories[current.id] as ReadonlyContentDescriptor["categories"][string] | undefined;
    if (!definition) {
      return undefined;
    }
    if (!definition.parent) {
      return definition.id;
    }
    current = definition.parent;
  }
  return undefined;
}

/**
 * Finds top-level categories holding properties of related elements. Content places properties of related instances
 * into top-level categories, while properties shown as belonging to the target instance go into its category. Owned
 * aspects aren't elements, so their categories are left as they are.
 */
function findRelatedElementCategories(descriptor: ReadonlyContentDescriptor, isAspectField: AspectFieldPredicate) {
  const result = new Map<string, { categoryId: string; label: string; anchorField: ReadonlyPropertyField }>();
  for (const field of Object.values(descriptor.fields)) {
    if (field.kind !== "property" || !field.related || field.related.deferred || field.hidden || isAspectField(field)) {
      continue;
    }
    const categoryId = getRootCategoryId(descriptor, field.category);
    if (categoryId === undefined) {
      continue;
    }
    const existing = result.get(categoryId);
    // The field closest to the target belongs to the related instance the category represents.
    if (!existing || field.related.pathFromTarget.length < existing.anchorField.related!.pathFromTarget.length) {
      result.set(categoryId, { categoryId, label: descriptor.categories[categoryId].label, anchorField: field });
    }
  }
  return [...result.values()];
}

type AspectFieldPredicate = (field: ReadonlyPropertyField) => boolean;

/**
 * Creates a predicate telling whether a field holds a property of an owned aspect. Paths of fields hold the actual
 * relationship and target classes, which may be subclasses of the declared ones, so aspects are detected by the class
 * of the first related instance.
 */
async function createAspectFieldPredicate(props: {
  descriptor: ReadonlyContentDescriptor;
  schemaProvider: Pick<ECSchemaProvider, "classDerivesFrom">;
}): Promise<AspectFieldPredicate> {
  const { descriptor, schemaProvider } = props;
  const candidates = new Set<EC.FullClassNameDotNotation>();
  for (const field of Object.values(descriptor.fields)) {
    if (field.kind === "property" && field.related) {
      candidates.add(field.related.pathFromTarget[0].targetClassName);
    }
  }
  const aspectClassNames = new Set<string>();
  await Promise.all(
    [...candidates].map(async (className) => {
      if (await schemaProvider.classDerivesFrom(className, "BisCore.ElementAspect")) {
        aspectClassNames.add(className);
      }
    }),
  );
  return (field) => !!field.related && aspectClassNames.has(field.related.pathFromTarget[0].targetClassName);
}

/** Finds top-level categories of owned aspect properties. Only aspects shown separately from the element have them. */
function findAspectCategoryIds(
  descriptor: ReadonlyContentDescriptor,
  isAspectField: AspectFieldPredicate,
): Set<string> {
  const result = new Set<string>();
  for (const field of Object.values(descriptor.fields)) {
    if (field.kind === "property" && isAspectField(field)) {
      const categoryId = getRootCategoryId(descriptor, field.category);
      if (categoryId !== undefined) {
        result.add(categoryId);
      }
    }
  }
  return result;
}

function getUniqueRelatedInstanceKeys(items: ContentItem[], field: ReadonlyPropertyField) {
  const keys = new Map<string, DeepReadonly<InstanceKey>>();
  for (const item of items) {
    for (const { key } of item.getRelatedInstances(field)) {
      keys.set(getInstanceKeyString(key), key);
    }
  }
  return [...keys.values()].sort((lhs, rhs) => InstanceKey.compare(lhs, rhs));
}

/**
 * Creates rows of a property grid entry. All properties can be edited, for the sake of the experiment: own properties
 * of the instances, properties of related instances and aspects (which changes the related instance), references to
 * other instances, and external fields (e.g. the sample nested values). A real widget would lock properties that the
 * schema makes read-only, and calculated values, and ask the app which related instances can be changed.
 */
async function createEntryRows(props: {
  entry: PropertyGridEntry;
  items: ContentItem[];
  formatter: IPrimitiveValueFormatter;
  formatVaries: (valuesCount: number) => string;
}): Promise<PropertyRowModel[]> {
  const { entry, items, formatter, formatVaries } = props;
  if (entry.kind === "field") {
    const { field } = entry;
    const editable = !field.readOnly;
    if (entry.varies) {
      const values = entry.values.flatMap((itemValue, index) =>
        field.kind === "external" || field.primaryClassNames.includes(items[index].primaryKey.className)
          ? [{ value: itemValue, key: items[index].primaryKey }]
          : [],
      );
      return [
        await createVaryingRow({
          id: field.id,
          label: field.label,
          type: field.type,
          values,
          formatter,
          formatVaries,
          editable,
        }),
      ];
    }
    // Unless the entry varies, all items it applies to have equal values, and the rest have no values.
    const value = entry.values.find((itemValue) => itemValue !== undefined);
    return [await createRow({ id: field.id, label: field.label, type: field.type, value, formatter, editable })];
  }
  if (entry.kind === "deferred-related-instances") {
    return [];
  }

  // Properties of many related instances: a row for each related instance, with its properties as child rows.
  const instances = new Map<string, ReturnType<ContentItem["getRelatedInstances"]>[number]>();
  for (const itemInstances of entry.values) {
    for (const instance of itemInstances) {
      instances.set(getInstanceKeyString(instance.key), instance);
    }
  }
  return Promise.all(
    [...instances.values()].map(async (instance, index) => {
      const id = `${entry.fields[0].id}/${getInstanceKeyString(instance.key)}`;
      return {
        id,
        label: `[${index + 1}]`,
        instanceKey: instance.key,
        value: { kind: "nested", preview: "" },
        children: sortRows(
          await Promise.all(
            entry.fields.map(async (field) =>
              createRow({
                id: `${id}/${field.id}`,
                label: field.label,
                type: field.type,
                value: instance.getValue(field),
                formatter,
                editable: !field.readOnly,
              }),
            ),
          ),
        ),
      } satisfies PropertyRowModel;
    }),
  );
}

/**
 * Creates a row for values that differ between the items a field applies to. Struct values are compared member by
 * member, so that members with equal values show the value, and only members whose values differ show they vary.
 *
 * A row of differing values has a child row for each distinct value, telling which items have it. Values shared by
 * more items go first, so that outliers are easy to spot.
 */
async function createVaryingRow(props: {
  id: string;
  label: string;
  type: DeepReadonly<ValueDescriptor>;
  /** Values of the items the field applies to, along with keys of the items. */
  values: Array<{ value: DeepReadonly<Value>; key: DeepReadonly<InstanceKey> }>;
  formatter: IPrimitiveValueFormatter;
  formatVaries: (valuesCount: number) => string;
  editable?: boolean;
}): Promise<PropertyRowModel> {
  const { id, label, type, values, formatter, formatVaries, editable } = props;
  if (type.kind === "struct" && values.every(({ value }) => value !== undefined)) {
    const children = await Promise.all(
      type.members.map(async (member) =>
        createVaryingRow({
          id: `${id}/${member.name}`,
          label: member.label,
          type: member.type,
          values: values.map(({ value, key }) => ({
            value: (value as DeepReadonly<Record<string, Value>>)[member.name],
            key,
          })),
          formatter,
          formatVaries,
          editable,
        }),
      ),
    );
    return createStructRow({ id, label, children, formatVaries });
  }

  const getRawKey = (value: DeepReadonly<Value>) => (value === undefined ? "" : JSON.stringify(value));
  const distinctValues = new Map(values.map(({ value }) => [getRawKey(value), value]));
  const rows = new Map(
    await Promise.all(
      [...distinctValues].map(
        async ([rawKey, value]) => [rawKey, await createRow({ id, label, type, value, formatter, editable })] as const,
      ),
    ),
  );
  // Items are grouped by display values, because raw values may differ while display values don't, e.g. numbers
  // differing beyond the shown precision.
  const groups = new Map<string, { row: PropertyRowModel; keys: Array<DeepReadonly<InstanceKey>> }>();
  for (const { value, key } of values) {
    const row = rows.get(getRawKey(value))!;
    const text = getValueText(row.value);
    const group = groups.get(text);
    if (group) {
      group.keys.push(key);
    } else {
      groups.set(text, { row, keys: [key] });
    }
  }
  const sortedGroups = [...groups].sort(
    ([lhsText, lhs], [rhsText, rhs]) => rhs.keys.length - lhs.keys.length || labelCollator.compare(lhsText, rhsText),
  );
  if (sortedGroups.length <= 1) {
    return sortedGroups.length === 1 ? sortedGroups[0][1].row : { id, label, value: { kind: "empty" } };
  }
  // Editing a value that differs between instances sets the same value to all of them.
  const editor =
    editable || type.kind === "navigation" ? createEditor({ type, value: undefined, text: "", editable }) : undefined;
  return {
    id,
    label,
    value: { kind: "varies", values: sortedGroups.map(([text]) => text) },
    ...(editor ? { editor } : undefined),
    // Structs and arrays keep their members and items, so that each of the values can be expanded, and edited.
    children: sortedGroups.map(([, { row, keys }], index) => ({
      ...moveRow(row, { fromId: id, toId: `${id}/values/${index}` }),
      label: "",
      instancesWithValue: keys,
    })),
  };
}

/** Returns a plain text representation of a value, e.g. for copying it. */
export function getValueText(value: PropertyValueModel): string {
  switch (value.kind) {
    case "empty":
      return "";
    case "text":
    case "link":
      return value.text;
    case "varies":
      return value.values.join(", ");
    case "nested":
      return value.preview;
    case "instances":
      return "";
  }
}

async function createRow(props: {
  id: string;
  label: string;
  type: DeepReadonly<ValueDescriptor>;
  value: DeepReadonly<Value>;
  formatter: IPrimitiveValueFormatter;
  /** Set to describe how primitive values can be edited (see `PropertyRowModel.editor`). */
  editable?: boolean;
}): Promise<PropertyRowModel> {
  const { id, label, type, value, formatter, editable } = props;
  if (value === undefined || (type.kind === "array" && (value as ReadonlyArray<unknown>).length === 0)) {
    return createEmptyRow({ id, label, type, editable });
  }
  switch (type.kind) {
    case "primitive": {
      const primitiveValue = await createPrimitiveValue({ type, value: value as PrimitiveValue, formatter });
      const editor = editable ? createEditor({ type, value, text: getValueText(primitiveValue), editable }) : undefined;
      return { id, label, value: primitiveValue, ...(editor ? { editor } : undefined) };
    }
    case "navigation": {
      const navigation = value as DeepReadonly<NavigationValue>;
      const text = await formatConcatenatedValue({
        value: navigation.label as NavigationValue["label"],
        valueFormatter: formatter,
      });
      const editor = createEditor({ type, value, text, editable });
      return { id, label, value: { kind: "link", text, key: navigation.key }, ...(editor ? { editor } : undefined) };
    }
    case "struct": {
      const struct = value as DeepReadonly<Record<string, Value>>;
      const children = await Promise.all(
        type.members.map(async (member) =>
          createRow({
            id: `${id}/${member.name}`,
            label: member.label,
            type: member.type,
            value: struct[member.name],
            formatter,
            editable,
          }),
        ),
      );
      return createStructRow({ id, label, children });
    }
    case "array": {
      const elements = value as ReadonlyArray<DeepReadonly<Value>>;
      const children = await Promise.all(
        elements.map(async (element, index) =>
          createRow({
            id: `${id}/${index}`,
            label: `[${index + 1}]`,
            type: type.elementType,
            value: element,
            formatter,
            editable,
          }),
        ),
      );
      return {
        id,
        label,
        value: createArrayValue(children),
        children,
        ...(editable
          ? {
              itemTemplate: createEmptyRow({
                id: `${id}/${ITEM_TEMPLATE_ID}`,
                label: "",
                type: type.elementType,
                editable,
              }),
            }
          : undefined),
      };
    }
  }
}

/** Appended to the ID of an array, it's the ID of the array's item template (see `PropertyRowModel.itemTemplate`). */
export const ITEM_TEMPLATE_ID = "*";

/**
 * A row without a value. When it can be edited, it describes how a value is filled in: primitive values and references
 * have editors, structs have their members without values, and arrays have a template for new items.
 */
function createEmptyRow(props: {
  id: string;
  label: string;
  type: DeepReadonly<ValueDescriptor>;
  editable?: boolean;
}): PropertyRowModel {
  const { id, label, type, editable } = props;
  const row: PropertyRowModel = { id, label, value: { kind: "empty" } };
  if (!editable) {
    if (type.kind === "navigation") {
      const editor = createEditor({ type, value: undefined, text: "", editable });
      return editor ? { ...row, editor } : row;
    }
    return row;
  }
  switch (type.kind) {
    case "struct": {
      const members = type.members.map((member) =>
        createEmptyRow({ id: `${id}/${member.name}`, label: member.label, type: member.type, editable }),
      );
      // Like structs with values, a struct with a single member is the member (see `createStructRow`).
      return members.length === 1
        ? { ...members[0], id, label: joinLabels(label, members[0].label) }
        : { ...row, emptyMembers: members };
    }
    case "array":
      return {
        ...row,
        itemTemplate: createEmptyRow({ id: `${id}/${ITEM_TEMPLATE_ID}`, label: "", type: type.elementType, editable }),
      };
    default: {
      const editor = createEditor({ type, value: undefined, text: "", editable });
      return editor ? { ...row, editor } : row;
    }
  }
}

/**
 * Moves a row and the rows nested in it to another ID: IDs starting with `fromId` start with `toId` instead. Pin IDs
 * stay as they are, unless `fromPinId` and `toPinId` are given, in which case they're moved the same way. When an
 * element is given, the rows are of that element (see `PropertyRowModel.elementKey`).
 */
export function moveRow(
  row: PropertyRowModel,
  props: {
    fromId: string;
    toId: string;
    fromPinId?: string;
    toPinId?: string;
    elementKey?: DeepReadonly<InstanceKey>;
    /** When given, the rows are of these elements (see `PropertyRowModel.elementKeys`). */
    elementKeys?: Array<DeepReadonly<InstanceKey>>;
  },
): PropertyRowModel {
  const { fromId, toId, fromPinId, toPinId, elementKey, elementKeys } = props;
  const move = (current: PropertyRowModel): PropertyRowModel => {
    const pinId = current.pinId ?? current.id;
    return {
      ...current,
      id: current.id.startsWith(fromId) ? `${toId}${current.id.slice(fromId.length)}` : current.id,
      pinId:
        fromPinId !== undefined && toPinId !== undefined && pinId.startsWith(fromPinId)
          ? `${toPinId}${pinId.slice(fromPinId.length)}`
          : pinId,
      ...(elementKey ? { elementKey } : undefined),
      ...(elementKeys ? { elementKeys } : undefined),
      ...(current.children ? { children: current.children.map(move) } : undefined),
      ...(current.itemTemplate ? { itemTemplate: move(current.itemTemplate) } : undefined),
      ...(current.emptyMembers ? { emptyMembers: current.emptyMembers.map(move) } : undefined),
    };
  };
  return move(row);
}

/** The value of an array with the given items: their number, and a preview of them. */
export function createArrayValue(items: PropertyRowModel[]): PropertyValueModel {
  return items.length === 0
    ? { kind: "empty" }
    : { kind: "nested", count: items.length, preview: getArrayPreview(items) };
}

function createEditor(props: {
  type: DeepReadonly<ValueDescriptor>;
  value: DeepReadonly<Value>;
  /** Formatted value. */
  text: string;
  editable?: boolean;
}): PropertyEditorModel | undefined {
  const { type, value, text, editable } = props;
  if (type.kind === "navigation") {
    const navigation = value as DeepReadonly<NavigationValue> | undefined;
    return {
      kind: "instance",
      value: navigation ? { key: navigation.key, label: text } : undefined,
      targetClassName: type.targetClassName,
      ...(type.required ? { required: true } : undefined),
      ...(!editable ? { readOnly: true } : undefined),
    };
  }
  if (type.kind !== "primitive") {
    return undefined;
  }
  if (type.enumeration) {
    return {
      kind: "enum",
      value: typeof value === "string" || typeof value === "number" ? value : undefined,
      options: type.enumeration.enumerators.map((enumerator) => ({ value: enumerator.value, label: enumerator.label })),
    };
  }
  switch (type.type) {
    case "String": {
      const extendedType = type.extendedType?.toUpperCase();
      const isUri = extendedType === "URI" || extendedType === "URL";
      return { kind: "text", value: typeof value === "string" ? value : "", ...(isUri ? { isUri: true } : undefined) };
    }
    case "Integer":
    case "Long":
    case "Double": {
      const integer = type.type === "Integer" ? INTEGER_LIMITS : type.type === "Long" ? LONG_LIMITS : undefined;
      // Quantities are edited in the units they're shown in, e.g. "12.50" with "m" after the field for "12.50 m".
      // Quantities that aren't a number and a unit, e.g. feet and inches, are edited as text.
      if (type.kindOfQuantity && text) {
        const quantity = splitQuantity(text);
        return quantity
          ? { kind: "number", value: toEditedNumber(quantity.value), format: { integer, quantity: quantity.quantity } }
          : { kind: "text", value: text };
      }
      return { kind: "number", value: typeof value === "number" ? toEditedNumber(value) : "", format: { integer } };
    }
    case "Boolean":
      return { kind: "boolean", value: typeof value === "boolean" ? value : undefined };
    case "DateTime": {
      // Dates without time, e.g. inspection dates, are "ShortDate"; other dates keep their time.
      const withTime = type.extendedType !== "ShortDate";
      return { kind: "date", value: toDateInputValue(value, withTime), withTime };
    }
    case "Point2d":
    case "Point3d": {
      const point = value as { x: number; y: number; z?: number } | undefined;
      return {
        kind: "point",
        value:
          point && typeof point === "object"
            ? {
                x: Number(formatEditedNumber(point.x)),
                y: Number(formatEditedNumber(point.y)),
                ...(point.z === undefined ? {} : { z: Number(formatEditedNumber(point.z)) }),
              }
            : undefined,
        is3d: type.type === "Point3d",
      };
    }
    default:
      // IDs aren't edited by users.
      return undefined;
  }
}

/** Raw numbers, without floating point noise like `5.907999999999999`. */
function formatEditedNumber(value: number) {
  return `${Number(value.toPrecision(12))}`;
}

/** The value of a date input, in local time, like dates are shown. */
function toDateInputValue(value: DeepReadonly<Value>, withTime: boolean): string {
  const raw = value as unknown;
  const date = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : undefined;
  if (!date || isNaN(date.getTime())) {
    return "";
  }
  const pad = (part: number) => `${part}`.padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

const PREVIEW_STRUCT_MEMBERS_COUNT = 3;
const PREVIEW_ARRAY_ITEMS_COUNT = 5;

function createStructRow(props: {
  id: string;
  label: string;
  children: PropertyRowModel[];
  formatVaries?: (valuesCount: number) => string;
}): PropertyRowModel {
  const { id, label, children, formatVaries } = props;
  // A struct with a single member, e.g. "Status" with a "Status" member, or "Temperature" with a "Delta celsius" member,
  // is just the member's value, so it doesn't have to be expanded.
  if (children.length === 1) {
    return { ...children[0], id, label: joinLabels(label, children[0].label) };
  }
  const varyingMembers = getVaryingMembers(children);
  return {
    id,
    label,
    value: {
      kind: "nested",
      preview: getStructPreview(children, formatVaries),
      ...(varyingMembers.length > 0 ? { varyingMembers } : undefined),
    },
    children,
  };
}

/** Paths of struct members whose values differ, including members of nested structs. */
function getVaryingMembers(members: PropertyRowModel[]): string[] {
  return members.flatMap((member) => {
    if (member.value.kind === "varies") {
      return [member.label];
    }
    if (member.value.kind === "nested" && member.value.varyingMembers) {
      return member.value.varyingMembers.map((path) => `${member.label} › ${path}`);
    }
    return [];
  });
}

function isVaryingMember(member: PropertyRowModel) {
  return member.value.kind === "varies" || (member.value.kind === "nested" && !!member.value.varyingMembers);
}

/**
 * E.g. "Latitude: 54.69, Longitude: 25.28, Elevation: 112.00, …". Members whose values differ go first, as they're
 * what tells the instances apart.
 */
function getStructPreview(members: PropertyRowModel[], formatVaries?: (valuesCount: number) => string): string {
  const sortedMembers = [...members.filter(isVaryingMember), ...members.filter((member) => !isVaryingMember(member))];
  const parts = sortedMembers.flatMap((member) => {
    const text =
      member.value.kind === "varies" && formatVaries
        ? formatVaries(member.value.values.length)
        : getValueText(member.value);
    return text ? [`${member.label}: ${text}`] : [];
  });
  return joinPreview(parts, PREVIEW_STRUCT_MEMBERS_COUNT);
}

/** E.g. "Critical, Inspected, Zone 4". Struct items are represented by their first non-empty member. */
function getArrayPreview(items: PropertyRowModel[]): string {
  const parts = items.flatMap((item) => {
    const text = item.children
      ? item.children.map((member) => getValueText(member.value)).find((memberText) => !!memberText)
      : getValueText(item.value);
    return text ? [text] : [];
  });
  return joinPreview(parts, PREVIEW_ARRAY_ITEMS_COUNT);
}

function joinPreview(parts: string[], maxCount: number) {
  return parts.length > maxCount ? `${parts.slice(0, maxCount).join(", ")}, …` : parts.join(", ");
}

function isSameLabel(lhs: string, rhs: string) {
  return labelCollator.compare(lhs.trim(), rhs.trim()) === 0;
}

async function createPrimitiveValue(props: {
  type: DeepReadonly<PrimitiveValueDescriptor>;
  value: PrimitiveValue;
  formatter: IPrimitiveValueFormatter;
}): Promise<PropertyValueModel> {
  const { type, value, formatter } = props;
  if (type.enumeration) {
    const enumerator = type.enumeration.enumerators.find((e) => e.value === value);
    if (enumerator) {
      return { kind: "text", text: enumerator.label };
    }
  }
  if (typeof value === "string" && value.length === 0) {
    return { kind: "empty" };
  }
  try {
    const text = await formatter(
      TypedPrimitiveValue.create(value, type.type, type.kindOfQuantity, type.extendedType) as TypedPrimitiveValue,
    );
    return { kind: "text", text };
  } catch {
    return { kind: "text", text: value instanceof Date ? value.toISOString() : JSON.stringify(value) };
  }
}

interface MutableCategory extends PropertyCategoryModel {
  childCategories: MutableCategory[];
  hasOwnFields: boolean;
}

/**
 * Creates categories on demand, so that only categories with rows (and their ancestors) end up in the tree. The
 * content target's category comes first, followed by top-level categories, and categories of owned aspects grouped
 * under a single category at the end.
 */
function createCategoryTree(props: {
  descriptor: ReadonlyContentDescriptor;
  targetCategoryLabel: string;
  aspectsCategoryLabel: string;
  aspectCategoryIds: Set<string>;
}) {
  const { descriptor, aspectCategoryIds } = props;
  const created = new Map<string, MutableCategory>();
  const createCategory = (id: string, label: string, hasOwnFields: boolean): MutableCategory => ({
    id,
    label,
    rows: [],
    childCategories: [],
    defaultExpanded: hasOwnFields,
    hasOwnFields,
  });
  const target = createCategory(TARGET_CATEGORY_ID, props.targetCategoryLabel, true);
  const aspects = createCategory(ASPECTS_CATEGORY_ID, props.aspectsCategoryLabel, false);
  const roots: MutableCategory[] = [];

  function get(reference: DeepReadonly<Field["category"]>): MutableCategory {
    if (reference.type === "target") {
      return target;
    }
    const definition = descriptor.categories[reference.id] as
      | ReadonlyContentDescriptor["categories"][string]
      | undefined;
    if (!definition) {
      return target;
    }
    let category = created.get(definition.id);
    if (!category) {
      category = { ...createCategory(definition.id, definition.label, false), description: definition.description };
      created.set(definition.id, category);
      const parentChildren = definition.parent
        ? get(definition.parent).childCategories
        : aspectCategoryIds.has(definition.id)
          ? aspects.childCategories
          : roots;
      parentChildren.push(category);
    }
    return category;
  }

  function finalizeCategory(category: MutableCategory): boolean {
    let hasOwnFields = category.hasOwnFields;
    for (const child of category.childCategories) {
      hasOwnFields = finalizeCategory(child) || hasOwnFields;
    }
    category.defaultExpanded ||= hasOwnFields;
    category.rows = sortRows(category.rows);
    category.childCategories = category.childCategories
      .filter((child) => child.rows.length > 0 || child.childCategories.length > 0)
      .sort((lhs, rhs) => labelCollator.compare(lhs.label, rhs.label));
    mergeRedundantNesting(category);
    return hasOwnFields;
  }

  return {
    get,
    finalize(): PropertyCategoryModel[] {
      const sortedRoots = roots.sort((lhs, rhs) => labelCollator.compare(lhs.label, rhs.label));
      return [target, ...sortedRoots, aspects].filter((category) => {
        finalizeCategory(category);
        return category.rows.length > 0 || category.childCategories.length > 0;
      });
    },
  };
}

/**
 * Expanding a category to find a single category or struct of the same name only costs a click, so they're merged
 * into one. E.g. properties of an aspect class are put into a category of the class, and further into categories of
 * the properties, which are often named after the class.
 */
function mergeRedundantNesting(category: MutableCategory) {
  for (;;) {
    const [onlyChild] = category.childCategories;
    if (
      category.rows.length === 0 &&
      category.childCategories.length === 1 &&
      isSameLabel(onlyChild.label, category.label)
    ) {
      category.rows = onlyChild.rows;
      category.childCategories = onlyChild.childCategories;
      category.description ??= onlyChild.description;
      category.defaultExpanded ||= onlyChild.defaultExpanded;
      continue;
    }
    const [onlyRow] = category.rows;
    if (
      category.childCategories.length === 0 &&
      category.rows.length === 1 &&
      onlyRow.children &&
      !onlyRow.instanceKey &&
      isSameLabel(onlyRow.label, category.label)
    ) {
      category.rows = onlyRow.children;
      continue;
    }
    return;
  }
}

function sortRows(rows: PropertyRowModel[]): PropertyRowModel[] {
  return rows.sort((lhs, rhs) => labelCollator.compare(lhs.label, rhs.label));
}

/** Returns view model categories with related elements put into a category of their own, after the first category. */
export function getCategoriesWithRelatedElements(
  viewModel: PropertiesViewModel,
  relatedElementsLabel: string,
): PropertyCategoryModel[] {
  if (viewModel.relatedElements.length === 0) {
    return viewModel.categories;
  }
  const related: PropertyCategoryModel = {
    id: RELATED_ELEMENTS_CATEGORY_ID,
    label: relatedElementsLabel,
    rows: viewModel.relatedElements,
    childCategories: [],
    defaultExpanded: true,
  };
  const [first, ...rest] = viewModel.categories;
  return viewModel.categories.length > 0 ? [first, related, ...rest] : [related];
}

/** Extracts populated direct navigation links from a view model so they can be mirrored in the Related view. */
export function extractDirectNavigationLinksFromViewModel(
  viewModel: PropertiesViewModel,
  roleLabels?: ReadonlyMap<string, string>,
): DirectNavigationLink[] {
  const links: DirectNavigationLink[] = [];
  const collectRows = (rows: PropertyRowModel[], arrayLabel?: string) => {
    for (const row of rows) {
      const roleLabel = roleLabels?.get(row.pinId ?? row.id) ?? roleLabels?.get(row.id) ?? arrayLabel ?? row.label;
      if (row.value.kind === "link" && row.value.key.id && row.value.key.className) {
        links.push({
          key: { className: row.value.key.className, id: row.value.key.id },
          displayValue: row.value.text || row.value.key.id,
          roleLabel,
        });
      }
      if (row.children) {
        const nestedLabel = row.value.kind === "nested" && row.value.count !== undefined ? roleLabel : undefined;
        collectRows(row.children, nestedLabel);
      }
    }
  };
  const collectCategories = (categories: PropertyCategoryModel[]) => {
    for (const category of categories) {
      collectRows(category.rows);
      collectCategories(category.childCategories);
    }
  };
  collectCategories(viewModel.categories);
  return links;
}
