/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { collect } from "presentation-test-utilities";
import { describe, expect, it, vi } from "vitest";
import { createContentProvider, resolveContentSources } from "../../content/Content.js";
import * as BuildContentDefinition from "../../content/definition-building/BuildContentDefinition.js";
import { createEntityClass, createPrimitiveProperty, createSchemaAccess } from "./MetadataStubs.js";

import type { EC, ECSqlQueryExecutor } from "@itwin/presentation-shared";
import type { ContentSource, NonEmptyRelationshipPath } from "../../content/ContentTarget.js";
import type { PropertyField } from "../../content/model/Field.js";

const imodelAccess = { ...createSchemaAccess([createEntityClass({ fullName: "Schema.A" })]) } as ReturnType<
  typeof createSchemaAccess
> &
  ECSqlQueryExecutor;

function createSource(primaryClass: ContentSource["target"]["primaryClass"]): ContentSource {
  return {
    target: { primaryClass },
    resolvedPrimaryClasses: [primaryClass],
    resolvedDeclarations: [],
    resolvedExternalInputs: [],
  };
}

function createSizeIModelAccess(props: { schemaClasses?: EC.Class[]; counts: Array<number | undefined> }) {
  const counts = [...props.counts];
  const createQueryReader = vi.fn(() =>
    (async function* () {
      const count = counts.shift();
      if (count !== undefined) {
        yield { 0: count };
      }
    })(),
  );
  return {
    ...createSchemaAccess(props.schemaClasses ?? [createEntityClass({ fullName: "Schema.A" })]),
    createQueryReader,
  };
}

function createInstanceKeysIModelAccess(props: {
  schemaClasses?: EC.Class[];
  keyBatches: Array<Array<{ id: string; className: string }>>;
}) {
  const keyBatches = props.keyBatches.map((batch) => [...batch]);
  const createQueryReader = vi.fn(() => {
    const sourceKeys = keyBatches.shift() ?? [];
    return (async function* () {
      for (const key of sourceKeys) {
        yield { 0: key.id, 1: key.className };
      }
    })();
  });
  return {
    ...createSchemaAccess(props.schemaClasses ?? [createEntityClass({ fullName: "Schema.A" })]),
    createQueryReader,
  };
}

