/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import type { CategoryDefinition, ContentItem, ExternalField } from "@itwin/presentation-content";
import type { Content } from "@itwin/presentation-content-react";
import type { DeepReadonly, StructValueDescriptor, Value, ValueDescriptor } from "@itwin/presentation-shared";

/*
 * Fake struct and array properties, added to loaded content, because iModels at hand rarely have them. They cover
 * cases that affect how nested values are presented:
 * - structs, including nested structs, and a struct with a single member of the same name,
 * - arrays of primitive values, a long array, an empty array, arrays of structs, and arrays nested in structs,
 * - a category and a struct of the same name, and a category nested in a category of the same name, as properties of
 *   aspects often are,
 * - structs whose members are mostly equal for all instances, with a few differing members, including a member of a
 *   nested struct, showing how a struct that varies looks when multiple instances are selected.
 * Values are generated from instance IDs, so they're stable, and differ between instances.
 */

const PROVIDER_ID = "test-app-sample-nested-values";
const CATEGORY_ID = "test-app-sample-nested-values";
const LOCATION_CATEGORY_ID = `${CATEGORY_ID}/location`;
const INSPECTION_CATEGORY_ID = `${CATEGORY_ID}/inspection`;
const INSPECTION_DETAILS_CATEGORY_ID = `${INSPECTION_CATEGORY_ID}/inspection`;

const CATEGORIES: Record<string, CategoryDefinition> = {
  [CATEGORY_ID]: {
    id: CATEGORY_ID,
    label: "Sample nested values",
    description: "Fake struct and array properties, added by the test app to explore how nested values are presented",
    parent: { type: "target" },
  },
  [LOCATION_CATEGORY_ID]: {
    id: LOCATION_CATEGORY_ID,
    label: "Location",
    parent: { type: "category", id: CATEGORY_ID },
  },
  [INSPECTION_CATEGORY_ID]: {
    id: INSPECTION_CATEGORY_ID,
    label: "Inspection",
    parent: { type: "category", id: CATEGORY_ID },
  },
  [INSPECTION_DETAILS_CATEGORY_ID]: {
    id: INSPECTION_DETAILS_CATEGORY_ID,
    label: "Inspection",
    parent: { type: "category", id: INSPECTION_CATEGORY_ID },
  },
};

const STRING: ValueDescriptor = { kind: "primitive", type: "String" };
const DOUBLE: ValueDescriptor = { kind: "primitive", type: "Double" };

const DATE: ValueDescriptor = { kind: "primitive", type: "DateTime", extendedType: "ShortDate" };
const POINT: ValueDescriptor = { kind: "primitive", type: "Point3d" };

const INSPECTION_RESULTS = [
  { value: "passed", label: "Passed" },
  { value: "failed", label: "Failed" },
  { value: "follow-up", label: "Needs follow-up" },
];
const MEDIUMS = [
  { value: "water", label: "Water" },
  { value: "steam", label: "Steam" },
  { value: "glycol", label: "Glycol" },
];
const OPERATING_STATUSES = [
  { value: "operational", label: "Operational" },
  { value: "maintenance", label: "Under maintenance" },
  { value: "decommissioned", label: "Decommissioned" },
];

function enumeration(name: string, enumerators: Array<{ value: string; label: string }>): ValueDescriptor {
  return { kind: "primitive", type: "String", enumeration: { name, isStrict: true, enumerators } };
}

function struct(className: string, members: Array<[name: string, label: string, type: ValueDescriptor]>) {
  return {
    kind: "struct",
    className: `TestApp.${className}`,
    members: members.map(([name, label, type]) => ({ name, label, type })),
  } satisfies StructValueDescriptor;
}

function array(elementType: ValueDescriptor): ValueDescriptor {
  return { kind: "array", elementType };
}

const INSPECTION_RECORD = struct("InspectionRecord", [
  ["date", "Date", DATE],
  ["inspector", "Inspector", STRING],
  ["result", "Result", enumeration("TestApp.InspectionResult", INSPECTION_RESULTS)],
  ["notes", "Notes", STRING],
]);

const FIELDS: ExternalField[] = (
  [
    [
      "location",
      "Location",
      LOCATION_CATEGORY_ID,
      struct("Location", [
        ["latitude", "Latitude", DOUBLE],
        ["longitude", "Longitude", DOUBLE],
        ["elevation", "Elevation", DOUBLE],
        ["site", "Site", STRING],
      ]),
    ],
    [
      "dimensions",
      "Dimensions",
      CATEGORY_ID,
      struct("Dimensions", [
        ["width", "Width", DOUBLE],
        ["height", "Height", DOUBLE],
        ["depth", "Depth", DOUBLE],
        [
          "boundingBox",
          "Bounding box",
          struct("Range3d", [
            ["low", "Low", POINT],
            ["high", "High", POINT],
          ]),
        ],
      ]),
    ],
    [
      "status",
      "Status",
      CATEGORY_ID,
      struct("OperatingStatus", [["status", "Status", enumeration("TestApp.OperatingStatus", OPERATING_STATUSES)]]),
    ],
    ["tags", "Tags", CATEGORY_ID, array(STRING)],
    ["hourlyReadings", "Hourly readings", CATEGORY_ID, array(DOUBLE)],
    [
      "ports",
      "Ports",
      CATEGORY_ID,
      array(
        struct("Port", [
          ["name", "Name", STRING],
          ["nominalDiameter", "Nominal diameter", DOUBLE],
          ["connectedTo", "Connected to", array(STRING)],
        ]),
      ),
    ],
    ["attachments", "Attachments", CATEGORY_ID, array(STRING)],
    [
      "designConditions",
      "Design conditions",
      CATEGORY_ID,
      struct("DesignConditions", [
        ["medium", "Medium", enumeration("TestApp.Medium", MEDIUMS)],
        ["pressure", "Pressure", DOUBLE],
        ["temperature", "Temperature", DOUBLE],
        [
          "insulation",
          "Insulation",
          struct("Insulation", [
            ["material", "Material", STRING],
            ["thickness", "Thickness", DOUBLE],
          ]),
        ],
      ]),
    ],
    [
      "manufacturer",
      "Manufacturer",
      CATEGORY_ID,
      struct("Manufacturer", [
        ["name", "Name", STRING],
        ["model", "Model", STRING],
        ["serialNumber", "Serial number", STRING],
      ]),
    ],
    ["lastInspection", "Last inspection", INSPECTION_DETAILS_CATEGORY_ID, INSPECTION_RECORD],
    ["inspectionHistory", "Inspection history", INSPECTION_DETAILS_CATEGORY_ID, array(INSPECTION_RECORD)],
  ] satisfies Array<[string, string, string, ValueDescriptor]>
).map(([id, label, categoryId, type]) => ({
  kind: "external",
  providerId: PROVIDER_ID,
  id: `${PROVIDER_ID}:${id}`,
  label,
  type,
  category: { type: "category", id: categoryId },
}));

