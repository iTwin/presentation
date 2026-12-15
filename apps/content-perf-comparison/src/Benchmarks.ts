/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
import {
  createContentProvider,
  createIModelContentConfiguration,
  resolveContentSources,
  transformContent,
} from "@itwin/presentation-content";
import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";

import type { IModelDb } from "@itwin/core-backend";
import type { ContentItem, ReadonlyContentDescriptor } from "@itwin/presentation-content";
import type { ECSchemaProvider, ECSqlQueryExecutor, InstanceKey } from "@itwin/presentation-shared";
import type { ElementSampleResult } from "./Sampling.js";

export type Mode = "before" | "after";

export interface SingleElementTiming {
  key: InstanceKey;
  source: string;
  totalMs: number;
  resolveSourcesMs: number;
  getDescriptorMs: number;
  getItemsMs: number;
  transformMs: number;
  queryCount: number;
  visibleFieldCount: number;
  entryCount: number;
}

export interface Benchmark1ModeResult {
  elements: SingleElementTiming[];
  totalMs: number;
  minMs: number;
  medianMs: number;
  meanMs: number;
  p95Ms: number;
  maxMs: number;
  totalQueries: number;
  meanVisibleFields: number;
}

export interface Benchmark1Result {
  sampleCount: number;
  relatedCount: number;
  fallbackCount: number;
  bucketCounts: Record<string, number>;
  before?: Benchmark1ModeResult;
  after?: Benchmark1ModeResult;
  beforeError?: string;
  afterError?: string;
}

export interface LabelDuplicationStats {
  visibleFieldCount: number;
  distinctLabelCount: number;
  duplicateFieldCount: number;
  duplicateLabelCount: number;
  duplicationRatePct: number;
  topDuplicatedLabels: Array<{ label: string; count: number }>;
  primaryClassCount: number;
  classesWithDuplicatesCount: number;
  avgFieldsPerClass: number;
  avgDistinctLabelsPerClass: number;
  avgDuplicateFieldsPerClass: number;
  maxDuplicateFieldsPerClass: number;
}

export interface DescriptorPhaseResult {
  resolveSourcesMs: number;
  getDescriptorMs: number;
  descriptorTotalMs: number;
  descriptorQueryCount: number;
  descriptorBytes: number;
  descriptorGzipBytes: number;
  sourceCount: number;
  totalFieldCount: number;
  visibleFieldCount: number;
  directFieldCount: number;
  relatedFieldCount: number;
  categoryCount: number;
  duplication: LabelDuplicationStats;
}

export interface BulkPhaseResult {
  itemsLoaded: number;
  bulkLoadMs: number;
  bulkQueryCount: number;
  itemsPerSecond: number;
  outputBytes: number;
  avgBytesPerItem: number;
}

export interface ConsolidatedAndBulkModeResult extends DescriptorPhaseResult {
  bulk?: BulkPhaseResult;
  bulkError?: string;
}

export interface ConsolidatedAndBulkResult {
  targetClass: "BisCore.PhysicalElement";
  itemLimit: number;
  before?: ConsolidatedAndBulkModeResult;
  after?: ConsolidatedAndBulkModeResult;
  beforeError?: string;
  afterError?: string;
}

interface InstrumentedAccess {
  imodelAccess: ECSchemaProvider & ECSqlQueryExecutor;
  getQueryCount: () => number;
  resetQueryCount: () => void;
}

function createInstrumentedAccess(imodel: IModelDb): InstrumentedAccess {
  const schemaProvider = createECSchemaProvider(imodel);
  const queryExecutor = createECSqlQueryExecutor(imodel);
  let queryCount = 0;
  const imodelAccess: ECSchemaProvider & ECSqlQueryExecutor = {
    getSchema: async (schemaName) => schemaProvider.getSchema(schemaName),
    classDerivesFrom: async (derived, base) => schemaProvider.classDerivesFrom(derived, base),
    getHiddenClassesTree: async (base) => schemaProvider.getHiddenClassesTree(base),
    createQueryReader: (query, config) => {
      queryCount += 1;
      return queryExecutor.createQueryReader(query, config);
    },
  };
  return {
    imodelAccess,
    getQueryCount: () => queryCount,
    resetQueryCount: () => {
      queryCount = 0;
    },
  };
}