describe("createContentProvider", () => {
  describe("getContentDescriptor", () => {
    it("builds the descriptor from the configured sources", async () => {
      const sources = [createSource("Schema.A")];
      const provider = createContentProvider({ imodelAccess, sources });
      const descriptor = await provider.getContentDescriptor();
      expect(descriptor.sources).to.equal(sources);
    });

    it("builds the content definition lazily and reuses it across descriptor calls", async () => {
      const buildDefinitionSpy = vi.spyOn(BuildContentDefinition, "buildContentDefinition");
      const provider = createContentProvider({ imodelAccess, sources: [createSource("Schema.A")] });
      expect(buildDefinitionSpy).not.toHaveBeenCalled();
      const first = await provider.getContentDescriptor();
      const second = await provider.getContentDescriptor();
      expect(buildDefinitionSpy).toHaveBeenCalledOnce();
      expect(first).to.equal(second);
    });

    it("includes subclass fields for a provider-free polymorphic target", async () => {
      const derivedClasses: EC.Class[] = [];
      const element = createEntityClass({ fullName: "Schema.Element", derivedClasses });
      const pump = createEntityClass({
        fullName: "Schema.Pump",
        baseClass: element,
        properties: [createPrimitiveProperty({ name: "FlowRate", declaringClass: "Schema.Pump" })],
      });
      derivedClasses.push(pump);
      const polymorphicIModelAccess = {
        ...createSchemaAccess([element, pump]),
        createQueryReader: () =>
          (async function* () {
            yield { 0: "Schema.Pump" };
          })(),
      };

      const sources = await resolveContentSources({
        imodelAccess: polymorphicIModelAccess,
        targets: [{ primaryClass: element.fullName }],
      });
      const descriptor = await createContentProvider({
        imodelAccess: polymorphicIModelAccess,
        sources,
      }).getContentDescriptor();

      expect(sources[0].resolvedPrimaryClasses).to.deep.equal(["Schema.Pump"]);
      expect((descriptor.fields["Schema.Pump.FlowRate"] as PropertyField).valueClassNames).to.deep.equal([
        "Schema.Pump",
      ]);
    });
  });

  describe("getSize", () => {
    it("counts a source without building its descriptor", async () => {
      const sizeIModelAccess = createSizeIModelAccess({ counts: [3] });
      const provider = createContentProvider({ imodelAccess: sizeIModelAccess, sources: [createSource("Schema.A")] });

      await expect(provider.getSize()).resolves.to.equal(3);
      expect(sizeIModelAccess.createQueryReader).toHaveBeenCalledOnce();
      expect(sizeIModelAccess.createQueryReader).toHaveBeenCalledWith(
        { ecsql: "SELECT COUNT(*) FROM [Schema].[A] [this]", bindings: undefined },
        { rowFormat: "Indexes" },
      );
    });

    it("includes value filters in a count query", async () => {
      const length: PropertyField = {
        category: { type: "target" },
        kind: "property",
        id: "Schema.A.Length",
        label: "Length",
        type: { kind: "primitive", type: "Double" },
        propertyClassName: "Schema.A",
        propertyName: "Length",
        valueClassNames: ["Schema.A"],
        primaryClassNames: ["Schema.A"],
      };
      const sizeIModelAccess = createSizeIModelAccess({ counts: [2] });
      const provider = createContentProvider({ imodelAccess: sizeIModelAccess, sources: [createSource("Schema.A")] });

      await expect(
        provider.getSize({ filters: [{ field: length, operator: "is-equal", value: 10 }] }),
      ).resolves.to.equal(2);
      expect(sizeIModelAccess.createQueryReader).toHaveBeenCalledWith(
        {
          ecsql: "SELECT COUNT(*) FROM [Schema].[A] [this] WHERE [this].[Length] = :pres_vf0",
          bindings: { ["pres_vf0"]: { type: "double", value: 10 } },
        },
        { rowFormat: "Indexes" },
      );
    });

    it("sums counts from separate source queries", async () => {
      const sizeIModelAccess = createSizeIModelAccess({ counts: [2, 3] });
      const provider = createContentProvider({
        imodelAccess: sizeIModelAccess,
        sources: [createSource("Schema.A"), createSource("Schema.B")],
      });

      await expect(provider.getSize()).resolves.to.equal(5);
      expect(sizeIModelAccess.createQueryReader).toHaveBeenCalledTimes(2);
    });

    it("runs at most 10 source queries in parallel", async () => {
      // Keep the first ten queries pending so the test can check that the eleventh doesn't start early.
      const gate = Promise.withResolvers<void>();
      let queryIndex = 0;
      const createQueryReader = vi.fn(() => {
        const index = queryIndex++;
        return (async function* () {
          if (index < 10) {
            await gate.promise;
          }
          yield { 0: 1 };
        })();
      });
      const sizeIModelAccess = {
        ...createSchemaAccess([createEntityClass({ fullName: "Schema.A" })]),
        createQueryReader,
      };
      const provider = createContentProvider({
        imodelAccess: sizeIModelAccess,
        sources: Array.from({ length: 11 }, () => createSource("Schema.A")),
      });

      const sizePromise = provider.getSize();
      await vi.waitFor(() => expect(createQueryReader).toHaveBeenCalledTimes(10));
      gate.resolve();
      await expect(sizePromise).resolves.to.equal(11);
    });

    it("returns zero without querying when there are no sources", async () => {
      const sizeIModelAccess = createSizeIModelAccess({ counts: [] });
      const provider = createContentProvider({ imodelAccess: sizeIModelAccess, sources: [] });

      await expect(provider.getSize()).resolves.to.equal(0);
      expect(sizeIModelAccess.createQueryReader).not.toHaveBeenCalled();
    });

    it("returns zero when a count query has no result row", async () => {
      const sizeIModelAccess = createSizeIModelAccess({ counts: [undefined] });
      const provider = createContentProvider({ imodelAccess: sizeIModelAccess, sources: [createSource("Schema.A")] });

      await expect(provider.getSize()).resolves.to.equal(0);
    });
  });

  describe("getInstanceKeys", () => {
    it("queries a source without building its descriptor", async () => {
      const keysIModelAccess = createInstanceKeysIModelAccess({ keyBatches: [[{ id: "0x1", className: "Schema.A" }]] });
      const provider = createContentProvider({ imodelAccess: keysIModelAccess, sources: [createSource("Schema.A")] });

      await expect(collect(provider.getInstanceKeys())).resolves.to.deep.equal([{ id: "0x1", className: "Schema.A" }]);
      expect(keysIModelAccess.createQueryReader).toHaveBeenCalledOnce();
      expect(keysIModelAccess.createQueryReader).toHaveBeenCalledWith(
        {
          ecsql: "SELECT [this].[ECInstanceId], ec_classname([this].[ECClassId], 's.c') FROM [Schema].[A] [this]",
          bindings: undefined,
        },
        { rowFormat: "Indexes" },
      );
    });

    it("includes value filters in an instance-key query", async () => {
      const length: PropertyField = {
        category: { type: "target" },
        kind: "property",
        id: "Schema.A.Length",
        label: "Length",
        type: { kind: "primitive", type: "Double" },
        propertyClassName: "Schema.A",
        propertyName: "Length",
        valueClassNames: ["Schema.A"],
        primaryClassNames: ["Schema.A"],
      };
      const keysIModelAccess = createInstanceKeysIModelAccess({ keyBatches: [[{ id: "0x2", className: "Schema.A" }]] });
      const provider = createContentProvider({ imodelAccess: keysIModelAccess, sources: [createSource("Schema.A")] });

      await expect(
        collect(provider.getInstanceKeys({ filters: [{ field: length, operator: "is-equal", value: 10 }] })),
      ).resolves.to.deep.equal([{ id: "0x2", className: "Schema.A" }]);
      expect(keysIModelAccess.createQueryReader).toHaveBeenCalledWith(
        {
          ecsql:
            "SELECT [this].[ECInstanceId], ec_classname([this].[ECClassId], 's.c') FROM [Schema].[A] [this] WHERE [this].[Length] = :pres_vf0",
          bindings: { ["pres_vf0"]: { type: "double", value: 10 } },
        },
        { rowFormat: "Indexes" },
      );
    });

    it("yields keys from separate source queries", async () => {
      const keysIModelAccess = createInstanceKeysIModelAccess({
        keyBatches: [[{ id: "0x1", className: "Schema.A" }], [{ id: "0x2", className: "Schema.B" }]],
      });
      const provider = createContentProvider({
        imodelAccess: keysIModelAccess,
        sources: [createSource("Schema.A"), createSource("Schema.B")],
      });

      const keys = await collect(provider.getInstanceKeys());
      expect(keys).toHaveLength(2);
      expect(keys).toEqual(
        expect.arrayContaining([
          { id: "0x1", className: "Schema.A" },
          { id: "0x2", className: "Schema.B" },
        ]),
      );
      expect(keysIModelAccess.createQueryReader).toHaveBeenCalledTimes(2);
    });

    it("does not query when there are no sources", async () => {
      const keysIModelAccess = createInstanceKeysIModelAccess({ keyBatches: [] });
      const provider = createContentProvider({ imodelAccess: keysIModelAccess, sources: [] });

      await expect(collect(provider.getInstanceKeys())).resolves.to.deep.equal([]);
      expect(keysIModelAccess.createQueryReader).not.toHaveBeenCalled();
    });
  });

  describe("getItems", () => {
    it("lazily builds the content definition once and shares its descriptor with the loaded items", async () => {
      const schemaAccess = createSchemaAccess([
        createEntityClass({
          fullName: "Schema.A",
          properties: [createPrimitiveProperty({ name: "Code", declaringClass: "Schema.A" })],
        }),
      ]);
      const createQueryReader = vi.fn((query: { ecsql: string }) =>
        (async function* () {
          if (query.ecsql.includes("LIMIT")) {
            yield {
              ["pres_primary_class_name"]: "Schema.A",
              ["pres_primary_instance_id"]: "0x1",
              ["this"]: JSON.stringify({ ["Code"]: "A1" }),
            };
          }
        })(),
      );
      const buildDefinitionSpy = vi.spyOn(BuildContentDefinition, "buildContentDefinition");
      const provider = createContentProvider({
        imodelAccess: { ...schemaAccess, createQueryReader },
        sources: [createSource("Schema.A")],
      });

      expect(buildDefinitionSpy).not.toHaveBeenCalled();

      const descriptor = await provider.getContentDescriptor();
      expect(buildDefinitionSpy).toHaveBeenCalledOnce();

      const codeField = descriptor.fields["Schema.A.Code"] as PropertyField;
      const items = [];
      for await (const item of provider.getItems()) {
        items.push(item);
      }

      expect(items).to.have.lengthOf(1);
      expect(items[0].primaryKey).to.deep.equal({ className: "Schema.A", id: "0x1" });
      expect(items[0].getValue(codeField)).to.equal("A1");
      expect(buildDefinitionSpy).toHaveBeenCalledOnce();
      expect(items[0].descriptor).to.equal(descriptor);
    });

    it("builds the content definition once and shares it across concurrent item loads", async () => {
      const schemaAccess = createSchemaAccess([
        createEntityClass({
          fullName: "Schema.A",
          properties: [createPrimitiveProperty({ name: "Code", declaringClass: "Schema.A" })],
        }),
      ]);
      const createQueryReader = vi.fn((query: { ecsql: string }) =>
        (async function* () {
          if (query.ecsql.includes("LIMIT")) {
            yield {
              ["pres_primary_class_name"]: "Schema.A",
              ["pres_primary_instance_id"]: "0x1",
              ["this"]: JSON.stringify({ ["Code"]: "A1" }),
            };
          }
        })(),
      );
      const buildDefinitionSpy = vi.spyOn(BuildContentDefinition, "buildContentDefinition");
      const provider = createContentProvider({
        imodelAccess: { ...schemaAccess, createQueryReader },
        sources: [createSource("Schema.A")],
      });

      await Promise.all([collect(provider.getItems()), collect(provider.getItems())]);

      expect(buildDefinitionSpy).toHaveBeenCalledOnce();
    });
  });

  describe("getRelatedInstancesSize and getRelatedInstances", () => {
    it("delegates deferred related instance counting and loading", async () => {
      const schemaAccess = createSchemaAccess([createEntityClass({ fullName: "Schema.A" })]);
      const createQueryReader = vi.fn(() => (async function* () {})());
      const provider = createContentProvider({
        imodelAccess: { ...schemaAccess, createQueryReader },
        sources: [createSource("Schema.A")],
      });
      const pathFromTarget: NonEmptyRelationshipPath = [
        { sourceClassName: "Schema.Other", relationshipName: "Schema.Rel", targetClassName: "Schema.B" },
      ];

      await expect(
        provider.getRelatedInstancesSize({ primaryKey: { className: "Schema.A", id: "0x1" }, pathFromTarget }),
      ).resolves.to.equal(0);
      await expect(
        provider.getRelatedInstancesSizes({
          primaryKey: { className: "Schema.A", id: "0x1" },
          pathsFromTarget: [pathFromTarget],
        }),
      ).resolves.to.deep.equal([0]);
      await expect(
        collect(provider.getRelatedInstances({ primaryKey: { className: "Schema.A", id: "0x1" }, pathFromTarget })),
      ).resolves.to.deep.equal([]);
    });
  });
});
