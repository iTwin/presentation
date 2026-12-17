/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContentProvider, defineIModelFieldsProvider, resolveContentSources } from "@itwin/presentation-content";
import { buildTestECDb } from "../ECDbUtils.js";
import { initialize, terminate } from "../IntegrationTests.js";
import { importSchema } from "../SchemaUtils.js";
import {
  buildDescriptor,
  createContentIModelAccess,
  getPropertyFieldByName,
  getRelatedPropertyFieldByName,
  getPropertyFieldsByName,
  getPropertyFieldsByPath,
  getRelatedPropertyFields,
} from "./Utils.js";

import type { ContentConfiguration, ContentTarget, NonEmptyRelationshipPath } from "@itwin/presentation-content";
import type { EC, RelationshipPath } from "@itwin/presentation-shared";

describe("Content", () => {
  describe("Related properties", () => {
    beforeAll(async () => {
      await initialize();
    });

    afterAll(async () => {
      await terminate();
    });

    it("adds a single-step related property field", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Target>
            </ECRelationshipClass>
          `,
        );
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const related = getRelatedPropertyFields(descriptor);
      const propB = related.find((f) => f.propertyName === "PropB");
      expect(propB).toBeDefined();
      expect(propB!.propertyClassName).toBe(setup.schema.items.B.fullName);
      expect(propB!.related.pathFromTarget).toEqual(path);
      expect(propB!.valueClassNames).toEqual([setup.schema.items.B.fullName]);
      expect(propB!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("adds multi-step related property fields", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        const c = builder.insertInstance(s.items.C.fullName, { propC: "c" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        builder.insertRelationship(s.items.BtoC.fullName, b.id, c.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
        {
          sourceClassName: setup.schema.items.B.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BtoC.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propC = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "PropC");
      expect(propC).toBeDefined();
      expect(propC!.related.pathFromTarget).toEqual(path);
      expect(propC!.propertyClassName).toBe(setup.schema.items.C.fullName);
      expect(propC!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("loads only the properties opted in by a step spec", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECProperty propertyName="Keep" typeName="string" />
              <ECProperty propertyName="Drop" typeName="string" />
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { keep: "k", drop: "d" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const declaration = {
        path: [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ] satisfies NonEmptyRelationshipPath,
        properties: [{ stepIndex: 0, target: { select: { include: ["Keep"] } } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const keepField = getPropertyFieldByName(descriptor, "Keep");
      expect(keepField.related?.pathFromTarget).toEqual(declaration.path);
      expect(keepField.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(getPropertyFieldsByName(descriptor, "Drop")).toHaveLength(0);
    });

    it("loads relationship-class properties", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id, { relProp: "r" });
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const declaration = {
        path: [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ] satisfies NonEmptyRelationshipPath,
        properties: [{ stepIndex: 0, relationship: { select: "all" as const } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const relProp = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "RelProp");
      expect(relProp).toBeDefined();
      expect(relProp!.propertyClassName).toBe(setup.schema.items.AtoB.fullName);
      expect(relProp!.related.pathFromTarget).toEqual(declaration.path);
      expect(relProp!.valueClassNames).toEqual([setup.schema.items.AtoB.fullName]);
      expect(relProp!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("loads no target properties with per-step select none", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECProperty propertyName="DropA" typeName="string" />
              <ECProperty propertyName="DropB" typeName="string" />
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { dropA: "da", dropB: "db" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const declaration = {
        path: [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ] satisfies NonEmptyRelationshipPath,
        properties: [{ stepIndex: 0, target: { select: "none" as const } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(getPropertyFieldsByName(descriptor, "DropA")).toHaveLength(0);
      expect(getPropertyFieldsByName(descriptor, "DropB")).toHaveLength(0);
    });

    it("excludes named properties with per-step select exclude", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECProperty propertyName="Keep" typeName="string" />
              <ECProperty propertyName="Drop" typeName="string" />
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { keep: "k", drop: "d" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const declaration = {
        path: [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ] satisfies NonEmptyRelationshipPath,
        properties: [{ stepIndex: 0, target: { select: { exclude: ["Drop"] } } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const keepField = getPropertyFieldByName(descriptor, "Keep");
      expect(keepField.related?.pathFromTarget).toEqual(declaration.path);
      expect(keepField.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(getPropertyFieldsByName(descriptor, "Drop")).toHaveLength(0);
    });

    it("produces no related field for a related class with no instances", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Target>
            </ECRelationshipClass>
          `,
        );
        builder.insertInstance(s.items.A.fullName, { propA: "a" });
        builder.insertInstance(s.items.B.fullName, { propB: "b" });
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      expect(getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "PropB")).toBeUndefined();
    });

    it("creates related fields for multiple concrete relationship paths", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Target>
            </ECRelationshipClass>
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        const c = builder.insertInstance(s.items.C.fullName, { propC: "c" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        builder.insertRelationship(s.items.AtoC.fullName, a.id, c.id);
        return { schema: s };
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
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.AtoC.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path: pathToB }, { path: pathToC }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const related = getRelatedPropertyFields(descriptor);
      const propB = related.find((f) => f.propertyName === "PropB");
      const propC = related.find((f) => f.propertyName === "PropC");
      expect(propB?.related.pathFromTarget).toEqual(pathToB);
      expect(propC?.related.pathFromTarget).toEqual(pathToC);
      expect(propB?.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(propC?.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("adds a related property field reached by traversing a relationship backwards", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECProperty propertyName="PropB" typeName="string" />
            </ECEntityClass>
            <ECRelationshipClass typeName="BtoA" strength="referencing" modifier="None">
              <Source multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Source>
              <Target multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                <Class class="A" />
              </Target>
            </ECRelationshipClass>
          `,
        );
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.BtoA.fullName, b.id, a.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      // The `BtoA` relationship points from `B` to `A`, so to load `B`'s properties for `A` content we
      // traverse it backwards: the step starts at `A`, reaches `B`, and sets `relationshipReverse`.
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.BtoA.fullName,
          relationshipReverse: true,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propB = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "PropB");
      expect(propB).toBeDefined();
      expect(propB!.propertyClassName).toBe(setup.schema.items.B.fullName);
      expect(propB!.related.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.BtoA.fullName,
          relationshipReverse: true,
        },
      ]);
      expect(propB!.valueClassNames).toEqual([setup.schema.items.B.fullName]);
      expect(propB!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("discovers all derived target classes and creates a field per concrete subclass", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECCustomAttributes>
                <ClassMap xmlns="ECDbMap.02.00.01">
                  <MapStrategy>TablePerHierarchy</MapStrategy>
                </ClassMap>
              </ECCustomAttributes>
              <ECProperty propertyName="SharedProp" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B1">
              <BaseClass>B</BaseClass>
              <ECProperty propertyName="Prop1" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B2">
              <BaseClass>B</BaseClass>
              <ECProperty propertyName="Prop2" typeName="string" />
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b1 = builder.insertInstance(s.items.B1.fullName, { sharedProp: "s1", prop1: "p1" });
        const b2 = builder.insertInstance(s.items.B2.fullName, { sharedProp: "s2", prop2: "p2" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b1.id);
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b2.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      // The path targets the *base* class `B`; resolution should discover the concrete `B1`/`B2`
      // subclasses present in the data.
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      // The single declaration resolves to one concrete path per discovered subclass.
      expect(descriptor.sources).toHaveLength(1);
      const resolvedDeclarations = descriptor.sources[0].resolvedDeclarations;
      expect(resolvedDeclarations).toHaveLength(1);
      const resolvedPaths = resolvedDeclarations[0].paths.map((p) => p.path);
      expect(resolvedPaths).toHaveLength(2);
      expect(resolvedPaths).toEqual([
        [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B1.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ],
        [
          {
            sourceClassName: setup.schema.items.A.fullName,
            targetClassName: setup.schema.items.B2.fullName,
            relationshipName: setup.schema.items.AtoB.fullName,
          },
        ],
      ]);

      // The base-declared `SharedProp` yields a separate field per concrete subclass, each carrying the
      // concrete path to its subclass.
      const sharedFields = getPropertyFieldsByName(descriptor, "SharedProp");
      expect(sharedFields).toHaveLength(2);
      expect(sharedFields[0].valueClassNames).toEqual([setup.schema.items.B1.fullName]);
      expect(sharedFields[1].valueClassNames).toEqual([setup.schema.items.B2.fullName]);
      expect(sharedFields[0].primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(sharedFields[1].primaryClassNames).toEqual([setup.schema.items.A.fullName]);

      expect(sharedFields[0].related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B1.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);
      expect(sharedFields[1].related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B2.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);

      // Subclass-specific properties are discovered on their respective concrete classes.
      const prop1Field = getPropertyFieldByName(descriptor, "Prop1");
      expect(prop1Field.valueClassNames).toEqual([setup.schema.items.B1.fullName]);
      expect(prop1Field.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(prop1Field.related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B1.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);

      const prop2Field = getPropertyFieldByName(descriptor, "Prop2");
      expect(prop2Field.valueClassNames).toEqual([setup.schema.items.B2.fullName]);
      expect(prop2Field.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(prop2Field.related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B2.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);
    });

    it("resolves a base relationship in the declared path to the concrete derived relationship", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECProperty propertyName="PropA" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECProperty propertyName="PropB" typeName="string" />
            </ECEntityClass>
            <ECRelationshipClass typeName="A_B" strength="referencing" modifier="None">
              <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                <Class class="A" />
              </Source>
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Target>
            </ECRelationshipClass>
            <ECRelationshipClass typeName="A_B_Derived" strength="referencing" modifier="None">
              <BaseClass>A_B</BaseClass>
              <Source multiplicity="(0..*)" roleLabel="a to b" polymorphic="true">
                <Class class="A" />
              </Source>
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
                <Class class="B" />
              </Target>
            </ECRelationshipClass>
          `,
        );
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        // The data uses the *derived* relationship class.
        builder.insertRelationship(s.items.A_B_Derived.fullName, a.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.A_B.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propB = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "PropB");
      expect(propB?.propertyClassName).toBe(setup.schema.items.B.fullName);
      expect(propB?.related.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.A_B_Derived.fullName,
        },
      ]);
      expect(propB?.valueClassNames).toEqual([setup.schema.items.B.fullName]);
      expect(propB?.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
    });

    it("resolves a polymorphic middle step to each concrete intermediate class", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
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
            <ECEntityClass typeName="B1">
              <BaseClass>B</BaseClass>
            </ECEntityClass>
            <ECEntityClass typeName="B2">
              <BaseClass>B</BaseClass>
            </ECEntityClass>
            <ECEntityClass typeName="C">
              <ECProperty propertyName="PropC" typeName="string" />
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
              <Target multiplicity="(0..*)" roleLabel="c to b" polymorphic="true">
                <Class class="C" />
              </Target>
            </ECRelationshipClass>
          `,
        );
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b1 = builder.insertInstance(s.items.B1.fullName, { propB: "b1" });
        const b2 = builder.insertInstance(s.items.B2.fullName, { propB: "b2" });
        const c = builder.insertInstance(s.items.C.fullName, { propC: "c" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b1.id);
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b2.id);
        builder.insertRelationship(s.items.BtoC.fullName, b1.id, c.id);
        builder.insertRelationship(s.items.BtoC.fullName, b2.id, c.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      // Two-step path whose middle step targets the *base* class `B`.
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
        {
          sourceClassName: setup.schema.items.B.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BtoC.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      // The polymorphic middle step resolves to `B1` and `B2`, producing a `PropC` field per concrete
      // intermediate class, each carrying its full concrete two-step path.
      const propCFields = getPropertyFieldsByName(descriptor, "PropC");
      expect(propCFields).toHaveLength(2);
      expect(propCFields[0].valueClassNames).toEqual([setup.schema.items.C.fullName]);
      expect(propCFields[1].valueClassNames).toEqual([setup.schema.items.C.fullName]);
      expect(propCFields[0].primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(propCFields[1].primaryClassNames).toEqual([setup.schema.items.A.fullName]);

      expect(propCFields[0].related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B1.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
        {
          sourceClassName: setup.schema.items.B1.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BtoC.fullName,
        },
      ]);
      expect(propCFields[1].related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B2.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
        {
          sourceClassName: setup.schema.items.B2.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BtoC.fullName,
        },
      ]);
    });

    it("keeps separate fields for different-length paths sharing a first step", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <Target multiplicity="(0..*)" roleLabel="b to a" polymorphic="true">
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        const c = builder.insertInstance(s.items.C.fullName, { propC: "c" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id);
        builder.insertRelationship(s.items.BtoC.fullName, b.id, c.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const shortPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const longPath: NonEmptyRelationshipPath = [
        ...shortPath,
        {
          sourceClassName: setup.schema.items.B.fullName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BtoC.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          // Two declarations that share their first step but differ in length.
          return { relatedProperties: [{ path: shortPath }, { path: longPath }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propBFields = getPropertyFieldsByPath(descriptor, shortPath);
      expect(propBFields).toHaveLength(1);
      expect(propBFields[0].propertyName).toBe("PropB");
      expect(propBFields[0].related.pathFromTarget).toEqual(shortPath);
      expect(propBFields[0].primaryClassNames).toEqual([setup.schema.items.A.fullName]);

      const propCFields = getPropertyFieldsByPath(descriptor, longPath);
      expect(propCFields).toHaveLength(1);
      expect(propCFields[0].propertyName).toBe("PropC");
      expect(propCFields[0].related.pathFromTarget).toEqual(longPath);
      expect(propCFields[0].primaryClassNames).toEqual([setup.schema.items.A.fullName]);

      expect(propBFields[0].id).not.toBe(propCFields[0].id);
    });

    it("loads both target and relationship-class properties for a step", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id, { relProp: "r" });
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const expectedPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const declaration = {
        path: expectedPath,
        properties: [{ stepIndex: 0, target: { select: "all" as const }, relationship: { select: "all" as const } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propB = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "PropB");
      expect(propB).toBeDefined();
      expect(propB!.propertyClassName).toBe(setup.schema.items.B.fullName);
      expect(propB!.valueClassNames).toEqual([setup.schema.items.B.fullName]);
      expect(propB!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(propB!.related.pathFromTarget).toEqual(expectedPath);

      const relProp = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "RelProp");
      expect(relProp).toBeDefined();
      expect(relProp!.propertyClassName).toBe(setup.schema.items.AtoB.fullName);
      expect(relProp!.valueClassNames).toEqual([setup.schema.items.AtoB.fullName]);
      expect(relProp!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      expect(relProp!.related.pathFromTarget).toEqual(expectedPath);

      expect(propB!.id).not.toBe(relProp!.id);
    });

    it("loads only relationship-class properties when the target selects none", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
        const a = builder.insertInstance(s.items.A.fullName, { propA: "a" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.AtoB.fullName, a.id, b.id, { relProp: "r" });
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const expectedPath: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const declaration = {
        path: expectedPath,
        properties: [{ stepIndex: 0, target: { select: "none" as const }, relationship: { select: "all" as const } }],
      };
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [declaration] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const relProp = getRelatedPropertyFields(descriptor).find((f) => f.propertyName === "RelProp");
      expect(relProp).toBeDefined();
      expect(relProp!.propertyClassName).toBe(setup.schema.items.AtoB.fullName);
      expect(relProp!.related.pathFromTarget).toEqual(expectedPath);
      expect(relProp!.primaryClassNames).toEqual([setup.schema.items.A.fullName]);
      // The target class contributes no fields.
      expect(getPropertyFieldsByName(descriptor, "PropB")).toHaveLength(0);
    });

    it("loads related properties from target reached by multiple sources", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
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
              <ECProperty propertyName="PropB" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="A1">
              <BaseClass>A</BaseClass>
            </ECEntityClass>
            <ECEntityClass typeName="A2">
              <BaseClass>A</BaseClass>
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
        const a1 = builder.insertInstance(s.items.A1.fullName, { propA: "a1" });
        const a2 = builder.insertInstance(s.items.A2.fullName, { propA: "a2" });
        const b = builder.insertInstance(s.items.B.fullName, { propB: "b" });
        builder.insertRelationship(s.items.AtoB.fullName, a1.id, b.id);
        builder.insertRelationship(s.items.AtoB.fullName, a2.id, b.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propBFields = getPropertyFieldByName(descriptor, "PropB");
      expect(propBFields.valueClassNames).toEqual([setup.schema.items.B.fullName]);
      expect(propBFields.primaryClassNames).toEqual([setup.schema.items.A1.fullName, setup.schema.items.A2.fullName]);
      expect(propBFields.related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);
    });

    it("creates separate fields for concrete related classes reached by different concrete sources", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="A">
              <ECCustomAttributes>
                <ClassMap xmlns="ECDbMap.02.00.01">
                  <MapStrategy>TablePerHierarchy</MapStrategy>
                </ClassMap>
              </ECCustomAttributes>
            </ECEntityClass>
            <ECEntityClass typeName="A1">
              <BaseClass>A</BaseClass>
              <ECProperty propertyName="PropA1" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="A2">
              <BaseClass>A</BaseClass>
              <ECProperty propertyName="PropA2" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B">
              <ECCustomAttributes>
                <ClassMap xmlns="ECDbMap.02.00.01">
                  <MapStrategy>TablePerHierarchy</MapStrategy>
                </ClassMap>
              </ECCustomAttributes>
            </ECEntityClass>
            <ECEntityClass typeName="B1">
              <BaseClass>B</BaseClass>
              <ECProperty propertyName="PropB1" typeName="string" />
            </ECEntityClass>
            <ECEntityClass typeName="B2">
              <BaseClass>B</BaseClass>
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
        const a1 = builder.insertInstance(s.items.A1.fullName, { propA1: "a1" });
        const a2 = builder.insertInstance(s.items.A2.fullName, { propA2: "a2" });
        const b1 = builder.insertInstance(s.items.B1.fullName, { propB1: "b1" });
        const b2 = builder.insertInstance(s.items.B2.fullName, { propB2: "b2" });
        builder.insertRelationship(s.items.AtoB.fullName, a1.id, b1.id);
        builder.insertRelationship(s.items.AtoB.fullName, a2.id, b2.id);
        return { schema: s };
      });
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ];
      const provider = defineIModelFieldsProvider({
        id: "provider_v1",
        async getContribution() {
          return { relatedProperties: [{ path }] };
        },
      });
      const descriptor = await buildDescriptor({
        imodelAccess,
        targets: [{ primaryClass: setup.schema.items.A.fullName }],
        config: { imodelFieldsProviders: [provider] },
      });

      const propB1Fields = getPropertyFieldByName(descriptor, "PropB1");
      expect(propB1Fields.valueClassNames).toEqual([setup.schema.items.B1.fullName]);
      expect(propB1Fields.primaryClassNames).toEqual([setup.schema.items.A1.fullName]);
      expect(propB1Fields.related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B1.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);

      const propB2Fields = getPropertyFieldByName(descriptor, "PropB2");
      expect(propB2Fields.valueClassNames).toEqual([setup.schema.items.B2.fullName]);
      expect(propB2Fields.primaryClassNames).toEqual([setup.schema.items.A2.fullName]);
      expect(propB2Fields.related?.pathFromTarget).toEqual([
        {
          sourceClassName: setup.schema.items.A.fullName,
          targetClassName: setup.schema.items.B2.fullName,
          relationshipName: setup.schema.items.AtoB.fullName,
        },
      ]);
    });

    describe("reached from different primary classes", () => {
      let setup: Awaited<ReturnType<typeof createSetup>>;
      let imodelAccess: ReturnType<typeof createContentIModelAccess>;

      beforeAll(async () => {
        setup = await createSetup();
        imodelAccess = createContentIModelAccess(setup.ecdb);
        return () => setup[Symbol.dispose]();
      });

      /**
       * `A1`, `A2` and `A3` derive from `Base`, which relates to `C`. Every `A*` instance reaches its own
       * `C` instance.
       */
      async function createSetup() {
        return buildTestECDb(
          "Content Related properties reached from different primary classes",
          async (builder, testName) => {
            const s = await importSchema(
              testName,
              builder,
              `
              <ECEntityClass typeName="Base">
                <ECCustomAttributes>
                  <ClassMap xmlns="ECDbMap.02.00.01">
                    <MapStrategy>TablePerHierarchy</MapStrategy>
                  </ClassMap>
                </ECCustomAttributes>
                <ECProperty propertyName="Name" typeName="string" />
              </ECEntityClass>
              <ECEntityClass typeName="A1"><BaseClass>Base</BaseClass></ECEntityClass>
              <ECEntityClass typeName="A2"><BaseClass>Base</BaseClass></ECEntityClass>
              <ECEntityClass typeName="A3"><BaseClass>Base</BaseClass></ECEntityClass>
              <ECEntityClass typeName="C">
                <ECProperty propertyName="PropC" typeName="string" />
              </ECEntityClass>
              <ECRelationshipClass typeName="BaseToC" strength="referencing" modifier="None">
                <Source multiplicity="(0..*)" roleLabel="to" polymorphic="true"><Class class="Base" /></Source>
                <Target multiplicity="(0..*)" roleLabel="from" polymorphic="true"><Class class="C" /></Target>
              </ECRelationshipClass>
            `,
            );
            const instances = Object.fromEntries(
              (["A1", "A2", "A3"] as const).map((className) => {
                const suffix = className.toLowerCase();
                const a = builder.insertInstance(s.items[className].fullName, { name: suffix });
                const c = builder.insertInstance(s.items.C.fullName, { propC: `c-${suffix}` });
                builder.insertRelationship(s.items.BaseToC.fullName, a.id, c.id);
                return [className, a];
              }),
            ) as Record<"A1" | "A2" | "A3", { className: string; id: string }>;
            return { schema: s, instances };
          },
        );
      }

      function createStep(sourceClassName: EC.FullClassNameDotNotation): RelationshipPath[number] {
        return {
          sourceClassName,
          targetClassName: setup.schema.items.C.fullName,
          relationshipName: setup.schema.items.BaseToC.fullName,
        };
      }

      /** Loads the values of every `PropC` field, keyed by the field's first-step source class. */
      async function loadValuesBySourceClass(props: { targets: ContentTarget[]; config: ContentConfiguration }) {
        const sources = await resolveContentSources({ imodelAccess, ...props });
        const provider = createContentProvider({ imodelAccess, sources, config: props.config });
        const fields = getRelatedPropertyFields(await provider.getContentDescriptor()).filter(
          (field) => field.propertyName === "PropC",
        );
        const items = await collect(provider.getItems());
        return Object.fromEntries(
          fields.map((field) => [
            field.related.pathFromTarget[0].sourceClassName,
            Object.fromEntries(
              items.map((item) => [item.primaryKey.id, item.getRelatedInstances(field).at(0)?.getValue(field)]),
            ),
          ]),
        );
      }

      it("creates one field for a property reached from different targets", async () => {
        const { schema, instances } = setup;
        // Like built-in providers, the declaration starts at each target's own class.
        const config: ContentConfiguration = {
          imodelFieldsProviders: [
            defineIModelFieldsProvider({
              id: "provider_v1",
              async getContribution({ target }) {
                return { relatedProperties: [{ path: [createStep(target.primaryClass)], cardinalityHint: "one" }] };
              },
            }),
          ],
        };
        const sources = await resolveContentSources({
          imodelAccess,
          targets: [{ primaryClass: schema.items.A1.fullName }, { primaryClass: schema.items.A2.fullName }],
          config,
        });
        const provider = createContentProvider({ imodelAccess, sources, config });

        const field = getRelatedPropertyFieldByName(await provider.getContentDescriptor(), "PropC");
        const items = await collect(provider.getItems());

        expect(field.primaryClassNames).toEqual([schema.items.A1.fullName, schema.items.A2.fullName]);
        expect(field.related.pathFromTarget).toEqual([createStep(schema.items.Base.fullName)]);
        const values = items.map((item) => [
          item.primaryKey.id,
          item.getRelatedInstances(field).map((entry) => entry.getValue(field)),
        ]);
        expect(Object.fromEntries(values)).toEqual({ [instances.A1.id]: ["c-a1"], [instances.A2.id]: ["c-a2"] });
      });

      it("keeps a separate field for a property declared for a subclass of the target's class", async () => {
        const { schema, instances } = setup;
        const config: ContentConfiguration = {
          imodelFieldsProviders: [schema.items.Base.fullName, schema.items.A1.fullName].map((sourceClassName, index) =>
            defineIModelFieldsProvider({
              id: `provider_${index}_v1`,
              async getContribution() {
                return { relatedProperties: [{ path: [createStep(sourceClassName)], cardinalityHint: "one" }] };
              },
            }),
          ),
        };

        const valuesBySourceClass = await loadValuesBySourceClass({
          targets: [{ primaryClass: schema.items.Base.fullName }],
          config,
        });

        // The declaration on `A1` applies to `A1` instances only, so it stays a separate field.
        expect(valuesBySourceClass).toEqual({
          [schema.items.Base.fullName]: {
            [instances.A1.id]: "c-a1",
            [instances.A2.id]: "c-a2",
            [instances.A3.id]: "c-a3",
          },
          [schema.items.A1.fullName]: {
            [instances.A1.id]: "c-a1",
            [instances.A2.id]: undefined,
            [instances.A3.id]: undefined,
          },
        });
      });
    });

    it("restricts a property declared for a subclass of the target's class to its instances when the relationship is constrained to a mixin", async () => {
      using setup = await buildTestECDb(async (builder, testName) => {
        const s = await importSchema(
          testName,
          builder,
          `
            <ECEntityClass typeName="Base">
              <ECCustomAttributes>
                <ClassMap xmlns="ECDbMap.02.00.01">
                  <MapStrategy>TablePerHierarchy</MapStrategy>
                </ClassMap>
              </ECCustomAttributes>
            </ECEntityClass>
            <ECEntityClass typeName="IMix" modifier="Abstract">
              <ECCustomAttributes>
                <IsMixin xmlns="CoreCustomAttributes.01.00.04">
                  <AppliesToEntityClass>Base</AppliesToEntityClass>
                </IsMixin>
              </ECCustomAttributes>
            </ECEntityClass>
            <ECEntityClass typeName="A1"><BaseClass>Base</BaseClass></ECEntityClass>
            <ECEntityClass typeName="A11">
              <BaseClass>A1</BaseClass>
              <BaseClass>IMix</BaseClass>
            </ECEntityClass>
            <ECEntityClass typeName="A2">
              <BaseClass>Base</BaseClass>
              <BaseClass>IMix</BaseClass>
            </ECEntityClass>
            <ECEntityClass typeName="C">
              <ECProperty propertyName="PropC" typeName="string" />
            </ECEntityClass>
            <ECRelationshipClass typeName="MixToC" strength="referencing" modifier="None">
              <Source multiplicity="(0..*)" roleLabel="to" polymorphic="true"><Class class="IMix" /></Source>
              <Target multiplicity="(0..*)" roleLabel="from" polymorphic="true"><Class class="C" /></Target>
            </ECRelationshipClass>
          `,
        );
        const insert = (className: "A11" | "A2") => {
          const a = builder.insertInstance(s.items[className].fullName);
          const c = builder.insertInstance(s.items.C.fullName, { propC: `c-${className.toLowerCase()}` });
          builder.insertRelationship(s.items.MixToC.fullName, a.id, c.id);
          return a;
        };
        return { schema: s, a11: insert("A11"), a2: insert("A2") };
      });
      const { schema, a11, a2 } = setup;
      const imodelAccess = createContentIModelAccess(setup.ecdb);
      // `A1` doesn't implement the mixin, but its subclass `A11` does.
      const path: NonEmptyRelationshipPath = [
        {
          sourceClassName: schema.items.A1.fullName,
          targetClassName: schema.items.C.fullName,
          relationshipName: schema.items.MixToC.fullName,
        },
      ];
      const config: ContentConfiguration = {
        imodelFieldsProviders: [
          defineIModelFieldsProvider({
            id: "provider_v1",
            async getContribution() {
              return { relatedProperties: [{ path, cardinalityHint: "one" }] };
            },
          }),
        ],
      };
      const sources = await resolveContentSources({
        imodelAccess,
        targets: [{ primaryClass: schema.items.Base.fullName }],
        config,
      });
      const provider = createContentProvider({ imodelAccess, sources, config });

      const field = getRelatedPropertyFieldByName(await provider.getContentDescriptor(), "PropC");
      const items = await collect(provider.getItems());

      expect(field.related.pathFromTarget).toEqual(path);
      // `A2` implements the mixin too, but the declaration is for `A1` instances only.
      const values = items.map((item) => [item.primaryKey.id, item.getRelatedInstances(field).at(0)?.getValue(field)]);
      expect(Object.fromEntries(values)).toEqual({ [a11.id]: "c-a11", [a2.id]: undefined });
    });
  });
});