export function triggerGc(): void {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (typeof gc === "function") {
    gc();
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function median(sorted: number[]): number {
  if (sorted.length === 0) {
    return 0;
  }
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Computes exact UTF-8 JSON byte length without allocating serialized strings, keeping GC pressure out of
 * bulk-loading measurements. Mirrors `JSON.stringify` rules for plain data (`undefined` properties omitted,
 * `undefined` array elements serialized as `null`).
 */
export function measureJsonBytes(value: unknown): number {
  if (value === null) {
    return 4;
  }
  switch (typeof value) {
    case "string":
      return measureJsonStringBytes(value);
    case "number":
      return Number.isFinite(value) ? String(value).length : 4;
    case "boolean":
      return value ? 4 : 5;
    case "bigint":
      return String(value).length;
    case "object": {
      if (Array.isArray(value)) {
        if (value.length === 0) {
          return 2;
        }
        let bytes = 2 + (value.length - 1);
        for (let i = 0; i < value.length; i++) {
          const elem = value[i];
          bytes += elem === undefined ? 4 : measureJsonBytes(elem);
        }
        return bytes;
      }
      if (value instanceof Uint8Array) {
        return Buffer.byteLength(JSON.stringify(value), "utf8");
      }
      let objBytes = 2;
      let count = 0;
      for (const [key, propVal] of Object.entries(value as Record<string, unknown>)) {
        if (propVal === undefined) {
          continue;
        }
        if (count > 0) {
          objBytes += 1;
        }
        objBytes += measureJsonStringBytes(key) + 1 + measureJsonBytes(propVal);
        count += 1;
      }
      return objBytes;
    }
    default:
      return 0;
  }
}

function measureJsonStringBytes(str: string): number {
  let bytes = 2; // quotes
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (
      code === 0x22 ||
      code === 0x5c ||
      code === 0x08 ||
      code === 0x0c ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x09
    ) {
      bytes += 2;
    } else if (code < 0x20) {
      bytes += 6; // \u00XX
    } else if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 6; // lone surrogate escaped or replacement
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Evaluates property label duplication once per iModel on the consolidated descriptor (outside all timers).
 */
export function analyzeLabelDuplication(descriptor: ReadonlyContentDescriptor): LabelDuplicationStats {
  const visibleFields = Object.values(descriptor.fields).filter((field) => !field.hidden);
  const labelCounts = new Map<string, number>();
  for (const field of visibleFields) {
    labelCounts.set(field.label, (labelCounts.get(field.label) ?? 0) + 1);
  }
  const distinctLabelCount = labelCounts.size;
  const duplicateFieldCount = visibleFields.length - distinctLabelCount;
  const duplicatedEntries = [...labelCounts.entries()]
    .filter(([, count]) => count > 1)
    .sort((lhs, rhs) => rhs[1] - lhs[1] || lhs[0].localeCompare(rhs[0]));

  // Per concrete primary class: evaluate duplicate labels visible to instances of each class.
  const allPrimaryClasses = new Set<string>();
  for (const field of visibleFields) {
    if (field.kind === "property") {
      for (const cls of field.primaryClassNames) {
        allPrimaryClasses.add(cls);
      }
    }
  }
  const fieldsByPrimaryClass = new Map<string, string[]>();
  for (const cls of allPrimaryClasses) {
    fieldsByPrimaryClass.set(cls, []);
  }
  for (const field of visibleFields) {
    if (field.kind === "property") {
      for (const cls of field.primaryClassNames) {
        fieldsByPrimaryClass.get(cls)?.push(field.label);
      }
    } else {
      for (const labels of fieldsByPrimaryClass.values()) {
        labels.push(field.label);
      }
    }
  }

  let classesWithDuplicatesCount = 0;
  let sumFields = 0;
  let sumDistinct = 0;
  let sumDuplicates = 0;
  let maxDuplicateFieldsPerClass = 0;
  for (const labels of fieldsByPrimaryClass.values()) {
    const distinct = new Set(labels).size;
    const dupes = labels.length - distinct;
    sumFields += labels.length;
    sumDistinct += distinct;
    sumDuplicates += dupes;
    if (dupes > 0) {
      classesWithDuplicatesCount += 1;
    }
    if (dupes > maxDuplicateFieldsPerClass) {
      maxDuplicateFieldsPerClass = dupes;
    }
  }
  const primaryClassCount = fieldsByPrimaryClass.size;

  return {
    visibleFieldCount: visibleFields.length,
    distinctLabelCount,
    duplicateFieldCount,
    duplicateLabelCount: duplicatedEntries.length,
    duplicationRatePct: visibleFields.length > 0 ? (duplicateFieldCount / visibleFields.length) * 100 : 0,
    topDuplicatedLabels: duplicatedEntries.slice(0, 10).map(([label, count]) => ({ label, count })),
    primaryClassCount,
    classesWithDuplicatesCount,
    avgFieldsPerClass: primaryClassCount > 0 ? sumFields / primaryClassCount : 0,
    avgDistinctLabelsPerClass: primaryClassCount > 0 ? sumDistinct / primaryClassCount : 0,
    avgDuplicateFieldsPerClass: primaryClassCount > 0 ? sumDuplicates / primaryClassCount : 0,
    maxDuplicateFieldsPerClass,
  };
}

export async function runBenchmark1ForMode(
  imodel: IModelDb,
  sample: ElementSampleResult,
  mode: Mode,
): Promise<Benchmark1ModeResult> {
  triggerGc();
  const { imodelAccess, getQueryCount, resetQueryCount } = createInstrumentedAccess(imodel);
  const config = await createIModelContentConfiguration({ imodelAccess, compactRelatedElements: mode === "after" });

  const elements: SingleElementTiming[] = [];
  for (const { key, source } of sample.elements) {
    resetQueryCount();
    const t0 = performance.now();
    const sources = await resolveContentSources({
      imodelAccess,
      targets: [{ primaryClass: key.className, instanceIds: [key.id] }],
      config,
    });
    const t1 = performance.now();
    const provider = createContentProvider({ imodelAccess, sources, config });
    const descriptor = await provider.getContentDescriptor();
    const t2 = performance.now();
    const items: ContentItem[] = [];
    for await (const item of provider.getItems()) {
      items.push(item);
    }
    const t3 = performance.now();
    const transformed = transformContent({ descriptor, items, config: { type: "propertyGrid" } });
    const t4 = performance.now();

    const visibleFieldCount = Object.values(descriptor.fields).filter((f) => !f.hidden).length;
    elements.push({
      key,
      source,
      totalMs: t4 - t0,
      resolveSourcesMs: t1 - t0,
      getDescriptorMs: t2 - t1,
      getItemsMs: t3 - t2,
      transformMs: t4 - t3,
      queryCount: getQueryCount(),
      visibleFieldCount,
      entryCount: transformed.entries.length,
    });
  }

  const totals = elements.map((e) => e.totalMs).sort((a, b) => a - b);
  const totalMs = totals.reduce((acc, v) => acc + v, 0);
  const totalQueries = elements.reduce((acc, e) => acc + e.queryCount, 0);
  const meanVisibleFields =
    elements.length > 0 ? elements.reduce((acc, e) => acc + e.visibleFieldCount, 0) / elements.length : 0;

  return {
    elements,
    totalMs,
    minMs: totals[0] ?? 0,
    medianMs: median(totals),
    meanMs: elements.length > 0 ? totalMs / elements.length : 0,
    p95Ms: percentile(totals, 95),
    maxMs: totals[totals.length - 1] ?? 0,
    totalQueries,
    meanVisibleFields,
  };
}

export async function runSingleElementBenchmark(
  imodel: IModelDb,
  sample: ElementSampleResult,
  order: readonly [Mode, Mode] = ["before", "after"],
): Promise<Benchmark1Result> {
  const results: Partial<Record<Mode, Benchmark1ModeResult>> = {};
  for (const mode of order) {
    results[mode] = await runBenchmark1ForMode(imodel, sample, mode);
  }
  return {
    sampleCount: sample.elements.length,
    relatedCount: sample.relatedCount,
    fallbackCount: sample.fallbackCount,
    bucketCounts: sample.bucketCounts as Record<string, number>,
    before: results.before!,
    after: results.after!,
  };
}

export async function runConsolidatedAndBulkForMode(
  imodel: IModelDb,
  mode: Mode,
  itemLimit: number,
  onDescriptorComplete?: (descriptorResult: ConsolidatedAndBulkModeResult) => void,
): Promise<ConsolidatedAndBulkModeResult> {
  triggerGc();
  const { imodelAccess, getQueryCount, resetQueryCount } = createInstrumentedAccess(imodel);
  const config = await createIModelContentConfiguration({ imodelAccess, compactRelatedElements: mode === "after" });

  // Phase A: Consolidated descriptor for all BisCore.PhysicalElement instances (no ID filter).
  resetQueryCount();
  const t0 = performance.now();
  const sources = await resolveContentSources({
    imodelAccess,
    targets: [{ primaryClass: "BisCore.PhysicalElement" }],
    config,
  });
  const t1 = performance.now();
  const provider = createContentProvider({ imodelAccess, sources, config });
  const descriptor = await provider.getContentDescriptor();
  const t2 = performance.now();
  const descriptorQueryCount = getQueryCount();

  // Compute descriptor byte size & label duplication once per iModel (outside all timers) and persist before Phase B.
  const descriptorJson = JSON.stringify(descriptor);
  const descriptorBytes = Buffer.byteLength(descriptorJson, "utf8");
  const descriptorGzipBytes = gzipSync(descriptorJson).byteLength;
  const allFields = Object.values(descriptor.fields);
  const visibleFields = allFields.filter((f) => !f.hidden);
  const directFieldCount = allFields.filter((f) => f.kind === "property" && !f.related).length;
  const relatedFieldCount = allFields.filter((f) => f.kind === "property" && !!f.related).length;
  const duplication = analyzeLabelDuplication(descriptor);

  const result: ConsolidatedAndBulkModeResult = {
    resolveSourcesMs: t1 - t0,
    getDescriptorMs: t2 - t1,
    descriptorTotalMs: t2 - t0,
    descriptorQueryCount,
    descriptorBytes,
    descriptorGzipBytes,
    sourceCount: sources.length,
    totalFieldCount: allFields.length,
    visibleFieldCount: visibleFields.length,
    directFieldCount,
    relatedFieldCount,
    categoryCount: Object.keys(descriptor.categories).length,
    duplication,
  };
  onDescriptorComplete?.(result);

  // Phase B: Stream up to `itemLimit` items; time only `iter.next()` so byte counting does not affect measurements.
  triggerGc();
  resetQueryCount();
  let itemsLoaded = 0;
  let bulkLoadMs = 0;
  let outputBytes = 0;
  const iterator = provider.getItems()[Symbol.asyncIterator]();
  try {
    while (itemsLoaded < itemLimit) {
      const stepStart = performance.now();
      const next = await iterator.next();
      bulkLoadMs += performance.now() - stepStart;
      if (next.done) {
        break;
      }
      itemsLoaded += 1;
      const item = next.value;
      // Byte counting is outside the timer and allocation-free.
      outputBytes += measureJsonBytes({ primaryKey: item.primaryKey, values: item.values });
    }
  } finally {
    await iterator.return?.();
  }
  const bulkQueryCount = getQueryCount();

  result.bulk = {
    itemsLoaded,
    bulkLoadMs,
    bulkQueryCount,
    itemsPerSecond: bulkLoadMs > 0 ? (itemsLoaded / bulkLoadMs) * 1000 : 0,
    outputBytes,
    avgBytesPerItem: itemsLoaded > 0 ? outputBytes / itemsLoaded : 0,
  };
  return result;
}

export async function runConsolidatedAndBulkBenchmark(
  imodel: IModelDb,
  itemLimit = 50_000,
  order: readonly [Mode, Mode] = ["before", "after"],
): Promise<ConsolidatedAndBulkResult> {
  const results: Partial<Record<Mode, ConsolidatedAndBulkModeResult>> = {};
  for (const mode of order) {
    results[mode] = await runConsolidatedAndBulkForMode(imodel, mode, itemLimit);
  }
  return { targetClass: "BisCore.PhysicalElement", itemLimit, before: results.before!, after: results.after! };
}

/** Runs one untimed single-element pass at startup to warm V8 JIT before recording measurements. */
export async function warmupPipeline(imodel: IModelDb, sample: ElementSampleResult): Promise<void> {
  if (sample.elements.length === 0) {
    return;
  }
  const singleSample = { ...sample, elements: [sample.elements[0]] };
  await runBenchmark1ForMode(imodel, singleSample, "before");
  await runBenchmark1ForMode(imodel, singleSample, "after");
  triggerGc();
}
