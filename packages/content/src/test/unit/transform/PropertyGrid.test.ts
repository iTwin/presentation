/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from "vitest";
import { transformForPropertyGrid } from "../../../content/transform/PropertyGrid.js";
import {
  aspectProp1,
  aspectProp2,
  aspectsPath,
  childrenPath,
  createCalculatedField,
  createDescriptor,
  createExternalField,
  createItem,
  createPropertyField,
  createRelatedPropertyField,
  getRelatedInstanceValues,
} from "./Helpers.js";

import type { InstanceKey } from "@itwin/presentation-shared";
import type { PropertyField } from "../../../content/model/Field.js";

describe("transformForPropertyGrid", () => {
  const pumpKey: InstanceKey = { className: "Plant.Pump", id: "0x1" };
  const valveKey: InstanceKey = { className: "Plant.Valve", id: "0x2" };
  const aspect1: InstanceKey = { className: "BisCore.ElementMultiAspect", id: "0x10" };
  const aspect2: InstanceKey = { className: "BisCore.ElementMultiAspect", id: "0x11" };

  it("keeps common visible fields and skips related lookups for filtered fields", () => {
    const common = createPropertyField("common", { primaryClassNames: ["Plant.Pump", "Plant.Valve"] });
    const pumpOnly = createPropertyField("pumpOnly", { primaryClassNames: ["Plant.Pump"] });
    const commonCalculated = createCalculatedField("commonCalculated", {
      primaryClassNames: ["Plant.Pump", "Plant.Valve"],
    });
    const valveOnlyCalculated = createCalculatedField("valveOnlyCalculated", { primaryClassNames: ["Plant.Valve"] });
    const external = createExternalField("external");
    const pumpRelated = { ...aspectProp1, primaryClassNames: pumpOnly.primaryClassNames };
    const hiddenRelated = { ...aspectProp2, hidden: true, primaryClassNames: common.primaryClassNames };
    const descriptor = createDescriptor([
      common,
      pumpOnly,
      commonCalculated,
      pumpRelated,
      hiddenRelated,
      valveOnlyCalculated,
      external,
    ]);
    const items = [
      createItem({
        descriptor,
        primaryKey: pumpKey,
        values: { common: "pump", commonCalculated: 1, external: "external", aspectProp1: ["a"], aspectProp2: ["b"] },
        relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect1 }] }],
      }),
      createItem({
        descriptor,
        primaryKey: valveKey,
        values: { common: "valve", commonCalculated: 1, aspectProp2: ["c"] },
        relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect2 }] }],
      }),
    ];
    const lookups = items.map((item) => vi.spyOn(item, "getRelatedInstances"));

    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).to.deep.equal([
      { kind: "field", field: common, values: ["pump", "valve"], varies: true },
      { kind: "field", field: commonCalculated, values: [1, 1], varies: false },
      { kind: "field", field: external, values: ["external", undefined], varies: true },
    ]);
    for (const lookup of lookups) {
      expect(lookup).not.toHaveBeenCalled();
    }
  });

  it("keeps direct and related fields with empty value arrays when there are no items", () => {
    const direct = createPropertyField("direct", { primaryClassNames: ["Plant.Pump"] });
    const descriptor = createDescriptor([direct, aspectProp1]);

    expect(transformForPropertyGrid({ descriptor, items: [], config: { type: "propertyGrid" } })).to.deep.equal({
      entries: [
        { kind: "field", field: direct, values: [], varies: false },
        { kind: "field", field: aspectProp1, values: [], varies: false },
      ],
    });
  });

  it("shows a single field value when each item reaches at most one related instance", () => {
    const singleRelated = createRelatedPropertyField("singleRelated", {
      related: { pathFromTarget: childrenPath, pathCardinality: "one", propertyClassKind: "target" },
    });
    const descriptor = createDescriptor([singleRelated, aspectProp1]);
    const items = [
      createItem({
        descriptor,
        values: { singleRelated: "child", aspectProp1: ["a1"] },
        relatedInstances: [
          { path: childrenPath, instances: [{ key: { className: "BisCore.Element", id: "0x2" } }] },
          { path: aspectsPath, instances: [{ key: aspect1 }] },
        ],
      }),
      createItem({ descriptor, relatedInstances: [{ path: aspectsPath, instances: [] }] }),
      createItem({ descriptor }),
    ];
    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).to.deep.equal([
      { kind: "field", field: singleRelated, values: ["child", undefined, undefined], varies: true },
      { kind: "field", field: aspectProp1, values: ["a1", undefined, undefined], varies: true },
    ]);
  });

  it("groups fields of the same path and category by related instance", () => {
    const direct = createPropertyField("direct");
    const aspectPropOtherCategory = createRelatedPropertyField("aspectPropOtherCategory", {
      propertyClassName: "BisCore.ElementMultiAspect",
      related: { pathFromTarget: aspectsPath, pathCardinality: "many", propertyClassKind: "target" },
    });
    const descriptor = createDescriptor([direct, aspectProp1, aspectPropOtherCategory, aspectProp2]);
    const items = [
      createItem({
        descriptor,
        values: { direct: "d1", aspectProp1: ["a1", "a2"], aspectPropOtherCategory: ["o1"], aspectProp2: ["b1"] },
        relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect1 }, { key: aspect2 }] }],
      }),
      createItem({ descriptor, values: { direct: "d2" } }),
    ];
    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).to.have.lengthOf(3);
    expect(entries[0]).to.deep.equal({ kind: "field", field: direct, values: ["d1", "d2"], varies: true });
    expect(entries[1]).to.deep.include({ kind: "related-instances", fields: [aspectProp1, aspectProp2], varies: true });
    expect(getRelatedInstanceValues(entries[1])).to.deep.equal([
      [
        { key: aspect1, values: { aspectProp1: "a1", aspectProp2: "b1" } },
        { key: aspect2, values: { aspectProp1: "a2", aspectProp2: undefined } },
      ],
      [],
    ]);
    expect(entries[2]).to.deep.include({ kind: "related-instances", fields: [aspectPropOtherCategory], varies: true });
    expect(getRelatedInstanceValues(entries[2])).to.deep.equal([
      [
        { key: aspect1, values: { aspectPropOtherCategory: "o1" } },
        { key: aspect2, values: { aspectPropOtherCategory: undefined } },
      ],
      [],
    ]);
  });

  it("groups fields in the target category separately from fields in a defined category", () => {
    const createAspectField = (id: string, category: PropertyField["category"]) =>
      createRelatedPropertyField(id, {
        propertyClassName: "BisCore.ElementMultiAspect",
        related: { pathFromTarget: aspectsPath, pathCardinality: "many", propertyClassKind: "target" },
        category,
      });
    const target1 = createAspectField("target1", { type: "target" });
    const defined = createAspectField("defined", { type: "category", id: "target" });
    const target2 = createAspectField("target2", { type: "target" });
    const descriptor = createDescriptor([target1, defined, target2]);
    const items = [
      createItem({
        descriptor,
        relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect1 }, { key: aspect2 }] }],
      }),
    ];
    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).to.have.lengthOf(2);
    expect(entries[0]).to.deep.include({ kind: "related-instances", fields: [target1, target2] });
    expect(entries[1]).to.deep.include({ kind: "related-instances", fields: [defined] });
  });

  it("compares field values deeply to decide whether they vary", () => {
    const equal = createPropertyField("equal");
    const equalDates = createPropertyField("equalDates");
    const differentDates = createPropertyField("differentDates");
    const descriptor = createDescriptor([equal, equalDates, differentDates]);
    const items = [
      createItem({ descriptor, values: { equal: { a: [1] }, equalDates: new Date(1), differentDates: new Date(1) } }),
      createItem({
        descriptor,
        primaryKey: { className: "BisCore.Element", id: "0x2" },
        values: { equal: { a: [1] }, equalDates: new Date(1), differentDates: new Date(2) },
      }),
    ];

    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).toMatchObject([
      { field: equal, varies: false },
      { field: equalDates, varies: false },
      { field: differentDates, varies: true },
    ]);
  });

  it("ignores items a field or group doesn't apply to when keeping all fields", () => {
    const pumpField = createPropertyField("pump", { primaryClassNames: ["Plant.Pump"] });
    const pumpRelated = { ...aspectProp1, primaryClassNames: pumpField.primaryClassNames };
    const descriptor = createDescriptor([pumpField, pumpRelated]);
    const pumpValues = {
      descriptor,
      values: { pump: "x", aspectProp1: ["a", "b"] },
      relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect1 }, { key: aspect2 }] }],
    };
    const items = [
      createItem({ ...pumpValues, primaryKey: pumpKey }),
      createItem({ descriptor, primaryKey: valveKey }),
      createItem({ ...pumpValues, primaryKey: { ...pumpKey, id: "0x3" } }),
    ];

    const { entries } = transformForPropertyGrid({
      descriptor,
      items,
      config: { type: "propertyGrid", fields: "all" },
    });

    expect(entries).toMatchObject([
      { kind: "field", field: pumpField, values: ["x", undefined, "x"], varies: false },
      { kind: "related-instances", fields: [pumpRelated], varies: false },
    ]);
    const pumpAspects = [
      { key: aspect1, values: { aspectProp1: "a" } },
      { key: aspect2, values: { aspectProp1: "b" } },
    ];
    expect(getRelatedInstanceValues(entries[1])).to.deep.equal([pumpAspects, [], pumpAspects]);
  });

  it.each([
    { value: "b", varies: false },
    { value: "changed", varies: true },
  ])("compares related values regardless of instance order or keys ($varies)", ({ value, varies }) => {
    const descriptor = createDescriptor([aspectProp1]);
    const items = [
      createItem({
        descriptor,
        values: { aspectProp1: ["a", "b"] },
        relatedInstances: [{ path: aspectsPath, instances: [{ key: aspect1 }, { key: aspect2 }] }],
      }),
      createItem({
        descriptor,
        primaryKey: { className: "BisCore.Element", id: "0x2" },
        values: { aspectProp1: [value, "a"] },
        relatedInstances: [
          { path: aspectsPath, instances: [{ key: { ...aspect2, id: "0x13" } }, { key: { ...aspect1, id: "0x12" } }] },
        ],
      }),
    ];

    const { entries } = transformForPropertyGrid({ descriptor, items, config: { type: "propertyGrid" } });

    expect(entries).toMatchObject([{ kind: "related-instances", fields: [aspectProp1], varies }]);
  });
});