const cache = new WeakMap<Content, Content>();

/** Returns content with sample struct and array properties added to every item. */
export function withSampleNestedValues(content: Content): Content {
  let result = cache.get(content);
  if (!result) {
    const descriptor: Content["descriptor"] = {
      ...content.descriptor,
      categories: { ...content.descriptor.categories, ...CATEGORIES },
      fields: { ...content.descriptor.fields, ...Object.fromEntries(FIELDS.map((field) => [field.id, field])) },
    };
    result = { descriptor, items: content.items.map((item) => withSampleValues(item, descriptor)) };
    cache.set(content, result);
  }
  return result;
}

function withSampleValues(item: ContentItem, descriptor: Content["descriptor"]): ContentItem {
  const sampleValues: Record<string, Value> = Object.fromEntries(
    Object.entries(createSampleValues(item.primaryKey.id)).map(([id, value]) => [`${PROVIDER_ID}:${id}`, value]),
  );
  return {
    descriptor,
    primaryKey: item.primaryKey,
    values: { ...item.values, ...(sampleValues as DeepReadonly<Record<string, Value>>) },
    getValue: (field) =>
      field.id in sampleValues ? (sampleValues[field.id] as DeepReadonly<Value>) : item.getValue(field),
    getRelatedInstances: (props) => item.getRelatedInstances(props),
  };
}

const SITES = ["North site", "South site", "Harbor site"];
const TAGS = ["Critical", "Inspected", "Insulated", "Outdoor", "Zone A", "Zone B", "Spare"];
const PORT_NAMES = ["Inlet", "Outlet", "Drain", "Vent"];
const INSPECTORS = ["A. Smith", "J. Doe", "M. Jones"];
const NOTES = ["", "Minor corrosion on flange", "Replaced gasket", ""];

function createSampleValues(instanceId: string): Record<string, Value> {
  const random = createRandom(instanceId);
  const between = (min: number, max: number) => Math.round((min + random() * (max - min)) * 1000) / 1000;
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];

  const [width, height, depth] = [between(0.5, 3), between(0.5, 6), between(0.5, 2)];
  const low = { x: between(-50, 50), y: between(-50, 50), z: between(0, 10) };
  const inspections = Array.from({ length: 2 + Math.floor(random() * 3) }, (_, index) => ({
    date: new Date(Date.UTC(2025, 11 - index * 3, 1 + Math.floor(random() * 27))).toISOString(),
    inspector: pick(INSPECTORS),
    result: index === 0 ? pick(INSPECTION_RESULTS).value : "passed",
    notes: pick(NOTES),
  }));
  const initialValues: Record<string, Value> = {
    location: {
      latitude: between(54.6, 54.8),
      longitude: between(25.1, 25.4),
      elevation: between(90, 150),
      site: pick(SITES),
    },
    dimensions: {
      width,
      height,
      depth,
      boundingBox: { low, high: { x: low.x + width, y: low.y + depth, z: low.z + height } },
    },
    status: { status: pick(OPERATING_STATUSES).value },
    tags: TAGS.filter(() => random() < 0.4),
    hourlyReadings: Array.from({ length: 24 }, (_, hour) => between(20, 25 + 10 * Math.sin((hour / 24) * Math.PI))),
    ports: PORT_NAMES.slice(0, 1 + Math.floor(random() * PORT_NAMES.length)).map((name) => ({
      name,
      nominalDiameter: pick([0.05, 0.1, 0.15, 0.2]),
      connectedTo: Array.from({ length: Math.floor(random() * 3) }, () => `P-${100 + Math.floor(random() * 900)}`),
    })),
    attachments: [],
    lastInspection: inspections[0],
    inspectionHistory: inspections,
  };
  // Generated after other values, so that adding these didn't change them. Most members are equal for all instances.
  return {
    ...initialValues,
    designConditions: {
      medium: "water",
      pressure: 6,
      temperature: Math.round(between(40, 90)),
      insulation: { material: "Mineral wool", thickness: pick([25, 50]) },
    },
    manufacturer: {
      name: "Acme Valves",
      model: pick(["AV-100", "AV-200"]),
      serialNumber: `SN-${10000 + Math.floor(random() * 90000)}`,
    },
  };
}

/** A seeded pseudo-random number generator (mulberry32), seeded with a hash of the given text. */
function createRandom(seedText: string) {
  let seed = 2166136261;
  for (let i = 0; i < seedText.length; ++i) {
    seed = Math.imul(seed ^ seedText.charCodeAt(i), 16777619);
  }
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
