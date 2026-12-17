/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from "vitest";
import { createTransformableDescriptor } from "../../../../content/extensions/DescriptorTransformer.js";
import { PropertyField } from "../../../../content/model/Field.js";
import { serializeRelationshipPath } from "../../../../content/model/Utils.js";
import {
  createContentValuesProjector,
  createPropertyValueDecoder,
  createRowDecoder,
  decodeGroupRows as decodePreparedGroupRows,
  decodePrimaryKey,
  getRelatedSelectorValues,
  mergeGroupValues,
} from "../../../../content/query/value-loading/RowDecoder.js";

import type { EC, ECSqlQueryRow, InstanceKey, Value, ValueDescriptor } from "@itwin/presentation-shared";
import type { CardinalityHint } from "../../../../content/ContentTarget.js";
import type { PropertySelectorDefinition } from "../../../../content/definition-building/BuildContentDefinition.js";
import type { ValueSelector } from "../../../../content/definition-building/ValueSelector.js";
import type { ContentDescriptor } from "../../../../content/model/ContentDescriptor.js";
import type { RelatedInstanceEntry } from "../../../../content/model/ContentItem.js";
import type { RelatedPropertyFieldAttributes } from "../../../../content/model/Field.js";
import type { SelectProjection } from "../../../../content/query/SelectBuilder.js";
import type { GroupValues } from "../../../../content/query/value-loading/RowDecoder.js";

const stringType = { kind: "primitive", type: "String" } as const;
const columnNames: SelectProjection["columnNames"] = {
  primaryKey: {
    className: "pres_primary_class_name",
    classId: "pres_primary_class_id",
    id: "pres_primary_instance_id",
  },
  propertyBlobs: { "Schema.A.Code": "this", "Schema.A.Label": "this" },
  calculatedValues: { "calc:score": "pres_calc_0" },
  relatedBlobs: {},
};

const defaultDecoderTypes: Record<string, ValueDescriptor> = {
  "Schema.A.Code": stringType,
  "Schema.A.Label": stringType,
  "Schema.B.Name": stringType,
  "Schema.B.Code": stringType,
};

const selectors: Record<ValueSelector["id"], ValueSelector> = {
  "Schema.A.Code": { kind: "property", id: "Schema.A.Code", propertyClassName: "Schema.A", propertyName: "Code" },
  "Schema.A.Label": { kind: "property", id: "Schema.A.Label", propertyClassName: "Schema.A", propertyName: "Label" },
  "calc:score": { kind: "calculated", id: "calc:score", expression: "1", sourceClassName: "Schema.A" },
  "Schema.B.Name": { kind: "property", id: "Schema.B.Name", propertyClassName: "Schema.B", propertyName: "Name" },
  "Schema.B.Code": { kind: "property", id: "Schema.B.Code", propertyClassName: "Schema.B", propertyName: "Code" },
};

const descriptor = {
  sources: [],
  categories: {},
  fields: {
    "Schema.A.Code": { kind: "property", id: "Schema.A.Code", valueClassNames: ["Schema.A"] },
    "Schema.A.Label": { kind: "property", id: "Schema.A.Label", valueClassNames: ["Schema.A"] },
    "calc:score": { kind: "calculated", id: "calc:score", type: stringType },
    "ext:note": { kind: "external", id: "ext:note", providerId: "ext", type: stringType },
  },
} as unknown as ContentDescriptor;

function selectorDefinition<TRead extends PropertySelectorDefinition["read"]>(
  propertyClassName: EC.FullClassNameDotNotation,
  propertyName: string,
  read: TRead,
): PropertySelectorDefinition & { read: TRead } {
  return {
    kind: "property",
    id: `${propertyClassName}.${propertyName}`,
    propertyClassName,
    propertyName,
    type: stringType,
    applicableClassNames: new Set([propertyClassName]),
    read,
  };
}

function createTestRowDecoder(props: {
  descriptor: ContentDescriptor;
  selectors?: Record<ValueSelector["id"], ValueSelector>;
  columnNames: SelectProjection["columnNames"];
  decoderTypes?: Record<string, ValueDescriptor>;
  propertyApplicableClasses?: Record<string, ReadonlySet<EC.FullClassNameDotNotation>>;
}) {
  const defaultApplicableClasses = Object.fromEntries(
    Object.values(props.selectors ?? selectors)
      .filter((selector): selector is Extract<ValueSelector, { kind: "property" }> => selector.kind === "property")
      .map((selector) => [selector.id, new Set([selector.propertyClassName])]),
  );
  const applicableClasses = props.propertyApplicableClasses ?? defaultApplicableClasses;
  const decoderTypes = props.decoderTypes ?? defaultDecoderTypes;
  const definitions = Object.fromEntries(
    Object.entries(props.selectors ?? selectors)
      .filter(([selectorId, selector]) => selector.kind !== "property" || selectorId in decoderTypes)
      .map(([selectorId, selector]) => {
        if (selector.kind !== "property") {
          return [selectorId, selector];
        }
        const type = decoderTypes[selectorId];
        return [
          selectorId,
          {
            ...selector,
            type,
            applicableClassNames: applicableClasses[selectorId],
            read: createPropertyValueDecoder(type),
          },
        ];
      }),
  );
  return createRowDecoder({ columnNames: props.columnNames, selectors: definitions });
}

function decodeRow(props: {
  row: ECSqlQueryRow;
  descriptor: ContentDescriptor;
  selectors?: Record<ValueSelector["id"], ValueSelector>;
  columnNames: SelectProjection["columnNames"];
  decoderTypes?: Record<string, ValueDescriptor>;
  propertyApplicableClasses?: Record<string, ReadonlySet<EC.FullClassNameDotNotation>>;
}) {
  return createTestRowDecoder(props)(props.row);
}

