/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createContentProvider,
  defineExternalFieldsProvider,
  defineIModelFieldsProvider,
  resolveContentSources,
} from "@itwin/presentation-content";
import { buildTestECDb } from "../ECDbUtils.js";
import { initialize, terminate } from "../IntegrationTests.js";
import { importSchema } from "../SchemaUtils.js";
import {
  createContentIModelAccess,
  getCalculatedFieldByLabel,
  getExternalFields,
  getPropertyFieldByName,
  getPropertyFieldsByName,
} from "./Utils.js";

import type { ContentConfiguration, ContentTarget, NonEmptyRelationshipPath } from "@itwin/presentation-content";
import type { InstanceKey } from "@itwin/presentation-shared";
import type { ContentIModelAccess } from "./Utils.js";

/** Builds a provider wired for the given targets/config (running both pipeline stages). */
async function createProvider(props: {
  imodelAccess: ContentIModelAccess;
  targets: ContentTarget[];
  config?: ContentConfiguration;
}) {
  const sources = await resolveContentSources(props);
  return createContentProvider({ imodelAccess: props.imodelAccess, sources, config: props.config });
}

function expectKeys(actual: InstanceKey[], expected: InstanceKey[]) {
  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
}

describe("Content", () => {
  describe("getItems", () => {
    beforeAll(async () => {
      await initialize();
    });

    afterAll(async () => {
      await terminate();
    });

    describe("basics", () => {
      it("returns no items when the source class has no instances", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
            `,
          );
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });

        await expect(collect(provider.getItems())).resolves.toEqual([]);
      });

      it("loads an item per instance with its primary key and direct property values", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Name" typeName="string" />
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { name: "first", score: 1 });
          const a2 = builder.insertInstance(schema.items.A.fullName, { name: "second", score: 2 });
          return { schema, a1, a2 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        const nameField = getPropertyFieldByName(descriptor, "Name");
        const scoreField = getPropertyFieldByName(descriptor, "Score");

        const items = await collect(provider.getItems());
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a1, setup.a2],
        );

        const byId = new Map(items.map((item) => [item.primaryKey.id, item]));
        expect(byId.get(setup.a1.id)!.getValue(nameField)).toBe("first");
        expect(byId.get(setup.a1.id)!.getValue(scoreField)).toBe(1);
        expect(byId.get(setup.a2.id)!.getValue(nameField)).toBe("second");
        expect(byId.get(setup.a2.id)!.getValue(scoreField)).toBe(2);
      });

      it("exposes the provider descriptor on every item", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { prop: "x" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();

        const [item] = await collect(provider.getItems());
        expect(item.descriptor).toBe(descriptor);
      });
    });

    describe("value decoding", () => {
      it("round-trips primitive property values", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEnumeration typeName="IntEnum" backingTypeName="int" isStrict="true">
                <ECEnumerator name="Red" value="1" displayLabel="Red" />
                <ECEnumerator name="Green" value="2" displayLabel="Green" />
              </ECEnumeration>
              <ECEnumeration typeName="StrEnum" backingTypeName="string" isStrict="true">
                <ECEnumerator name="A" value="a" displayLabel="AA" />
                <ECEnumerator name="B" value="b" displayLabel="BB" />
              </ECEnumeration>
              <ECEntityClass typeName="A">
                <ECProperty propertyName="StringProp" typeName="string" />
                <ECProperty propertyName="IntProp" typeName="int" />
                <ECProperty propertyName="DoubleProp" typeName="double" />
                <ECProperty propertyName="BoolProp" typeName="boolean" />
                <ECProperty propertyName="LongProp" typeName="long" />
                <ECProperty propertyName="DateTimeProp" typeName="dateTime" />
                <ECProperty propertyName="Point2dProp" typeName="point2d" />
                <ECProperty propertyName="Point3dProp" typeName="point3d" />
                <ECProperty propertyName="IntEnumProp" typeName="IntEnum" />
                <ECProperty propertyName="StrEnumProp" typeName="StrEnum" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, {
            stringProp: "hello",
            intProp: 42,
            doubleProp: 3.5,
            boolProp: true,
            longProp: 12345,
            dateTimeProp: new Date("2021-01-01T00:00:00.000Z"),
            point2dProp: { x: 1, y: 2 },
            point3dProp: { x: 1, y: 2, z: 3 },
            intEnumProp: 2,
            strEnumProp: "b",
          });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();

        const [item] = await collect(provider.getItems());
        expect(item.getValue(getPropertyFieldByName(descriptor, "StringProp"))).toBe("hello");
        expect(item.getValue(getPropertyFieldByName(descriptor, "IntProp"))).toBe(42);
        expect(item.getValue(getPropertyFieldByName(descriptor, "DoubleProp"))).toBe(3.5);
        expect(item.getValue(getPropertyFieldByName(descriptor, "BoolProp"))).toBe(true);
        expect(item.getValue(getPropertyFieldByName(descriptor, "LongProp"))).toBe(12345);
        expect(item.getValue(getPropertyFieldByName(descriptor, "DateTimeProp"))).toEqual(
          new Date("2021-01-01T00:00:00.000Z"),
        );
        expect(item.getValue(getPropertyFieldByName(descriptor, "Point2dProp"))).toEqual({ x: 1, y: 2 });
        expect(item.getValue(getPropertyFieldByName(descriptor, "Point3dProp"))).toEqual({ x: 1, y: 2, z: 3 });
        // Enumerations decode to their raw backing value.
        expect(item.getValue(getPropertyFieldByName(descriptor, "IntEnumProp"))).toBe(2);
        expect(item.getValue(getPropertyFieldByName(descriptor, "StrEnumProp"))).toBe("b");
      });

      it("decodes DateTime values to `Date` objects as UTC", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECStructClass typeName="Stamp">
                <ECProperty propertyName="At" typeName="dateTime" />
              </ECStructClass>
              <ECEntityClass typeName="A">
                <ECProperty propertyName="DateTimeProp" typeName="dateTime" />
                <ECProperty propertyName="AbsentDateProp" typeName="dateTime" />
                <ECArrayProperty propertyName="DateArrayProp" typeName="dateTime" />
                <ECStructArrayProperty propertyName="Stamps" typeName="Stamp" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="RelatedDateProp" typeName="dateTime" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const stamps = [{ ["At"]: "2023-03-03T03:03:03.003Z" }];
          const a = builder.insertInstance(schema.items.A.fullName, {
            dateTimeProp: "2021-11-08T10:18:23.317Z",
            dateArrayProp: ["2021-01-01T00:00:00.000Z", "2022-02-02T12:30:00.000Z"],
            stamps,
          });
          const b = builder.insertInstance(schema.items.B.fullName, { relatedDateProp: "2024-04-04T04:04:04.004Z" });
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id);
          return { schema };
        });

        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const getExternalValues = vi.fn(async ({ items: batch }: { items: Array<unknown> }) =>
          batch.map(() => ({ stamp: "2025-05-05T05:05:05.005" })),
        );
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: {
            imodelFieldsProviders: [
              defineIModelFieldsProvider({
                id: "provider_v1",
                async getContribution() {
                  return {
                    relatedProperties: [{ path }],
                    calculatedFields: [
                      {
                        id: "when",
                        label: "Calculated date",
                        sourceClassName: setup.schema.items.A.fullName,
                        expression: "this.DateTimeProp",
                        type: { kind: "primitive", type: "DateTime" },
                      },
                    ],
                  };
                },
              }),
            ],
            externalFieldsProviders: [
              defineExternalFieldsProvider({
                id: "ext_v1",
                fields: [{ id: "stamp", label: "External date", type: { kind: "primitive", type: "DateTime" } }],
                inputs: { date: { propertyClassName: setup.schema.items.A.fullName, propertyName: "DateTimeProp" } },
                getValues: getExternalValues,
              }),
            ],
          },
        });

        const descriptor = await provider.getContentDescriptor();
        const [item] = await collect(provider.getItems());

        const expectedDateTimeProp = new Date("2021-11-08T10:18:23.317Z");
        expect(item.getValue(getPropertyFieldByName(descriptor, "DateTimeProp"))).toEqual(expectedDateTimeProp);
        expect(item.getValue(getPropertyFieldByName(descriptor, "AbsentDateProp"))).toBeUndefined();
        expect(item.getValue(getPropertyFieldByName(descriptor, "DateArrayProp"))).toEqual([
          new Date("2021-01-01T00:00:00.000Z"),
          new Date("2022-02-02T12:30:00.000Z"),
        ]);
        expect(item.getValue(getPropertyFieldByName(descriptor, "Stamps"))).toEqual([
          { ["At"]: new Date("2023-03-03T03:03:03.003Z") },
        ]);

        const relatedField = getPropertyFieldByName(descriptor, "RelatedDateProp");
        expect(item.getValue(relatedField)).toEqual(new Date("2024-04-04T04:04:04.004Z"));
        expect(item.getRelatedInstances(relatedField)[0].getValue(relatedField)).toEqual(
          new Date("2024-04-04T04:04:04.004Z"),
        );

        expect(item.getValue(getCalculatedFieldByLabel(descriptor, "Calculated date"))).toEqual(expectedDateTimeProp);
        expect(item.getValue(getExternalFields(descriptor)[0])).toEqual(new Date("2025-05-05T05:05:05.005Z"));

        // Providers receive the same `Date` objects as item values.
        expect(getExternalValues).toHaveBeenCalledExactlyOnceWith({
          items: [{ primaryKey: item.primaryKey, inputValues: { date: expectedDateTimeProp } }],
        });
      });

      it.each([
        { externalOnly: false, scenario: "visible fields and external inputs" },
        { externalOnly: true, scenario: "external inputs only" },
      ])("decodes nested point values and navigation IDs for $scenario", async ({ externalOnly }) => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECStructClass typeName="Inner">
                <ECProperty propertyName="Point" typeName="point3d" />
                <ECProperty propertyName="X" typeName="double" />
              </ECStructClass>
              <ECStructClass typeName="Outer">
                <ECStructProperty propertyName="Nested" typeName="Inner" />
                <ECArrayProperty propertyName="Points" typeName="point2d" />
              </ECStructClass>
              <ECEntityClass typeName="A">
                <ECNavigationProperty propertyName="NavToB" relationshipName="AtoB" direction="Forward" />
                <ECArrayProperty propertyName="Points" typeName="point2d" />
                <ECStructArrayProperty propertyName="Payloads" typeName="Outer" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Label" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const b = builder.insertInstance(schema.items.B.fullName, { label: "B label" });
          const points = [
            { x: 1, y: 2 },
            { x: 3, y: 4 },
          ];
          const payloads = [{ ["Nested"]: { ["Point"]: { x: 5, y: 6, z: 7 }, ["X"]: 8 }, ["Points"]: points }];
          builder.insertInstance(schema.items.A.fullName, { "NavToB.Id": b.id, points, payloads });
          return { schema, b, points, payloads };
        });
        const getValues = vi.fn(async () => [{ checked: "yes" }]);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: {
            labelsFactory: { createSelectClause: async ({ classAlias }) => `[${classAlias}].[Label]` },
            externalFieldsProviders: [
              defineExternalFieldsProvider({
                id: "decoded_v1",
                fields: [{ id: "checked", label: "Checked", type: { kind: "primitive", type: "String" } }],
                inputs: {
                  nav: { propertyClassName: setup.schema.items.A.fullName, propertyName: "NavToB" },
                  points: { propertyClassName: setup.schema.items.A.fullName, propertyName: "Points" },
                  payloads: { propertyClassName: setup.schema.items.A.fullName, propertyName: "Payloads" },
                },
                getValues,
              }),
            ],
            descriptorTransformers: externalOnly
              ? [
                  {
                    async transform({ descriptor: mutable }) {
                      for (const field of Object.values(mutable.fields)) {
                        if (field.kind === "property") {
                          mutable.removeField(field.id);
                        }
                      }
                    },
                  },
                ]
              : [],
          },
        });
        const descriptor = await provider.getContentDescriptor();
        const [item] = await collect(provider.getItems());
        const navValue = { key: { className: setup.schema.items.B.fullName, id: setup.b.id }, label: "B label" };
        expect(getValues).toHaveBeenCalledExactlyOnceWith({
          items: [
            {
              primaryKey: item.primaryKey,
              inputValues: { nav: navValue, points: setup.points, payloads: setup.payloads },
            },
          ],
        });
        if (externalOnly) {
          expect(Object.values(descriptor.fields).every((field) => field.kind === "external")).toBe(true);
        } else {
          expect(item.getValue(getPropertyFieldByName(descriptor, "NavToB"))).toEqual(navValue);
          expect(item.getValue(getPropertyFieldByName(descriptor, "Points"))).toEqual(setup.points);
          expect(item.getValue(getPropertyFieldByName(descriptor, "Payloads"))).toEqual(setup.payloads);
        }
      });

      it("loads navigation values with their target instances' keys and labels", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Code" typeName="string" />
                <ECNavigationProperty propertyName="NavToB" relationshipName="AtoB" direction="Forward" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="Label" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="BSub">
                <BaseClass>B</BaseClass>
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          // Two target instances of different classes sharing a label, referenced twice and not at all.
          const b = builder.insertInstance(schema.items.B.fullName, { label: "shared" });
          const bSub = builder.insertInstance(schema.items.BSub.fullName, { label: "shared" });
          builder.insertInstance(schema.items.A.fullName, { code: "a1", "NavToB.Id": b.id });
          builder.insertInstance(schema.items.A.fullName, { code: "a2", "NavToB.Id": bSub.id });
          builder.insertInstance(schema.items.A.fullName, { code: "a3", "NavToB.Id": b.id });
          builder.insertInstance(schema.items.A.fullName, { code: "a4" });
          return { schema, bId: b.id, bSubId: bSub.id };
        });
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { labelsFactory: { createSelectClause: async ({ classAlias }) => `[${classAlias}].[Label]` } },
        });
        const descriptor = await provider.getContentDescriptor();
        const items = await collect(provider.getItems());
        const navField = getPropertyFieldByName(descriptor, "NavToB");
        const codeField = getPropertyFieldByName(descriptor, "Code");

        // The subclass target resolves through the polymorphic lookup, repeat references each get their
        // own value, and the missing reference stays `undefined`.
        expect(items.map((item) => ({ code: item.getValue(codeField), nav: item.getValue(navField) }))).toEqual([
          { code: "a1", nav: { key: { className: setup.schema.items.B.fullName, id: setup.bId }, label: "shared" } },
          {
            code: "a2",
            nav: { key: { className: setup.schema.items.BSub.fullName, id: setup.bSubId }, label: "shared" },
          },
          { code: "a3", nav: { key: { className: setup.schema.items.B.fullName, id: setup.bId }, label: "shared" } },
          { code: "a4", nav: undefined },
        ]);
      });

      it("loads navigation values of a related property", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A" />
              <ECEntityClass typeName="B">
                <ECNavigationProperty propertyName="NavToC" relationshipName="BtoC" direction="Forward" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="Label" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
              <ECRelationshipClass typeName="BtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="b to c" polymorphic="true">
                  <Class class="B" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="c to b" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const c = builder.insertInstance(schema.items.C.fullName, { label: "C label" });
          const a = builder.insertInstance(schema.items.A.fullName);
          const b = builder.insertInstance(schema.items.B.fullName, { "NavToC.Id": c.id });
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id);
          return { schema, cId: c.id };
        });
        const relationshipPath: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
            relationshipReverse: false,
            targetClassName: setup.schema.items.B.fullName,
          },
        ];
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: {
            labelsFactory: { createSelectClause: async ({ classAlias }) => `[${classAlias}].[Label]` },
            imodelFieldsProviders: [
              defineIModelFieldsProvider({
                id: "provider_v1",
                async getContribution() {
                  return { relatedProperties: [{ path: relationshipPath }] };
                },
              }),
            ],
          },
        });
        const descriptor = await provider.getContentDescriptor();
        const [item] = await collect(provider.getItems());

        expect(item.getValue(getPropertyFieldByName(descriptor, "NavToC"))).toEqual([
          { key: { className: setup.schema.items.C.fullName, id: setup.cId }, label: "C label" },
        ]);
      });

      it("omits null values so their fields decode to undefined", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Present" typeName="string" />
                <ECProperty propertyName="Absent" typeName="string" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { present: "value" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        const presentField = getPropertyFieldByName(descriptor, "Present");
        const absentField = getPropertyFieldByName(descriptor, "Absent");

        const [item] = await collect(provider.getItems());
        expect(item.getValue(presentField)).toBe("value");
        expect(item.getValue(absentField)).toBeUndefined();
        expect(absentField.id in item.values).toBe(false);
      });

      it("leaves fields that don't apply to an item's class undefined", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="Base" modifier="Abstract">
                <ECProperty propertyName="Shared" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="Derived1">
                <BaseClass>Base</BaseClass>
                <ECProperty propertyName="Only1" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="Derived2">
                <BaseClass>Base</BaseClass>
                <ECProperty propertyName="Only2" typeName="string" />
              </ECEntityClass>
            `,
          );
          const d1 = builder.insertInstance(schema.items.Derived1.fullName, { shared: "s1", only1: "a" });
          const d2 = builder.insertInstance(schema.items.Derived2.fullName, { shared: "s2", only2: "b" });
          return { schema, d1, d2 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.Base.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        const only1 = getPropertyFieldByName(descriptor, "Only1");
        const only2 = getPropertyFieldByName(descriptor, "Only2");

        const items = await collect(provider.getItems());
        const byId = new Map(items.map((item) => [item.primaryKey.id, item]));
        expect(byId.get(setup.d1.id)!.getValue(only1)).toBe("a");
        expect(byId.get(setup.d1.id)!.getValue(only2)).toBeUndefined();
        expect(byId.get(setup.d2.id)!.getValue(only2)).toBe("b");
        expect(byId.get(setup.d2.id)!.getValue(only1)).toBeUndefined();
      });
    });

    describe("sources", () => {
      it("returns concrete polymorphic classes in primary keys", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="Base" modifier="Abstract">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="Derived">
                <BaseClass>Base</BaseClass>
              </ECEntityClass>
            `,
          );
          const derived = builder.insertInstance(schema.items.Derived.fullName, { prop: "x" });
          return { schema, derived };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.Base.fullName }],
        });

        const items = await collect(provider.getItems());
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.derived],
        );
      });

      it("enumerates multiple sources sequentially", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { prop: "a" });
          const b = builder.insertInstance(schema.items.B.fullName, { prop: "b" });
          return { schema, a, b };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });

        const items = await collect(provider.getItems());
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a, setup.b],
        );
      });

      it("throws when configured sources overlap", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="Base" modifier="Abstract">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="Derived">
                <BaseClass>Base</BaseClass>
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.Derived.fullName, { prop: "x" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        // `Base` (polymorphic) and `Derived` both select the same instance.
        await expect(
          createProvider({
            imodelAccess,
            targets: [
              { primaryClass: setup.schema.items.Base.fullName },
              { primaryClass: setup.schema.items.Derived.fullName },
            ],
          }),
        ).rejects.toThrow(/overlap/);
      });

      it("restricts items to a target's instanceIds", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { prop: "keep" });
          builder.insertInstance(schema.items.A.fullName, { prop: "drop" });
          const a3 = builder.insertInstance(schema.items.A.fullName, { prop: "keep-too" });
          return { schema, a1, a3 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName, instanceIds: [setup.a1.id, setup.a3.id] }],
        });

        const items = await collect(provider.getItems());
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a1, setup.a3],
        );
      });
    });

    describe("calculated fields", () => {
      it.each([undefined, "asc", "desc"] as const)(
        "loads and pages source-specific calculated fields with %s sorting",
        async (direction) => {
          const nullCount = 1000;
          using setup = await buildTestECDb(async (builder, testName) => {
            const schema = await importSchema(
              testName,
              builder,
              `
                <ECEntityClass typeName="Base" modifier="Abstract" />
                <ECEntityClass typeName="A">
                  <BaseClass>Base</BaseClass>
                  <ECProperty propertyName="Score" typeName="int" />
                </ECEntityClass>
                <ECEntityClass typeName="B">
                  <BaseClass>Base</BaseClass>
                  <ECProperty propertyName="Name" typeName="string" />
                </ECEntityClass>
              `,
            );
            const a1 = builder.insertInstance(schema.items.A.fullName, { score: 3 });
            const a2 = builder.insertInstance(schema.items.A.fullName, { score: 1 });
            for (let i = 0; i < nullCount; ++i) {
              builder.insertInstance(schema.items.B.fullName, { name: `B${i}` });
            }
            return { schema, a1, a2 };
          });
          const imodelAccess = createContentIModelAccess(setup.ecdb);
          const provider = await createProvider({
            imodelAccess,
            targets: [{ primaryClass: setup.schema.items.B.fullName }, { primaryClass: setup.schema.items.A.fullName }],
            config: {
              imodelFieldsProviders: [
                defineIModelFieldsProvider({
                  id: "specific_v1",
                  async getContribution({ target }) {
                    if (target.primaryClass !== setup.schema.items.A.fullName) {
                      return undefined;
                    }
                    return {
                      calculatedFields: [
                        {
                          id: "score",
                          label: "Scaled",
                          sourceClassName: setup.schema.items.A.fullName,
                          expression: "e.Score * 2",
                          targetAlias: "e",
                          type: { kind: "primitive", type: "Integer" },
                        },
                      ],
                    };
                  },
                }),
                defineIModelFieldsProvider({
                  id: "shared_v1",
                  async getContribution() {
                    return {
                      calculatedFields: [
                        {
                          id: "constant",
                          label: "Shared",
                          sourceClassName: setup.schema.items.Base.fullName,
                          expression: "7",
                          type: { kind: "primitive", type: "Integer" },
                        },
                      ],
                    };
                  },
                }),
              ],
            },
          });
          const descriptor = await provider.getContentDescriptor();
          const specificField = getCalculatedFieldByLabel(descriptor, "Scaled");
          const sharedField = getCalculatedFieldByLabel(descriptor, "Shared");
          const items = await collect(
            provider.getItems({ sorting: direction ? [{ field: specificField, direction }] : undefined }),
          );
          expect(items).toHaveLength(nullCount + 2);
          expect(new Set(items.map((item) => item.primaryKey.id)).size).toBe(nullCount + 2);
          for (const item of items) {
            expect(item.getValue(sharedField)).toBe(7);
            const expected =
              item.primaryKey.id === setup.a1.id ? 6 : item.primaryKey.id === setup.a2.id ? 2 : undefined;
            expect(item.getValue(specificField)).toBe(expected);
          }
          const values = items.map((item) => item.getValue(specificField));
          if (direction === "asc") {
            expect(values).toEqual([...Array.from({ length: nullCount }), 2, 6]);
          } else if (direction === "desc") {
            expect(values).toEqual([6, 2, ...Array.from({ length: nullCount })]);
          }
        },
      );

      it("computes calculated field values from a provider expression", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Prop" typeName="string" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { prop: "value" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const fieldsProvider = defineIModelFieldsProvider({
          id: "calc-provider_v1",
          async getContribution() {
            return {
              calculatedFields: [
                {
                  id: "calc1",
                  label: "Exclaimed",
                  sourceClassName: setup.schema.items.A.fullName,
                  expression: `this.Prop || '!'`,
                  type: { kind: "primitive", type: "String" },
                },
              ],
            };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const calcField = getCalculatedFieldByLabel(descriptor, "Exclaimed");

        const [item] = await collect(provider.getItems());
        expect(item.getValue(calcField)).toBe("value!");
      });

      it("computes calculated field values using bindings and a custom target alias", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="FlowRate" typeName="double" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { flowRate: 2 });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const fieldsProvider = defineIModelFieldsProvider({
          id: "calc-provider_v1",
          async getContribution() {
            return {
              calculatedFields: [
                {
                  id: "flow",
                  label: "Scaled",
                  sourceClassName: setup.schema.items.A.fullName,
                  expression: "e.FlowRate * :factor",
                  targetAlias: "e",
                  bindings: { factor: { type: "double", value: 10 } },
                  type: { kind: "primitive", type: "Double" },
                },
              ],
            };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const calcField = getCalculatedFieldByLabel(descriptor, "Scaled");

        const [item] = await collect(provider.getItems());
        expect(item.getValue(calcField)).toBe(20);
      });
    });

    describe("sorting", () => {
      async function buildScoreProvider() {
        const setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { score: 3, name: "c" });
          const a2 = builder.insertInstance(schema.items.A.fullName, { score: 1, name: "a" });
          const a3 = builder.insertInstance(schema.items.A.fullName, { score: 2, name: "b" });
          return { schema, a1, a2, a3 };
        });
        return setup;
      }

      it("orders items ascending by a property field", async () => {
        using setup = await buildScoreProvider();
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] }));
        expect(items.map((item) => item.getValue(scoreField))).toEqual([1, 2, 3]);
      });

      it("orders items descending by a property field", async () => {
        using setup = await buildScoreProvider();
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "desc" }] }));
        expect(items.map((item) => item.getValue(scoreField))).toEqual([3, 2, 1]);
      });

      it("breaks ties on repeated sort values with a stable primary-key order", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { score: 5 });
          const a2 = builder.insertInstance(schema.items.A.fullName, { score: 5 });
          const a3 = builder.insertInstance(schema.items.A.fullName, { score: 5 });
          return { schema, keys: [a1, a2, a3] };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] }));
        const sortedIds = setup.keys.map((k) => k.id).sort();
        expect(items.map((item) => item.primaryKey.id)).toEqual(sortedIds);
      });

      it("orders by multiple fields in order of precedence", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Bucket" typeName="int" />
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { bucket: 1, name: "b" });
          builder.insertInstance(schema.items.A.fullName, { bucket: 1, name: "a" });
          builder.insertInstance(schema.items.A.fullName, { bucket: 2, name: "a" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        const groupField = getPropertyFieldByName(descriptor, "Bucket");
        const nameField = getPropertyFieldByName(descriptor, "Name");

        const items = await collect(
          provider.getItems({
            sorting: [
              { field: groupField, direction: "asc" },
              { field: nameField, direction: "asc" },
            ],
          }),
        );
        expect(items.map((item) => [item.getValue(groupField), item.getValue(nameField)])).toEqual([
          [1, "a"],
          [1, "b"],
          [2, "a"],
        ]);
      });

      it("orders by a calculated field", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { score: 1 });
          builder.insertInstance(schema.items.A.fullName, { score: 2 });
          builder.insertInstance(schema.items.A.fullName, { score: 3 });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const fieldsProvider = defineIModelFieldsProvider({
          id: "calc-provider_v1",
          async getContribution() {
            return {
              calculatedFields: [
                {
                  id: "neg",
                  label: "Negated",
                  sourceClassName: setup.schema.items.A.fullName,
                  expression: "this.Score * -1",
                  type: { kind: "primitive", type: "Integer" },
                },
              ],
            };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const calcField = getCalculatedFieldByLabel(descriptor, "Negated");

        const items = await collect(provider.getItems({ sorting: [{ field: calcField, direction: "asc" }] }));
        expect(items.map((item) => item.getValue(calcField))).toEqual([-3, -2, -1]);
      });

      it("orders items globally across multiple sorted sources", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { score: 1 });
          const a3 = builder.insertInstance(schema.items.A.fullName, { score: 3 });
          const b2 = builder.insertInstance(schema.items.B.fullName, { score: 2 });
          const b4 = builder.insertInstance(schema.items.B.fullName, { score: 4 });
          return { schema, a1, a3, b2, b4 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        // Both classes declare their own `Score` field; sort by both so each source contributes its key.
        const scoreFields = getPropertyFieldsByName(descriptor, "Score");

        const items = await collect(
          provider.getItems({ sorting: scoreFields.map((field) => ({ field, direction: "asc" as const })) }),
        );
        expect(items.map((item) => item.primaryKey.id)).toEqual([setup.a1.id, setup.b2.id, setup.a3.id, setup.b4.id]);
      });

      it("orders items globally across more sources than a compound SELECT allows", async () => {
        // SQLite refuses a compound SELECT with more than 500 terms, so the key stream that interleaves the
        // sources has to nest its `UNION ALL` branches into groups.
        const sourceCount = 600;
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="Base" modifier="Abstract">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              ${Array.from(
                { length: sourceCount },
                (_, i) => `
                    <ECEntityClass typeName="D${i}">
                      <BaseClass>Base</BaseClass>
                    </ECEntityClass>
                  `,
              ).join("")}
            `,
          );
          for (let i = 0; i < sourceCount; ++i) {
            builder.insertInstance(schema.items[`D${i}`].fullName, { score: sourceCount - i });
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: Array.from({ length: sourceCount }, (_, i) => ({
            primaryClass: setup.schema.items[`D${i}`].fullName,
          })),
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] }));
        expect(items.map((item) => item.getValue(scoreField))).toEqual(
          Array.from({ length: sourceCount }, (_, i) => i + 1),
        );
      });

      it("keeps values distinct for same-id instances of unrelated classes across sorted sources", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          // Unrelated classes can legitimately share an `ECInstanceId` (e.g. a `bis.Model` and its modeled
          // `bis.Element`) — force that here to exercise stitching that keys by id alone.
          const a = builder.insertInstance(schema.items.A.fullName, { ecInstanceId: "0x1", score: 1 });
          const b = builder.insertInstance(schema.items.B.fullName, { ecInstanceId: "0x1", score: 2 });
          expect(a.id).to.eq(b.id);
          return { schema, a, b };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });
        const descriptor = await provider.getContentDescriptor();
        const scoreFields = getPropertyFieldsByName(descriptor, "Score");
        const aScoreField = scoreFields.find((field) => field.propertyClassName === setup.schema.items.A.fullName)!;
        const bScoreField = scoreFields.find((field) => field.propertyClassName === setup.schema.items.B.fullName)!;

        const items = await collect(
          provider.getItems({ sorting: scoreFields.map((field) => ({ field, direction: "asc" as const })) }),
        );
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a, setup.b],
        );
        const aItem = items.find((item) => item.primaryKey.className === setup.schema.items.A.fullName)!;
        const bItem = items.find((item) => item.primaryKey.className === setup.schema.items.B.fullName)!;
        expect(aItem.getValue(aScoreField)).toBe(1);
        expect(bItem.getValue(bScoreField)).toBe(2);
      });

      it("orders items globally across multiple sorted sources past a single page", async () => {
        // Interleave two sources' scores (A even, B odd) so the two-phase key stream's page boundary
        // falls in the middle of the interleaved sequence, not at a source transition.
        const perSource = 520; // 2 * 520 = 1040 > PAGE_SIZE (1000)
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          for (let i = 0; i < perSource; ++i) {
            builder.insertInstance(schema.items.A.fullName, { score: 2 * i });
            builder.insertInstance(schema.items.B.fullName, { score: 2 * i + 1 });
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });
        const scoreFields = getPropertyFieldsByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(
          provider.getItems({ sorting: scoreFields.map((field) => ({ field, direction: "asc" as const })) }),
        );
        expect(items).toHaveLength(2 * perSource);
        expect(new Set(items.map((item) => item.primaryKey.id)).size).toBe(2 * perSource);
        const scores = items.map((item) => {
          const scoreFieldForThisItem = scoreFields.find(
            (field) => field.propertyClassName === item.primaryKey.className,
          );
          return scoreFieldForThisItem ? item.getValue(scoreFieldForThisItem) : undefined;
        });
        expect(scores).toEqual(Array.from({ length: 2 * perSource }, (_, i) => i));
      });

      it("orders items ascending by a string field, keeping null values first", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
            `,
          );
          builder.insertInstance(schema.items.A.fullName, { name: "banana" });
          builder.insertInstance(schema.items.A.fullName, { name: undefined });
          builder.insertInstance(schema.items.A.fullName, { name: "apple" });
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const nameField = getPropertyFieldByName(await provider.getContentDescriptor(), "Name");

        const items = await collect(provider.getItems({ sorting: [{ field: nameField, direction: "asc" }] }));
        expect(items.map((item) => item.getValue(nameField))).toEqual([undefined, "apple", "banana"]);
      });

      it("pages through NULL and non-NULL sort values without gaps or duplicates, ascending", async () => {
        // Nulls sort first ascending; 1000 null rows exactly fill page 1 (PAGE_SIZE), so its cursor
        // lands on a null sort value and page 2 must cross from the null block into the non-null one.
        const nullCount = 1000;
        const valuedScores = [1, 2, 3];
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          for (let i = 0; i < nullCount; ++i) {
            builder.insertInstance(schema.items.A.fullName, { score: undefined });
          }
          // Inserted out of order so the assertion below only passes if ascending sort actually reorders them.
          for (const score of [3, 1, 2]) {
            builder.insertInstance(schema.items.A.fullName, { score });
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] }));
        expect(items).toHaveLength(nullCount + valuedScores.length);
        expect(new Set(items.map((item) => item.primaryKey.id)).size).toBe(nullCount + valuedScores.length);
        const values = items.map((item) => item.getValue(scoreField));
        expect(values.slice(0, nullCount)).toEqual(Array.from({ length: nullCount }));
        expect(values.slice(nullCount)).toEqual(valuedScores);
      });

      it("pages through NULL and non-NULL sort values without gaps or duplicates, descending", async () => {
        // Nulls sort last descending; a page-1-worth of null rows means page 1 ends inside the null
        // block (cursor's sort value is null) and page 2 must continue returning nulls by id order.
        const nullCount = 1002;
        const valuedScores = [30, 20, 10]; // expected descending output order
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          // Inserted out of order so the assertion below only passes if descending sort actually reorders them.
          for (const score of [10, 30, 20]) {
            builder.insertInstance(schema.items.A.fullName, { score });
          }
          for (let i = 0; i < nullCount; ++i) {
            builder.insertInstance(schema.items.A.fullName, { score: undefined });
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "desc" }] }));
        expect(items).toHaveLength(nullCount + valuedScores.length);
        expect(new Set(items.map((item) => item.primaryKey.id)).size).toBe(nullCount + valuedScores.length);
        const values = items.map((item) => item.getValue(scoreField));
        expect(values.slice(0, valuedScores.length)).toEqual(valuedScores);
        expect(values.slice(valuedScores.length)).toEqual(Array.from({ length: nullCount }));
      });

      it("orders items by a 1:1 related property across more items than a single page holds", async () => {
        const count = 1005; // exceeds the internal PAGE_SIZE of 1000
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Seq" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          for (let i = 0; i < count; ++i) {
            const a = builder.insertInstance(schema.items.A.fullName, { seq: i });
            // Descending insertion order for B's score so ascending sort order differs from insertion order.
            const b = builder.insertInstance(schema.items.B.fullName, { score: count - i });
            builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id);
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path, cardinalityHint: "one" }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] }));
        expect(items).toHaveLength(count);
        expect(new Set(items.map((item) => item.primaryKey.id)).size).toBe(count);
        expect(items.map((item) => item.getValue(scoreField))).toEqual(Array.from({ length: count }, (_, i) => i + 1));
      });

      it("throws when sorting by a 1:many related property", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to c" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="c to a" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const c = builder.insertInstance(schema.items.C.fullName, { score: 1 });
          builder.insertRelationship(schema.items.AtoC.fullName, a.id, c.id);
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.C.fullName,
            relationshipName: setup.schema.items.AtoC.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        await expect(
          collect(provider.getItems({ sorting: [{ field: scoreField, direction: "asc" }] })),
        ).rejects.toThrow(/1:many/);
      });
    });

    describe("filtering", () => {
      it("matches missing or null values on a many-valued related path", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Description" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true"><Class class="A" /></Source>
                <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true"><Class class="B" /></Target>
              </ECRelationshipClass>
            `,
          );
          const mixed = builder.insertInstance(schema.items.A.fullName, { name: "mixed" });
          const nonNull = builder.insertInstance(schema.items.A.fullName, { name: "non-null" });
          const missing = builder.insertInstance(schema.items.A.fullName, { name: "missing" });
          for (const [source, value] of [
            [mixed, undefined],
            [mixed, "value"],
            [nonNull, "value"],
          ] as const) {
            const related = builder.insertInstance(schema.items.B.fullName, { description: value });
            builder.insertRelationship(schema.items.AtoB.fullName, source.id, related.id);
          }
          return { schema, mixed, nonNull, missing };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const field = getPropertyFieldByName(await provider.getContentDescriptor(), "Description");
        const filters = [{ field, operator: "is-null" as const }];
        const expected = [setup.mixed, setup.missing];
        expect(await provider.getSize({ filters })).toBe(expected.length);
        expectKeys(await collect(provider.getInstanceKeys({ filters })), expected);
        expectKeys(
          (await collect(provider.getItems({ filters }))).map((item) => item.primaryKey),
          expected,
        );
      });

      it("applies a value filter to restrict the returned items", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { score: 1 });
          const a2 = builder.insertInstance(schema.items.A.fullName, { score: 2 });
          const a3 = builder.insertInstance(schema.items.A.fullName, { score: 3 });
          return { schema, a1, a2, a3 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(
          provider.getItems({ filters: [{ field: scoreField, operator: "greater-than", value: 1 }] }),
        );
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a2, setup.a3],
        );
      });

      it("combines filtering with sorting", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          for (const score of [5, 1, 4, 2, 3]) {
            builder.insertInstance(schema.items.A.fullName, { score });
          }
          return { schema };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(
          provider.getItems({
            filters: [{ field: scoreField, operator: "less-than-or-equal", value: 3 }],
            sorting: [{ field: scoreField, direction: "desc" }],
          }),
        );
        expect(items.map((item) => item.getValue(scoreField))).toEqual([3, 2, 1]);
      });

      it("applies a value filter to a 1:1 related property", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a1 = builder.insertInstance(schema.items.A.fullName, { propA: "keep" });
          const b1 = builder.insertInstance(schema.items.B.fullName, { score: 5 });
          builder.insertRelationship(schema.items.AtoB.fullName, a1.id, b1.id);
          const a2 = builder.insertInstance(schema.items.A.fullName, { propA: "drop" });
          const b2 = builder.insertInstance(schema.items.B.fullName, { score: 1 });
          builder.insertRelationship(schema.items.AtoB.fullName, a2.id, b2.id);
          return { schema, a1 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path, cardinalityHint: "one" }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(
          provider.getItems({ filters: [{ field: scoreField, operator: "greater-than", value: 3 }] }),
        );
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.a1],
        );
      });

      it("applies a value filter to a 1:many related property using existential (at-least-one) semantics", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to c" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="c to a" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          // `matches` reaches one qualifying (score > 3) and one non-qualifying related instance —
          // existential semantics should still include it.
          const matches = builder.insertInstance(schema.items.A.fullName, { propA: "matches" });
          const highC = builder.insertInstance(schema.items.C.fullName, { score: 10 });
          const lowC = builder.insertInstance(schema.items.C.fullName, { score: 1 });
          builder.insertRelationship(schema.items.AtoC.fullName, matches.id, highC.id);
          builder.insertRelationship(schema.items.AtoC.fullName, matches.id, lowC.id);
          // `noMatch` reaches only non-qualifying related instances.
          const noMatch = builder.insertInstance(schema.items.A.fullName, { propA: "no-match" });
          const lowC2 = builder.insertInstance(schema.items.C.fullName, { score: 2 });
          builder.insertRelationship(schema.items.AtoC.fullName, noMatch.id, lowC2.id);
          return { schema, matches };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.C.fullName,
            relationshipName: setup.schema.items.AtoC.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const scoreField = getPropertyFieldByName(await provider.getContentDescriptor(), "Score");

        const items = await collect(
          provider.getItems({ filters: [{ field: scoreField, operator: "greater-than", value: 3 }] }),
        );
        expectKeys(
          items.map((item) => item.primaryKey),
          [setup.matches],
        );
      });
    });

    describe("paging", () => {
      // The page boundary (internal PAGE_SIZE of 1000) must not drop or repeat items, whether the items of a page come
      // from one class, several classes of one hierarchy, or unrelated classes whose instances share ids.

      // Scores descend in runs of `SCORE_RUN_LENGTH` pairs, so sorted order is the reverse of insertion order. With 520
      // pairs, ascending runs of equal scores have 300, 300, 300 and 140 items, so the first page boundary (after item
      // 1000) falls inside the last, partial run (items 900-1039). A run length of 100 would give 200-item runs that end
      // exactly at the page boundary, so no tie would cross it.
      const SCORE_RUN_LENGTH = 150;
      const scoreAt = (pairIndex: number, pairCount: number) =>
        Math.floor((pairCount - 1 - pairIndex) / SCORE_RUN_LENGTH);

      /** Inserts `perClass` instances of each of two classes deriving from `Base`, alternating, with descending scores. */
      async function buildClassHierarchyECDb(perClass: number) {
        return buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="Base" modifier="Abstract">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="Derived1">
                <BaseClass>Base</BaseClass>
              </ECEntityClass>
              <ECEntityClass typeName="Derived2">
                <BaseClass>Base</BaseClass>
              </ECEntityClass>
            `,
          );
          const keys: InstanceKey[] = [];
          for (let i = 0; i < perClass; ++i) {
            const score = scoreAt(i, perClass);
            keys.push(builder.insertInstance(schema.items.Derived1.fullName, { score }));
            keys.push(builder.insertInstance(schema.items.Derived2.fullName, { score }));
          }
          return { schema, keys };
        });
      }

      /**
       * Inserts `perClass` pairs of unrelated-class instances sharing an id, with descending scores. An extra, unpaired
       * instance with the highest score goes first, so an even page boundary falls between the two instances of a pair.
       */
      async function buildCollidingIdsECDb(perClass: number) {
        return buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Score" typeName="int" />
              </ECEntityClass>
            `,
          );
          const keys = [
            builder.insertInstance(schema.items.A.fullName, { ecInstanceId: "0x1", score: scoreAt(-1, perClass) }),
          ];
          for (let i = 0; i < perClass; ++i) {
            const ecInstanceId = `0x${(i + 2).toString(16)}`;
            const score = scoreAt(i, perClass);
            keys.push(builder.insertInstance(schema.items.A.fullName, { ecInstanceId, score }));
            keys.push(builder.insertInstance(schema.items.B.fullName, { ecInstanceId, score }));
          }
          return { schema, keys };
        });
      }

      function expectEachKeyOnce(actual: InstanceKey[], expected: InstanceKey[]) {
        expect(new Set(actual.map((key) => `${key.className}:${key.id}`)).size).toBe(actual.length);
        expectKeys(actual, expected);
      }

      /**
       * Loads keys sorted ascending by every `Score` field, twice, and checks scores never decrease and both runs return
       * the same order, so ties are broken the same way on every run.
       */
      async function loadKeysSortedByScore(provider: Awaited<ReturnType<typeof createProvider>>) {
        const scoreFields = getPropertyFieldsByName(await provider.getContentDescriptor(), "Score");
        const loadKeys = async () =>
          collect(provider.getItems({ sorting: scoreFields.map((field) => ({ field, direction: "asc" as const })) }));
        const items = await loadKeys();
        const scores = items.map((item) =>
          scoreFields.map((field) => item.getValue(field)).find((value) => value !== undefined),
        );
        expect(scores.every((score) => typeof score === "number")).toBe(true);
        expect(scores).toEqual([...(scores as number[])].sort((a, b) => a - b));
        expect(new Set(scores).size).toBeGreaterThan(1);
        const keys = items.map((item) => item.primaryKey);
        expect((await loadKeys()).map((item) => item.primaryKey)).toEqual(keys);
        return keys;
      }

      it("pages through an unsorted polymorphic source", async () => {
        using setup = await buildClassHierarchyECDb(1050);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.Base.fullName }],
        });

        const items = await collect(provider.getItems());
        expectEachKeyOnce(
          items.map((item) => item.primaryKey),
          setup.keys,
        );
      });

      it("pages through unsorted sources of unrelated classes with colliding ids", async () => {
        using setup = await buildCollidingIdsECDb(1050);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });

        const items = await collect(provider.getItems());
        expectEachKeyOnce(
          items.map((item) => item.primaryKey),
          setup.keys,
        );
      });

      it("pages through a sorted polymorphic source with equal sort values", async () => {
        using setup = await buildClassHierarchyECDb(520);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.Base.fullName }],
        });

        expectEachKeyOnce(await loadKeysSortedByScore(provider), setup.keys);
      });

      it("pages through sorted sources of one class hierarchy with equal sort values", async () => {
        using setup = await buildClassHierarchyECDb(520);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [
            { primaryClass: setup.schema.items.Derived1.fullName },
            { primaryClass: setup.schema.items.Derived2.fullName },
          ],
        });

        expectEachKeyOnce(await loadKeysSortedByScore(provider), setup.keys);
      });

      it("pages through sorted sources of unrelated classes with colliding ids and equal sort values", async () => {
        using setup = await buildCollidingIdsECDb(520);
        const provider = await createProvider({
          imodelAccess: createContentIModelAccess(setup.ecdb),
          targets: [{ primaryClass: setup.schema.items.A.fullName }, { primaryClass: setup.schema.items.B.fullName }],
        });

        expectEachKeyOnce(await loadKeysSortedByScore(provider), setup.keys);
      });
    });

    describe("related properties", () => {
      it("stitches a single-step 1:1 related property value onto the item", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="PropB" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const b = builder.insertInstance(schema.items.B.fullName, { propB: "related" });
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id);
          return { schema, a, b };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const relatedField = getPropertyFieldByName(descriptor, "PropB");

        const [item] = await collect(provider.getItems());
        expect(item.primaryKey.id).toBe(setup.a.id);
        expect(item.getValue(relatedField)).toBe("related");

        const relatedInstances = item.getRelatedInstances(relatedField);
        expect(relatedInstances).toHaveLength(1);
        expect(relatedInstances[0].key).toEqual(setup.b);
        expect(relatedInstances[0].getValue(relatedField)).toBe("related");
      });

      it("returns index-aligned array values and related-instance entries for a 1:many related property", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="PropC" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to c" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="c to a" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const c1 = builder.insertInstance(schema.items.C.fullName, { propC: "first" });
          const c2 = builder.insertInstance(schema.items.C.fullName, { propC: "second" });
          builder.insertRelationship(schema.items.AtoC.fullName, a.id, c1.id);
          builder.insertRelationship(schema.items.AtoC.fullName, a.id, c2.id);
          return { schema, a, c1, c2 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.C.fullName,
            relationshipName: setup.schema.items.AtoC.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });

        // The anchor stays one row per primary even though the primary reaches many related instances.
        const descriptor = await provider.getContentDescriptor();
        const relatedField = getPropertyFieldByName(descriptor, "PropC");
        expect(relatedField.related?.pathCardinality).toEqual("many");

        const [item] = await collect(provider.getItems());
        expect(item.primaryKey.id).toBe(setup.a.id);

        expect([...(item.getValue(relatedField) as string[])].sort()).toEqual(["first", "second"]);

        const relatedInstances = [...item.getRelatedInstances({ pathFromTarget: path })].sort((a, b) =>
          a.key.id < b.key.id ? -1 : 1,
        );
        expect(relatedInstances.map((entry) => entry.key)).toEqual([setup.c1, setup.c2]);
        expect(relatedInstances.map((entry) => entry.getValue(relatedField)).sort()).toEqual(["first", "second"]);
      });

      it("omits a property value for a primary with no related instances over a 1:many path", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="PropC" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to c" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="c to a" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          // A relation elsewhere keeps the path resolvable for descriptor building without relating `a`.
          const other = builder.insertInstance(schema.items.A.fullName, { propA: "other" });
          const c = builder.insertInstance(schema.items.C.fullName, { propC: "unrelated-to-a" });
          builder.insertRelationship(schema.items.AtoC.fullName, other.id, c.id);
          return { schema, a };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.C.fullName,
            relationshipName: setup.schema.items.AtoC.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const relatedField = getPropertyFieldByName(descriptor, "PropC");

        const items = await collect(provider.getItems());
        const item = items.find((i) => i.primaryKey.id === setup.a.id)!;
        expect(item.getValue(relatedField)).toBeUndefined();
        expect(item.getRelatedInstances({ pathFromTarget: path })).toEqual([]);
      });

      it("stitches a relationship-class property value onto the item", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="PropB" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <ECProperty propertyName="RelProp" typeName="string" />
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const b = builder.insertInstance(schema.items.B.fullName, { propB: "related" });
          const rel = builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id, { relProp: "r" });
          return { schema, a, b, rel };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path, properties: [{ stepIndex: 0, relationship: { select: "all" } }] }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const relPropField = getPropertyFieldByName(descriptor, "RelProp");

        const [item] = await collect(provider.getItems());
        // The `AtoB` target is (0..*), so `RelProp` is a 1:many-path field — an array with one element per relationship instance.
        expect(item.getValue(relPropField)).toEqual(["r"]);

        const relatedInstances = item.getRelatedInstances(relPropField);
        expect(relatedInstances).toHaveLength(1);
        expect(relatedInstances[0].relationshipKey).toEqual(setup.rel);
        expect(relatedInstances[0].key).toEqual(setup.b);
        expect(relatedInstances[0].getValue(relPropField)).toEqual("r");
      });

      it("keeps a 1:1 prefix field populated when the extending 1:many leaf has no instances", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="PropB" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="PropC" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..1)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
              <ECRelationshipClass typeName="BtoC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="b to c" polymorphic="true">
                  <Class class="B" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="c to b" polymorphic="true">
                  <Class class="C" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          // `a` has a `B` but that `B` has zero `C`s — the 1:many leaf's inner join must not blank out `PropB`.
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const b = builder.insertInstance(schema.items.B.fullName, { propB: "b" });
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b.id);
          // A relation elsewhere keeps `PropC` resolvable/discoverable for descriptor building.
          const other = builder.insertInstance(schema.items.A.fullName, { propA: "other" });
          const otherB = builder.insertInstance(schema.items.B.fullName, { propB: "other-b" });
          const c = builder.insertInstance(schema.items.C.fullName, { propC: "unrelated-to-a" });
          builder.insertRelationship(schema.items.AtoB.fullName, other.id, otherB.id);
          builder.insertRelationship(schema.items.BtoC.fullName, otherB.id, c.id);
          return { schema, a };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const pathToB: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const pathToC: NonEmptyRelationshipPath = [
          ...pathToB,
          {
            sourceClassName: setup.schema.items.B.fullName,
            targetClassName: setup.schema.items.C.fullName,
            relationshipName: setup.schema.items.BtoC.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path: pathToB }, { path: pathToC }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const propBField = getPropertyFieldByName(descriptor, "PropB");
        const propCField = getPropertyFieldByName(descriptor, "PropC");
        expect(propBField.related?.pathCardinality).toEqual("one");
        expect(propCField.related?.pathCardinality).toEqual("many");

        const items = await collect(provider.getItems());
        const item = items.find((i) => i.primaryKey.id === setup.a.id)!;
        expect(item.getValue(propBField)).toBe("b");
        expect(item.getValue(propCField)).toBeUndefined();
        expect(item.getRelatedInstances({ pathFromTarget: pathToC })).toEqual([]);
      });

      it("returns a link-table relationship-property array with one entry per relationship instance", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="PropB" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <ECProperty propertyName="Role" typeName="string" />
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const b1 = builder.insertInstance(schema.items.B.fullName, { propB: "first" });
          const b2 = builder.insertInstance(schema.items.B.fullName, { propB: "second" });
          // Two link-table relationship instances, each carrying its own `Role` value and target.
          const rel1 = builder.insertRelationship(schema.items.AtoB.fullName, a.id, b1.id, { role: "primary" });
          const rel2 = builder.insertRelationship(schema.items.AtoB.fullName, a.id, b2.id, { role: "secondary" });
          return { schema, a, b1, b2, rel1, rel2 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return { relatedProperties: [{ path, properties: [{ stepIndex: 0, relationship: { select: "all" } }] }] };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const roleField = getPropertyFieldByName(descriptor, "Role");

        const [item] = await collect(provider.getItems());
        expect([...(item.getValue(roleField) as string[])].sort()).toEqual(["primary", "secondary"]);

        const relatedInstances = [...item.getRelatedInstances({ pathFromTarget: path })].sort((x, y) =>
          x.key.id < y.key.id ? -1 : 1,
        );
        const expectedKeys = [setup.b1, setup.b2].sort((x, y) => (x.id < y.id ? -1 : 1));
        const expectedRelationshipKeys = [setup.rel1, setup.rel2].sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(relatedInstances.map((entry) => entry.key)).toEqual(expectedKeys);
        expect(relatedInstances.map((entry) => entry.relationshipKey)).toEqual(expectedRelationshipKeys);
      });

      it("keeps two same-path declarations with different step instance filters distinctly keyed", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="PropA" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Kind" typeName="int" />
                <ECProperty propertyName="PropB1" typeName="string" />
                <ECProperty propertyName="PropB2" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AtoB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { propA: "a" });
          const b1 = builder.insertInstance(schema.items.B.fullName, { kind: 1, propB1: "one", propB2: "unused-1" });
          const b2 = builder.insertInstance(schema.items.B.fullName, { kind: 2, propB1: "unused-2", propB2: "two" });
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b1.id);
          builder.insertRelationship(schema.items.AtoB.fullName, a.id, b2.id);
          return { schema, a, b1, b2 };
        });
        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const basePathStep = {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        };
        const pathKind1: NonEmptyRelationshipPath = [
          { ...basePathStep, instanceFilter: { expression: "this.Kind = 1" } },
        ];
        const pathKind2: NonEmptyRelationshipPath = [
          { ...basePathStep, instanceFilter: { expression: "this.Kind = 2" } },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "provider_v1",
          async getContribution() {
            return {
              relatedProperties: [
                {
                  path: pathKind1,
                  cardinalityHint: "one",
                  properties: [{ stepIndex: 0, target: { select: { include: ["PropB1"] } } }],
                },
                {
                  path: pathKind2,
                  cardinalityHint: "one",
                  properties: [{ stepIndex: 0, target: { select: { include: ["PropB2"] } } }],
                },
              ],
            };
          },
        });
        const config = { imodelFieldsProviders: [fieldsProvider] };
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config,
        });
        const descriptor = await provider.getContentDescriptor();
        const propB1Field = getPropertyFieldByName(descriptor, "PropB1");
        const propB2Field = getPropertyFieldByName(descriptor, "PropB2");

        const [item] = await collect(provider.getItems());
        expect(item.getValue(propB1Field)).toBe("one");
        expect(item.getValue(propB2Field)).toBe("two");

        const b1Entries = item.getRelatedInstances(propB1Field);
        const b2Entries = item.getRelatedInstances(propB2Field);
        expect(b1Entries.map((entry) => entry.key)).toEqual([setup.b1]);
        expect(b2Entries.map((entry) => entry.key)).toEqual([setup.b2]);
        expect(b1Entries[0].getValue(propB1Field)).toBe("one");
        expect(b2Entries[0].getValue(propB2Field)).toBe("two");
      });

      it("skips deferred related properties in getItems and loads them on demand via getRelatedInstancesSize and getRelatedInstances", async () => {
        using setup = await buildTestECDb(async (builder, testName) => {
          const schema = await importSchema(
            testName,
            builder,
            `
              <ECEntityClass typeName="A">
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="B">
                <ECProperty propertyName="Title" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="AToB" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="from A" polymorphic="false">
                  <Class class="A" />
                </Source>
                <Target multiplicity="(0..*)" roleLabel="to B" polymorphic="false">
                  <Class class="B" />
                </Target>
              </ECRelationshipClass>
            `,
          );
          const a = builder.insertInstance(schema.items.A.fullName, { name: "Owner" });
          const b1 = builder.insertInstance(schema.items.B.fullName, { title: "First" });
          const b2 = builder.insertInstance(schema.items.B.fullName, { title: "Second" });
          const b3 = builder.insertInstance(schema.items.B.fullName, { title: "Third" });
          builder.insertRelationship(schema.items.AToB.fullName, a.id, b1.id);
          builder.insertRelationship(schema.items.AToB.fullName, a.id, b2.id);
          builder.insertRelationship(schema.items.AToB.fullName, a.id, b3.id);
          return { schema, a, b1, b2, b3 };
        });

        const imodelAccess = createContentIModelAccess(setup.ecdb);
        const path: NonEmptyRelationshipPath = [
          {
            sourceClassName: setup.schema.items.A.fullName,
            relationshipName: setup.schema.items.AToB.fullName,
            targetClassName: setup.schema.items.B.fullName,
          },
        ];
        const fieldsProvider = defineIModelFieldsProvider({
          id: "deferred_v1",
          async getContribution() {
            return { relatedProperties: [{ path, loading: "deferred" }] };
          },
        });
        const provider = await createProvider({
          imodelAccess,
          targets: [{ primaryClass: setup.schema.items.A.fullName }],
          config: { imodelFieldsProviders: [fieldsProvider] },
        });
        const descriptor = await provider.getContentDescriptor();
        const nameField = getPropertyFieldByName(descriptor, "Name");
        const titleField = getPropertyFieldByName(descriptor, "Title");
        expect(titleField.related?.deferred).toBe(true);

        // `getItems` loads direct properties but skips deferred related properties.
        const [item] = await collect(provider.getItems());
        expect(item.getValue(nameField)).toBe("Owner");
        expect(item.getValue(titleField)).toBeUndefined();
        expect(item.getRelatedInstances(titleField)).toEqual([]);

        // On-demand count and paged loading via `ContentProvider`.
        expect(await provider.getRelatedInstancesSize({ primaryKey: setup.a, pathFromTarget: path })).toBe(3);

        const page1 = await collect(
          provider.getRelatedInstances({
            primaryKey: setup.a,
            pathFromTarget: path,
            page: { start: 0, size: 2 },
            includeLabels: true,
          }),
        );
        expect(page1).toHaveLength(2);
        expect(page1.map((entry) => entry.getValue(titleField))).toEqual(["First", "Second"]);
        expect(page1.map((entry) => entry.key)).toEqual([setup.b1, setup.b2]);
        expect(page1.every((entry) => entry.label !== undefined)).toBe(true);

        const page2 = await collect(
          provider.getRelatedInstances({ primaryKey: setup.a, pathFromTarget: path, page: { start: 2, size: 2 } }),
        );
        expect(page2).toHaveLength(1);
        expect(page2[0].key).toEqual(setup.b3);
        expect(page2[0].getValue(titleField)).toBe("Third");
      });
    });
  });
});