function decodeGroupRows(props: {
  rows: ECSqlQueryRow[];
  descriptor: ContentDescriptor;
  selectors?: Record<ValueSelector["id"], ValueSelector>;
  cardinality: CardinalityHint;
  columnNames: SelectProjection["columnNames"];
  keys?: readonly InstanceKey[];
}) {
  const { descriptor: contentDescriptor, columnNames: projectionColumns, ...rest } = props;
  return decodePreparedGroupRows({
    ...rest,
    columnNames: projectionColumns,
    rowDecoder: createTestRowDecoder({ descriptor: contentDescriptor, columnNames: projectionColumns }),
  });
}

describe("RowDecoder", () => {
  describe("createPropertyValueDecoder", () => {
    const dateType = { kind: "primitive", type: "DateTime" } as const;

    it("decodes a DateTime property as UTC", () => {
      expect(createPropertyValueDecoder(dateType)("2021-11-08T10:18:23.317")).toEqual(
        new Date("2021-11-08T10:18:23.317Z"),
      );
    });

    it("decodes DateTime elements of an array and members of a struct", () => {
      expect(
        createPropertyValueDecoder({ kind: "array", elementType: dateType })(["2021-11-08T10:18:23.317", undefined]),
      ).toEqual([new Date("2021-11-08T10:18:23.317Z"), undefined]);
      expect(
        createPropertyValueDecoder({
          kind: "struct",
          className: "TestSchema.TestStruct",
          members: [{ name: "When", label: "When", type: dateType }],
        })({ ["When"]: "2021-11-08T10:18:23.317Z" }),
      ).toEqual({ ["When"]: new Date("2021-11-08T10:18:23.317Z") });
    });

    it("returns undefined for a null DateTime property", () => {
      expect(createPropertyValueDecoder(dateType)(null)).toBeUndefined();
    });

    it("throws for an invalid DateTime property", () => {
      expect(() => createPropertyValueDecoder(dateType)("nope")).toThrow(/valid DateTime/);
    });
  });

  describe("decodePrimaryKey", () => {
    it("reads the class and instance columns", () => {
      expect(
        decodePrimaryKey({
          row: { ["pres_primary_class_name"]: "Schema.A", ["pres_primary_instance_id"]: "0x1" },
          columnNames,
        }),
      ).to.deep.equal({ className: "Schema.A", id: "0x1" });
    });
  });

  describe("decodeRow — selector values", () => {
    it("rejects projected selectors missing from the definition", () => {
      expect(() => createRowDecoder({ columnNames, selectors: {} })).toThrow('Missing selector "Schema.A.Code".');
    });

    it("rejects a projected selector that is not a property selector", () => {
      expect(() =>
        createRowDecoder({
          columnNames,
          selectors: {
            "Schema.A.Code": { kind: "calculated", id: "Schema.A.Code", expression: "1", sourceClassName: "Schema.A" },
          },
        }),
      ).toThrow('Selector "Schema.A.Code" is not a property selector.');
    });

    it.each([
      { type: { kind: "navigation", targetClassName: "Schema.B" }, raw: "0x1", message: /navigation property/ },
      { type: { kind: "navigation", targetClassName: "Schema.B" }, raw: {}, message: /navigation property/ },
      {
        type: { kind: "navigation", targetClassName: "Schema.B" },
        raw: { ["Id"]: 123 },
        message: /navigation property/,
      },
      { type: { kind: "primitive", type: "Point2d" }, raw: [1, 2], message: /point property/ },
      { type: { kind: "primitive", type: "Point2d" }, raw: {}, message: /point property/ },
      { type: { kind: "primitive", type: "Point2d" }, raw: { ["X"]: "1", ["Y"]: 2 }, message: /point property/ },
      { type: { kind: "primitive", type: "Point3d" }, raw: { ["X"]: 1, ["Y"]: 2 }, message: /numeric Z coordinate/ },
      {
        type: { kind: "struct", className: "TestSchema.TestStruct", members: [] },
        raw: "value",
        message: /struct property/,
      },
      {
        type: { kind: "struct", className: "TestSchema.TestStruct", members: [] },
        raw: [],
        message: /struct property/,
      },
      {
        type: { kind: "array", elementType: { kind: "primitive", type: "Point2d" } },
        raw: [{ ["X"]: 1 }],
        message: /point property/,
      },
      { type: { kind: "array", elementType: stringType }, raw: "value", message: /array property/ },
      {
        type: {
          kind: "struct",
          className: "TestSchema.TestStruct",
          members: [{ name: "Nav", label: "Nav", type: { kind: "navigation", targetClassName: "Schema.B" } }],
        },
        raw: { ["Nav"]: { ["Id"]: false } },
        message: /navigation property/,
      },
    ] satisfies { type: ValueDescriptor; raw: unknown; message: RegExp }[])(
      "rejects malformed typed JSON: $type $raw",
      ({ type, raw, message }) => {
        expect(() =>
          decodeRow({
            row: { ["pres_primary_class_name"]: "Schema.A", ["this"]: JSON.stringify({ ["Code"]: raw }) },
            descriptor,
            columnNames,
            decoderTypes: { ...defaultDecoderTypes, "Schema.A.Code": type },
          }),
        ).toThrow(message);
      },
    );

    it.each([
      { type: { kind: "primitive", type: "Point2d" }, raw: { ["X"]: 1, ["Y"]: 2 }, expected: { x: 1, y: 2 } },
      {
        type: { kind: "primitive", type: "Point3d" },
        raw: { ["X"]: 1, ["Y"]: 2, ["Z"]: 3 },
        expected: { x: 1, y: 2, z: 3 },
      },
      {
        type: { kind: "navigation", targetClassName: "Schema.B" },
        raw: { ["Id"]: "0x2", ["RelECClassId"]: "0x3" },
        expected: "0x2",
      },
      {
        type: { kind: "array", elementType: { kind: "primitive", type: "Point2d" } },
        raw: [{ ["X"]: 1, ["Y"]: 2 }, null, { ["X"]: 3, ["Y"]: 4 }],
        expected: [{ x: 1, y: 2 }, undefined, { x: 3, y: 4 }],
      },
      {
        type: {
          kind: "array",
          elementType: {
            kind: "struct",
            className: "TestSchema.TestStruct",
            members: [
              {
                name: "Nested",
                label: "Nested",
                type: {
                  kind: "struct",
                  className: "TestSchema.TestStruct",
                  members: [
                    { name: "Point", label: "Point", type: { kind: "primitive", type: "Point3d" } },
                    { name: "Nav", label: "Nav", type: { kind: "navigation", targetClassName: "Schema.B" } },
                    { name: "Missing", label: "Missing", type: { kind: "primitive", type: "String" } },
                  ],
                },
              },
            ],
          },
        },
        raw: [
          {
            ["Nested"]: {
              ["Point"]: { ["X"]: 1, ["Y"]: 2, ["Z"]: 3 },
              ["Nav"]: { ["Id"]: "0x2", ["RelECClassId"]: "0x3" },
            },
          },
        ],
        expected: [{ ["Nested"]: { ["Point"]: { x: 1, y: 2, z: 3 }, ["Nav"]: "0x2" } }],
      },
      {
        type: {
          kind: "struct",
          className: "TestSchema.TestStruct",
          members: [
            { name: "X", label: "X", type: { kind: "primitive", type: "Double" } },
            { name: "Y", label: "Y", type: { kind: "primitive", type: "Double" } },
          ],
        },
        raw: { ["X"]: 1, ["Y"]: 2 },
        expected: { ["X"]: 1, ["Y"]: 2 },
      },
    ] satisfies { type: ValueDescriptor; raw: unknown; expected: Value }[])(
      "decodes schema-described values without requiring a field: $type",
      ({ type, raw, expected }) => {
        const { selectorValues } = decodeRow({
          row: { ["pres_primary_class_name"]: "Schema.A", ["this"]: JSON.stringify({ ["Code"]: raw }) },
          descriptor: { ...descriptor, fields: {} },
          columnNames,
          decoderTypes: { ...defaultDecoderTypes, "Schema.A.Code": type },
        });
        expect(selectorValues.get("Schema.A.Code")).to.deep.equal(expected);
      },
    );

    it("reads shared-blob property selectors and scalar calculated selectors", () => {
      const { selectorValues: values } = decodeRow({
        row: {
          ["pres_primary_class_name"]: "Schema.A",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "A1", ["Label"]: "Alpha" }),
          ["pres_calc_0"]: 42,
        },
        descriptor,
        columnNames,
      });
      expect(values.get("Schema.A.Code")).to.equal("A1");
      expect(values.get("Schema.A.Label")).to.equal("Alpha");
      expect(values.get("calc:score")).to.equal(42);
    });

    it("parses each shared blob column only once", () => {
      // Both property selectors read the `this` column; a single string is parsed once and both reads succeed.
      const { selectorValues: values } = decodeRow({
        row: {
          ["pres_primary_class_name"]: "Schema.A",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "A1", ["Label"]: "Alpha" }),
        },
        descriptor,
        columnNames,
      });
      expect([...values.keys()]).to.have.members(["Schema.A.Code", "Schema.A.Label"]);
    });

    it("reads only applicable selectors for properties present in the blob", () => {
      const read = () => vi.fn((value: Value | null) => value ?? undefined);
      const definitions = {
        "Schema.A.Code": selectorDefinition("Schema.A", "Code", read()),
        "Schema.B.Code": selectorDefinition("Schema.B", "Code", read()),
        "Schema.A.Label": selectorDefinition("Schema.A", "Label", read()),
      };
      const decode = createRowDecoder({
        columnNames: {
          ...columnNames,
          propertyBlobs: { "Schema.A.Code": "this", "Schema.B.Code": "this", "Schema.A.Label": "this" },
          calculatedValues: {},
        },
        selectors: definitions,
      });

      const { selectorValues } = decode({
        ["pres_primary_class_name"]: "Schema.A",
        ["this"]: JSON.stringify({ ["Code"]: "A1" }),
      });

      expect(selectorValues).to.deep.equal(new Map([["Schema.A.Code", "A1"]]));
      expect(definitions["Schema.A.Code"].read).toHaveBeenCalledWith("A1");
      expect(definitions["Schema.B.Code"].read).not.toHaveBeenCalled();
      expect(definitions["Schema.A.Label"].read).not.toHaveBeenCalled();
    });

    it("throws when a blob column is not a string", () => {
      expect(() =>
        decodeRow({
          row: {
            ["pres_primary_class_name"]: "Schema.A",
            ["pres_primary_instance_id"]: "0x1",
            ["this"]: { ["Code"]: "A1", ["Label"]: "Alpha" },
          },
          descriptor,
          columnNames,
        }),
      ).toThrow(/Expected JSON blob for column "this"/);
    });

    it("omits property selectors whose blob column is absent", () => {
      const { selectorValues: values } = decodeRow({
        row: { ["pres_primary_class_name"]: "Schema.A", ["pres_primary_instance_id"]: "0x1", ["this"]: null },
        descriptor,
        columnNames,
      });
      expect(values.has("Schema.A.Code")).to.equal(false);
      expect(values.has("Schema.A.Label")).to.equal(false);
    });

    it("rejects a projected selector missing from the prepared requirements", () => {
      expect(() =>
        decodeRow({
          row: {},
          descriptor,
          columnNames: {
            primaryKey: columnNames.primaryKey,
            propertyBlobs: { "Schema.A.Unknown": "this" },
            calculatedValues: {},
            relatedBlobs: {},
          },
        }),
      ).toThrow('Missing selector "Schema.A.Unknown".');
    });

    it("omits property values missing from the blob", () => {
      const { selectorValues: values } = decodeRow({
        row: {
          ["pres_primary_class_name"]: "Schema.A",
          ["pres_primary_instance_id"]: "0x1",
          ["this"]: JSON.stringify({ ["Code"]: "A1" }),
        },
        descriptor,
        columnNames,
      });
      expect(values.has("Schema.A.Label")).to.equal(false);
    });

    it("throws with column context on malformed JSON", () => {
      expect(() =>
        decodeRow({
          row: { ["pres_primary_class_name"]: "Schema.A", ["pres_primary_instance_id"]: "0x1", ["this"]: "{not json" },
          descriptor,
          columnNames,
        }),
      ).toThrow(/column "this"/);
    });

    it.each(["null", "[]", "123", '"text"'])("rejects non-object instance JSON: %s", (raw) => {
      expect(() =>
        decodeRow({ row: { ["pres_primary_class_name"]: "Schema.A", ["this"]: raw }, descriptor, columnNames }),
      ).toThrow(/column "this"/);
    });
  });

  describe("decodeRow — related instances", () => {
    const targetBlobColumnName = "targetAlias";
    const targetClassColumnName = "targetClassCls";
    const relationshipBlobColumnName = "relAlias";
    const relationshipClassColumnName = "relAliasCls";
    const relatedColumnNames: SelectProjection["columnNames"] = {
      primaryKey: columnNames.primaryKey,
      propertyBlobs: {},
      calculatedValues: {},
      relatedBlobs: {
        [targetBlobColumnName]: { className: targetClassColumnName, pathKey: "A-[Rel]->B", role: "target" },
        [relationshipBlobColumnName]: {
          className: relationshipClassColumnName,
          pathKey: "A-[Rel]->B",
          role: "relationship",
        },
      },
    };

    it("decodes a target-only entry", () => {
      const { relatedInstances: entries } = decodeRow({
        descriptor,
        row: {
          [targetBlobColumnName]: JSON.stringify({ ["ECInstanceId"]: "0x2" }),
          [targetClassColumnName]: "Schema.B",
        },
        columnNames: relatedColumnNames,
      });
      expect(entries.get("A-[Rel]->B")).to.deep.equal({ key: { className: "Schema.B", id: "0x2" } });
    });

    it("merges target and relationship blobs projected for the same path key", () => {
      const { relatedInstances: entries } = decodeRow({
        descriptor,
        row: {
          [targetBlobColumnName]: JSON.stringify({ ["ECInstanceId"]: "0x2" }),
          [targetClassColumnName]: "Schema.B",
          [relationshipBlobColumnName]: JSON.stringify({ ["ECInstanceId"]: "0x3" }),
          [relationshipClassColumnName]: "Schema.Rel",
        },
        columnNames: relatedColumnNames,
      });
      expect(entries.get("A-[Rel]->B")).to.deep.equal({
        key: { className: "Schema.B", id: "0x2" },
        relationshipKey: { className: "Schema.Rel", id: "0x3" },
      });
    });

    it("yields no entry for a null target blob (outer-join miss)", () => {
      const { relatedInstances: entries } = decodeRow({
        descriptor,
        row: { [targetBlobColumnName]: null, [relationshipBlobColumnName]: null },
        columnNames: relatedColumnNames,
      });
      expect(entries.size).to.equal(0);
    });

    it("yields no entry when only the relationship blob is projected", () => {
      const { relatedInstances: entries } = decodeRow({
        descriptor,
        row: {
          [targetBlobColumnName]: null,
          [relationshipBlobColumnName]: JSON.stringify({ ["ECInstanceId"]: "0x3" }),
          [relationshipClassColumnName]: "Schema.Rel",
        },
        columnNames: relatedColumnNames,
      });
      expect(entries.size).to.equal(0);
    });
  });

  describe("mergeGroupValues", () => {
    const entry: RelatedInstanceEntry = { key: { className: "Schema.B", id: "0x2" } };
    const values = (
      selectorEntries: Array<[string, Value[]]>,
      related: Array<[string, RelatedInstanceEntry[]]> = [],
    ): GroupValues => ({ selectorValues: new Map(selectorEntries), relatedInstances: new Map(related) });

    it("adds new selector values and related-instance entries", () => {
      const target = values([["a", [1]]]);
      mergeGroupValues(target, values([["b", [2]]], [["A-[Rel]->B", [entry]]]));
      expect(target.selectorValues.get("b")).to.deep.equal([2]);
      expect(target.relatedInstances.get("A-[Rel]->B")).to.deep.equal([entry]);
    });

    it("throws when two groups own the same selector", () => {
      expect(() => mergeGroupValues(values([["a", [1]]]), values([["a", [2]]]))).toThrow(/more than one query group/);
    });

    it("throws when two groups own the same path key", () => {
      expect(() => mergeGroupValues(values([], [["A-[Rel]->B", []]]), values([], [["A-[Rel]->B", [entry]]]))).toThrow(
        /more than one query group/,
      );
    });

    it("keeps two independent 1:many groups' arrays and related-instance entries separate", () => {
      // Two unrelated 1:many paths merged onto the same target: their arrays keep independent
      // lengths and their related-instance entries stay under their own path keys.
      const cEntry: RelatedInstanceEntry = { key: { className: "Schema.C", id: "0x4" } };
      const target = values(
        [["b.Name", ["first", "second"]]],
        [
          [
            "A-[Rel1]->B",
            [{ key: { className: "Schema.B", id: "0x2" } }, { key: { className: "Schema.B", id: "0x3" } }],
          ],
        ],
      );
      mergeGroupValues(target, values([["c.Name", ["only"]]], [["A-[Rel2]->C", [cEntry]]]));
      expect(target.selectorValues.get("b.Name")).to.deep.equal(["first", "second"]);
      expect(target.selectorValues.get("c.Name")).to.deep.equal(["only"]);
      expect(target.relatedInstances.get("A-[Rel1]->B")).to.have.lengthOf(2);
      expect(target.relatedInstances.get("A-[Rel2]->C")).to.deep.equal([cEntry]);
    });
  });

  describe("createContentValuesProjector", () => {
    const relatedPath: RelatedPropertyFieldAttributes["pathFromTarget"] = [
      { sourceClassName: "Schema.A", relationshipName: "Schema.Rel", targetClassName: "Schema.B" },
    ];

    function createPropertyField(overrides: Partial<PropertyField> = {}): PropertyField {
      const props = {
        propertyClassName: "Schema.Base",
        propertyName: "Code",
        ...overrides,
      } satisfies Partial<PropertyField>;
      return {
        kind: "property",
        id: PropertyField.computeId(props),
        label: "Code",
        category: { type: "category", id: "test" },
        readOnly: false,
        type: stringType,
        valueClassNames: ["Schema.B", "Schema.C"],
        primaryClassNames: ["Schema.B", "Schema.C"],
        ...props,
      };
    }

    it("uses prepared fieldSelectorIds for shared reads while respecting direct field fork scopes", () => {
      const field = createPropertyField();
      const forkedDescriptor: ContentDescriptor = { sources: [], categories: {}, fields: { [field.id]: field } };
      const fork = createTransformableDescriptor(forkedDescriptor).forkField(field.id, ["Schema.B"]);

      const contentValues = createContentValuesProjector({
        descriptor: forkedDescriptor,
        fieldSelectorIds: { [field.id]: field.id, [fork.id]: field.id },
      })({
        primaryKey: { className: "Schema.B", id: "0x1" },
        values: { selectorValues: new Map([[field.id, ["B1"]]]), relatedInstances: new Map() },
      });

      expect(contentValues.values).to.deep.equal({ [fork.id]: "B1" });
    });

    it.each([{ value: [] }, { value: ["first", "second"] }])(
      "keeps a direct EC array property intact: $value",
      ({ value }) => {
        const field = createPropertyField({ type: { kind: "array", elementType: stringType } });
        const contentValues = createContentValuesProjector({
          descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
          fieldSelectorIds: { [field.id]: field.id },
        })({
          primaryKey: { className: "Schema.B", id: "0x1" },
          values: { selectorValues: new Map([[field.id, [value]]]), relatedInstances: new Map() },
        });
        expect(contentValues.values[field.id]).to.equal(value);
      },
    );

    it.each([
      { pathCardinality: "one", propertyClassKind: "target" },
      { pathCardinality: "many", propertyClassKind: "target" },
      { pathCardinality: "one", propertyClassKind: "relationship" },
      { pathCardinality: "many", propertyClassKind: "relationship" },
    ] as const)(
      "scopes $pathCardinality related $propertyClassKind values without changing shared selectors",
      ({ pathCardinality, propertyClassKind }) => {
        const path: RelatedPropertyFieldAttributes["pathFromTarget"] = [
          {
            sourceClassName: "Schema.A",
            relationshipName: "Schema.Rel",
            targetClassName: "Schema.Base",
            instanceFilter: { expression: "this.Kind = 1" },
          },
        ];
        const pathKey = serializeRelationshipPath({ path, includeInstanceFilters: true });
        const field = createPropertyField({
          related: { pathFromTarget: path, pathCardinality, propertyClassKind },
          propertyClassName: propertyClassKind === "relationship" ? "Schema.Rel" : "Schema.Base",
          primaryClassNames: ["Schema.A"],
        });
        const relatedDescriptor: ContentDescriptor = { sources: [], categories: {}, fields: { [field.id]: field } };
        const fork = createTransformableDescriptor(relatedDescriptor).forkField(field.id, ["Schema.B"]);
        const entries: RelatedInstanceEntry[] = [
          { key: { className: "Schema.B", id: "0x2" }, relationshipKey: { className: "Schema.C", id: "0x4" } },
          { key: { className: "Schema.C", id: "0x3" }, relationshipKey: { className: "Schema.B", id: "0x5" } },
        ];
        const selectorValue = pathCardinality === "many" ? ["first", "second"] : ["first"];
        const selectorValues = new Map([[field.id, selectorValue]]);
        const contentValues = createContentValuesProjector({
          descriptor: relatedDescriptor,
          fieldSelectorIds: { [field.id]: field.id, [fork.id]: field.id },
        })({
          primaryKey: { className: "Schema.A", id: "0x1" },
          values: {
            selectorValues,
            relatedInstances: new Map([[pathKey, pathCardinality === "many" ? entries : entries.slice(0, 1)]]),
          },
        });

        const firstFieldId = propertyClassKind === "target" ? fork.id : field.id;
        const secondFieldId = propertyClassKind === "target" ? field.id : fork.id;
        expect(contentValues.values).to.deep.equal(
          pathCardinality === "many"
            ? { [firstFieldId]: ["first", undefined], [secondFieldId]: [undefined, "second"] }
            : { [firstFieldId]: "first" },
        );
        expect(selectorValues.get(field.id)).to.equal(selectorValue);
      },
    );

    it.each([
      { description: "no related instance", value: undefined, entryClassNames: [] },
      { description: "an absent selector", value: undefined, entryClassNames: ["Schema.B"] },
      { description: "only missing values", value: [undefined, undefined], entryClassNames: ["Schema.B", "Schema.B"] },
      { description: "values of out-of-scope instances", value: ["x"], entryClassNames: ["Schema.Unrelated"] },
    ])("omits a to-many field with $description, keeping its related instances", ({ value, entryClassNames }) => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "many", propertyClassKind: "target" },
        primaryClassNames: ["Schema.A"],
      });
      const pathKey = serializeRelationshipPath({ path: relatedPath, includeInstanceFilters: true });
      const entries: RelatedInstanceEntry[] = entryClassNames.map((className, index) => ({
        key: { className: className as EC.FullClassNameDotNotation, id: `0x${index + 2}` },
      }));
      const contentValues = createContentValuesProjector({
        descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
        fieldSelectorIds: { [field.id]: field.id },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues: value === undefined ? new Map() : new Map([[field.id, value]]),
          relatedInstances: new Map([[pathKey, entries]]),
        },
      });
      expect(contentValues.values).to.deep.equal({});
      expect(contentValues.relatedInstances).to.deep.equal({ [pathKey]: entries });
    });

    it("aligns sparse to-many values with every related instance", () => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "many", propertyClassKind: "target" },
        primaryClassNames: ["Schema.A"],
      });
      const pathKey = serializeRelationshipPath({ path: relatedPath, includeInstanceFilters: true });
      // Stitching leaves holes and stops at the last instance with a value.
      const stored: Value[] = [];
      stored[1] = "second";
      stored[3] = "fourth";
      const contentValues = createContentValuesProjector({
        descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
        fieldSelectorIds: { [field.id]: field.id },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues: new Map([[field.id, stored]]),
          relatedInstances: new Map([
            [pathKey, [2, 3, 4, 5, 6].map((id) => ({ key: { className: "Schema.B", id: `0x${id}` } }))],
          ]),
        },
      });
      expect(contentValues.values[field.id]).to.deep.equal([undefined, "second", undefined, "fourth", undefined]);
    });

    it("rejects selector values that extend past the related instances", () => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "many", propertyClassKind: "target" },
        primaryClassNames: ["Schema.A"],
      });
      expect(() =>
        createContentValuesProjector({
          descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
          fieldSelectorIds: { [field.id]: field.id },
        })({
          primaryKey: { className: "Schema.A", id: "0x1" },
          values: { selectorValues: new Map([[field.id, ["first"]]]), relatedInstances: new Map() },
        }),
      ).toThrow(/align with related instances/);
    });

    it("keeps an EC array property intact on a one-cardinality related path", () => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "one", propertyClassKind: "target" },
        type: { kind: "array", elementType: stringType },
        primaryClassNames: ["Schema.A"],
      });
      const pathKey = serializeRelationshipPath({ path: relatedPath, includeInstanceFilters: true });
      const value = ["first", "second"];
      const contentValues = createContentValuesProjector({
        descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
        fieldSelectorIds: { [field.id]: field.id },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues: new Map([[field.id, [value]]]),
          relatedInstances: new Map([[pathKey, [{ key: { className: "Schema.B", id: "0x2" } }]]]),
        },
      });
      expect(contentValues.values[field.id]).to.equal(value);
    });

    it.each([
      { description: "no instances", values: [], type: stringType, expectedMany: undefined },
      { description: "one null property", values: [undefined], type: stringType, expectedMany: undefined },
      { description: "one scalar property", values: ["first"], type: stringType, expectedMany: ["first"] },
      {
        description: "one empty EC array property",
        values: [[]],
        type: { kind: "array", elementType: stringType } as const,
        expectedMany: [[]],
      },
      {
        description: "one EC array property",
        values: [["first", "second"]],
        type: { kind: "array", elementType: stringType } as const,
        expectedMany: [["first", "second"]],
      },
    ])("projects one and many field shapes from shared loading with $description", ({ values, type, expectedMany }) => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "one", propertyClassKind: "target" },
        primaryClassNames: ["Schema.A"],
        type,
      });
      const manyField: PropertyField = {
        ...field,
        id: `${field.id}#many`,
        related: { pathFromTarget: relatedPath, pathCardinality: "many", propertyClassKind: "target" },
      };
      const pathKey = serializeRelationshipPath({ path: relatedPath });
      const selectorValues = new Map([[field.id, values]]);
      const contentValues = createContentValuesProjector({
        descriptor: { sources: [], categories: {}, fields: { [field.id]: field, [manyField.id]: manyField } },
        fieldSelectorIds: { [field.id]: field.id, [manyField.id]: field.id },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues,
          relatedInstances: new Map([[pathKey, values.map(() => ({ key: { className: "Schema.B", id: "0x2" } }))]]),
        },
      });
      expect(contentValues.values[field.id]).to.deep.equal(values[0]);
      expect(contentValues.values[manyField.id]).to.deep.equal(expectedMany);
      expect(selectorValues.get(field.id)).to.equal(values);
    });

    it.each([
      { description: "present values", value: ["first", "second"] },
      { description: "null values", value: [undefined, undefined] },
      { description: "an absent selector", value: undefined },
    ])("rejects multiple instances for a one field with $description", ({ value }) => {
      const field = createPropertyField({
        related: { pathFromTarget: relatedPath, pathCardinality: "one", propertyClassKind: "target" },
        primaryClassNames: ["Schema.A"],
      });
      const pathKey = serializeRelationshipPath({ path: relatedPath });
      expect(() =>
        createContentValuesProjector({
          descriptor: { sources: [], categories: {}, fields: { [field.id]: field } },
          fieldSelectorIds: { [field.id]: field.id },
        })({
          primaryKey: { className: "Schema.A", id: "0x1" },
          values: {
            selectorValues: value === undefined ? new Map() : new Map([[field.id, value]]),
            relatedInstances: new Map([
              [pathKey, [{ key: { className: "Schema.B", id: "0x2" } }, { key: { className: "Schema.B", id: "0x3" } }]],
            ]),
          },
        }),
      ).toThrow(/Field .*more than one related instance.*Schema.A:0x1.*"one"/);
    });

    it("maps selector values onto fields and leaves external fields undefined", () => {
      const contentValues = createContentValuesProjector({
        descriptor,
        fieldSelectorIds: {
          "Schema.A.Code": "Schema.A.Code",
          "Schema.A.Label": "Schema.A.Label",
          "calc:score": "calc:score",
        },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues: new Map<string, Value[]>([
            ["Schema.A.Code", ["A1"]],
            ["calc:score", [42]],
          ]),
          relatedInstances: new Map(),
        },
      });
      expect(contentValues.primaryKey).to.deep.equal({ className: "Schema.A", id: "0x1" });
      expect(contentValues.values).to.deep.equal({ "Schema.A.Code": "A1", "calc:score": 42 });
      expect(contentValues.values["ext:note"]).to.equal(undefined);
      expect(contentValues.relatedInstances).to.deep.equal({});
    });

    it("converts DateTime values of calculated fields to `Date`", () => {
      const dateDescriptor = {
        sources: [],
        categories: {},
        fields: { "calc:when": { kind: "calculated", id: "calc:when", type: { kind: "primitive", type: "DateTime" } } },
      } as unknown as ContentDescriptor;
      const contentValues = createContentValuesProjector({
        descriptor: dateDescriptor,
        fieldSelectorIds: { "calc:when": "calc:when" },
      })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: {
          selectorValues: new Map<string, Value[]>([["calc:when", ["2021-11-08T10:18:23.317"]]]),
          relatedInstances: new Map(),
        },
      });
      expect(contentValues.values["calc:when"]).toEqual(new Date("2021-11-08T10:18:23.317Z"));
    });

    it("passes related-instance entries through verbatim, keyed by the filter-aware join-path key", () => {
      const entries: RelatedInstanceEntry[] = [{ key: { className: "Schema.B", id: "0x2" } }];
      const pathKey = serializeRelationshipPath({
        path: [
          {
            sourceClassName: "Schema.A",
            relationshipName: "Schema.Rel",
            targetClassName: "Schema.B",
            instanceFilter: { expression: "this.Kind = 1" },
          },
        ],
        includeInstanceFilters: true,
      });
      const contentValues = createContentValuesProjector({ descriptor, fieldSelectorIds: {} })({
        primaryKey: { className: "Schema.A", id: "0x1" },
        values: { selectorValues: new Map(), relatedInstances: new Map([[pathKey, entries]]) },
      });
      expect(contentValues.relatedInstances).to.deep.equal({ [pathKey]: entries });
    });
  });

  describe("decodeGroupRows", () => {
    const relatedColumnNames: SelectProjection["columnNames"] = {
      primaryKey: columnNames.primaryKey,
      propertyBlobs: { "Schema.B.Name": "t0", "Schema.B.Code": "t0" },
      calculatedValues: {},
      relatedBlobs: { t0: { className: "t0_cls", pathKey: "A-[Rel]->B", role: "target" } },
    };
    const relatedDescriptor = { sources: [], categories: {}, fields: {} } as ContentDescriptor;
    const row = (primaryId: string, related: { id: string; name?: Value; code?: Value } | null) => ({
      ["pres_primary_class_name"]: "Schema.A",
      ["pres_primary_instance_id"]: primaryId,
      ["t0"]: related
        ? JSON.stringify({ ["ECInstanceId"]: related.id, ["Name"]: related.name, ["Code"]: related.code })
        : null,
      ["t0_cls"]: related ? "Schema.B" : null,
    });

    it("wraps direct and calculated values, omitting a missing property", () => {
      const byKey = decodeGroupRows({
        rows: [
          {
            ["pres_primary_class_name"]: "Schema.A",
            ["pres_primary_instance_id"]: "0x1",
            ["this"]: JSON.stringify({ ["Code"]: "code" }),
            ["pres_calc_0"]: 42,
          },
        ],
        descriptor,
        cardinality: "one",
        columnNames,
      });
      expect(byKey.get("Schema.A:0x1")!.selectorValues).to.deep.equal(
        new Map<string, Value[]>([
          ["Schema.A.Code", ["code"]],
          ["calc:score", [42]],
        ]),
      );
    });

    it.each(["one", "many"] as const)(
      "keeps EC arrays nested and omits missing property values in a %s group",
      (cardinality) => {
        const byKey = decodePreparedGroupRows({
          rows: [row("0x1", { id: "0x10", name: ["first", "second"] })],
          rowDecoder: createTestRowDecoder({
            descriptor: relatedDescriptor,
            columnNames: relatedColumnNames,
            decoderTypes: { "Schema.B.Name": { kind: "array", elementType: stringType }, "Schema.B.Code": stringType },
          }),
          cardinality,
          columnNames: relatedColumnNames,
        });
        const values = byKey.get("Schema.A:0x1")!;
        expect(values.selectorValues.get("Schema.B.Name")).to.deep.equal([["first", "second"]]);
        expect(values.selectorValues.has("Schema.B.Code")).to.equal(false);
        expect(values.relatedInstances.get("A-[Rel]->B")).to.deep.equal([
          { key: { className: "Schema.B", id: "0x10" } },
        ]);
      },
    );

    it("decodes a `one` group to instance-aligned arrays, leaving no values for an outer-join miss", () => {
      const byKey = decodeGroupRows({
        rows: [row("0x1", { id: "0x10", name: "n", code: "c" }), row("0x2", null)],
        descriptor: relatedDescriptor,
        cardinality: "one",
        columnNames: relatedColumnNames,
      });
      expect(byKey.get("Schema.A:0x1")!.selectorValues.get("Schema.B.Name")).to.deep.equal(["n"]);
      expect(byKey.get("Schema.A:0x1")!.relatedInstances.get("A-[Rel]->B")).to.deep.equal([
        { key: { className: "Schema.B", id: "0x10" } },
      ]);
      expect(byKey.get("Schema.A:0x2")!.selectorValues.size).to.equal(0);
      expect(byKey.get("Schema.A:0x2")!.relatedInstances.size).to.equal(0);
    });

    it("decodes a `many` group to index-aligned sparse arrays, leaving no entry for keys without rows", () => {
      const byKey = decodeGroupRows({
        rows: [
          row("0x1", { id: "0x10", code: "c1" }),
          row("0x1", { id: "0x11", name: "second", code: "c2" }),
          row("0x1", { id: "0x12" }),
          row("0x1", { id: "0x13", name: "fourth" }),
          row("0x1", { id: "0x14" }),
        ],
        descriptor: relatedDescriptor,
        cardinality: "many",
        columnNames: relatedColumnNames,
        keys: [
          { className: "Schema.A", id: "0x1" },
          { className: "Schema.A", id: "0x2" },
        ],
      });
      const first = byKey.get("Schema.A:0x1")!;
      // Holes before, between and after values; arrays end at the last instance with a value.
      const names = first.selectorValues.get("Schema.B.Name")!;
      expect(names).to.have.lengthOf(4);
      expect([0 in names, names[1], 2 in names, names[3]]).to.deep.equal([false, "second", false, "fourth"]);
      expect(first.selectorValues.get("Schema.B.Code")).to.deep.equal(["c1", "c2"]);
      expect(first.relatedInstances.get("A-[Rel]->B")!.map((entry) => entry.key.id)).to.deep.equal([
        "0x10",
        "0x11",
        "0x12",
        "0x13",
        "0x14",
      ]);
      expect(
        getRelatedSelectorValues({ values: first, selectorId: "Schema.B.Name", pathKey: "A-[Rel]->B" }),
      ).to.deep.equal([undefined, "second", undefined, "fourth", undefined]);
      expect(byKey.has("Schema.A:0x2")).to.equal(false);
    });

    it("stitches and projects the same values for a wide descriptor as for a narrow one", () => {
      const unusedCount = 500;
      const rows = [row("0x1", { id: "0x10", name: "first" }), row("0x1", { id: "0x11", code: "c2" })];
      const project = (extraSelectorIds: string[]) => {
        const definitions = Object.fromEntries(
          ["Schema.B.Name", "Schema.B.Code", ...extraSelectorIds].map((id) => [
            id,
            selectorDefinition(
              "Schema.B",
              id.slice("Schema.B.".length),
              vi.fn((value: Value | null) => value ?? undefined),
            ),
          ]),
        );
        const fields = Object.fromEntries(
          Object.keys(definitions).map((id): [string, PropertyField] => [
            id,
            {
              kind: "property",
              id,
              label: id,
              category: { type: "category", id: "test" },
              readOnly: false,
              type: stringType,
              propertyClassName: "Schema.B",
              propertyName: definitions[id].propertyName,
              valueClassNames: ["Schema.B"],
              primaryClassNames: ["Schema.A"],
              related: {
                pathFromTarget: [
                  { sourceClassName: "Schema.A", relationshipName: "Schema.Rel", targetClassName: "Schema.B" },
                ],
                pathCardinality: "many",
                propertyClassKind: "target",
              },
            },
          ]),
        );
        const wideColumnNames = {
          ...relatedColumnNames,
          relatedBlobs: { t0: { ...relatedColumnNames.relatedBlobs.t0, pathKey: "Schema.A-[Schema.Rel]->Schema.B" } },
          propertyBlobs: Object.fromEntries(Object.keys(definitions).map((id) => [id, "t0"])),
        };
        const byKey = decodePreparedGroupRows({
          rows,
          rowDecoder: createRowDecoder({ columnNames: wideColumnNames, selectors: definitions }),
          cardinality: "many",
          columnNames: wideColumnNames,
        });
        const groupValues = byKey.get("Schema.A:0x1")!;
        const contentValues = createContentValuesProjector({
          descriptor: { sources: [], categories: {}, fields },
          fieldSelectorIds: Object.fromEntries(Object.keys(fields).map((id) => [id, id])),
        })({ primaryKey: { className: "Schema.A", id: "0x1" }, values: groupValues });
        const unusedReads = extraSelectorIds.reduce((sum, id) => sum + definitions[id].read.mock.calls.length, 0);
        return { groupValues, contentValues, unusedReads };
      };

      const narrow = project([]);
      const wide = project(Array.from({ length: unusedCount }, (_, index) => `Schema.B.Unused${index}`));

      expect(wide.contentValues).to.deep.equal(narrow.contentValues);
      expect(wide.contentValues.values).to.deep.equal({
        ["Schema.B.Name"]: ["first", undefined],
        ["Schema.B.Code"]: [undefined, "c2"],
      });
      expect([...wide.groupValues.selectorValues.keys()]).to.have.members(["Schema.B.Name", "Schema.B.Code"]);
      expect(wide.unusedReads).to.equal(0);
    });

    it("ignores rows for keys outside `keys` in both cardinalities", () => {
      const rows = [row("0x9", { id: "0x10", name: "n" }), row("0x1", { id: "0x11", name: "m" })];
      for (const cardinality of ["one", "many"] as const) {
        const byKey = decodeGroupRows({
          rows,
          descriptor: relatedDescriptor,
          cardinality,
          columnNames: relatedColumnNames,
          keys: [{ className: "Schema.A", id: "0x1" }],
        });
        expect([...byKey.keys()]).to.deep.equal(["Schema.A:0x1"]);
      }
    });

    it("ignores a row belonging to another class that happens to share an id with an allowed key", () => {
      // A `bis.Model` and its modeled `bis.Element` share an `ECInstanceId`; a class-only allowed key must not
      // pick up a same-id row from an unrelated class.
      const byKey = decodeGroupRows({
        rows: [row("0x1", { id: "0x10", name: "n" })],
        descriptor: relatedDescriptor,
        cardinality: "many",
        columnNames: relatedColumnNames,
        keys: [{ className: "Schema.Other", id: "0x1" }],
      });
      expect(byKey.size).to.equal(0);
    });

    it("accepts every row when `keys` is omitted", () => {
      const byKey = decodeGroupRows({
        rows: [row("0x9", { id: "0x10", name: "n" })],
        descriptor: relatedDescriptor,
        cardinality: "many",
        columnNames: relatedColumnNames,
      });
      expect(byKey.get("Schema.A:0x9")!.selectorValues.get("Schema.B.Name")).to.deep.equal(["n"]);
    });

    it("throws when a `many` row lacks its target identity", () => {
      expect(() =>
        decodeGroupRows({
          rows: [row("0x1", null)],
          descriptor: relatedDescriptor,
          cardinality: "many",
          columnNames: relatedColumnNames,
        }),
      ).toThrow(/missing its target identity/);
    });

    it("throws when a `one` group has more than one row for the same primary id", () => {
      expect(() =>
        decodeGroupRows({
          rows: [row("0x1", { id: "0x10", name: "n" }), row("0x1", { id: "0x11", name: "m" })],
          descriptor: relatedDescriptor,
          cardinality: "one",
          columnNames: relatedColumnNames,
        }),
      ).toThrow(/"Schema.A:0x1".*A-\[Rel\]->B/);
    });
  });
});
