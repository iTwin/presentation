/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
import { parseFullClassName } from "@itwin/presentation-shared";

import type { IModelDb } from "@itwin/core-backend";
import type { Id64String } from "@itwin/core-bentley";
import type { EC, ECSchemaProvider, ECSqlQueryExecutor, InstanceKey } from "@itwin/presentation-shared";

export type SampleSource =
  | "typeDef3d"
  | "typeDef2d"
  | "groups"
  | "links"
  | "represents3d"
  | "represents2d"
  | "many-properties";

export interface SampledElement {
  key: InstanceKey;
  source: SampleSource;
}

export interface ElementSampleResult {
  elements: SampledElement[];
  relatedCount: number;
  fallbackCount: number;
  bucketCounts: Partial<Record<SampleSource, number>>;
}

const OMITTED_CLASSES = ["BisCore.SectionDrawing", "BisCore.ViewDefinition2d"] as const;
const OMITTED_CLAUSE = OMITTED_CLASSES.join(", ");

interface ClassRow {
  classId: Id64String;
  className: EC.FullClassNameDotNotation;
  count: number;
}

async function queryClassRows(executor: ECSqlQueryExecutor): Promise<ClassRow[]> {
  const rows: ClassRow[] = [];
  const reader = executor.createQueryReader(
    {
      ecsql: `
        SELECT [e].[ECClassId], ec_classname([e].[ECClassId], 's.c'), COUNT(*)
        FROM BisCore.Element [e]
        WHERE [e].[ECClassId] IS NOT (${OMITTED_CLAUSE})
        GROUP BY [e].[ECClassId]
      `,
    },
    { rowFormat: "Indexes" },
  );
  for await (const row of reader) {
    rows.push({
      classId: row[0] as Id64String,
      className: row[1] as EC.FullClassNameDotNotation,
      count: row[2] as number,
    });
  }
  return rows.sort((lhs, rhs) => lhs.className.localeCompare(rhs.className));
}

async function queryDistinctBucketCandidates(
  executor: ECSqlQueryExecutor,
  ecsql: string,
  maxClasses = 15,
): Promise<InstanceKey[]> {
  const byClass = new Map<string, InstanceKey>();
  try {
    const reader = executor.createQueryReader({ ecsql }, { rowFormat: "Indexes" });
    for await (const row of reader) {
      const className = row[0] as EC.FullClassNameDotNotation;
      const id = row[1] as Id64String;
      if (!byClass.has(className)) {
        byClass.set(className, { className, id });
        if (byClass.size >= maxClasses) {
          break;
        }
      }
    }
  } catch {
    // Older BisCore schemas may lack optional relationships; treat as empty bucket.
  }
  return [...byClass.values()];
}

async function queryTypeDefCandidates(props: {
  executor: ECSqlQueryExecutor;
  schemaProvider: ECSchemaProvider;
  classRows: ClassRow[];
  baseClass: "BisCore.GeometricElement3d" | "BisCore.GeometricElement2d";
  maxClasses: number;
}): Promise<InstanceKey[]> {
  const { executor, schemaProvider, classRows, baseClass, maxClasses } = props;
  const results: InstanceKey[] = [];
  for (const row of classRows) {
    if (!(await schemaProvider.classDerivesFrom(row.className, baseClass))) {
      continue;
    }
    try {
      const reader = executor.createQueryReader(
        {
          ecsql: `
            SELECT [e].[ECInstanceId]
            FROM ${baseClass} [e]
            WHERE [e].[ECClassId] = ? AND [e].[TypeDefinition].[Id] IS NOT NULL
            LIMIT 1
          `,
          bindings: [{ type: "id", value: row.classId }],
        },
        { rowFormat: "Indexes" },
      );
      for await (const r of reader) {
        results.push({ className: row.className, id: r[0] as Id64String });
        break;
      }
    } catch {
      // Skip if class or property isn't queryable.
    }
    if (results.length >= maxClasses) {
      break;
    }
  }
  return results;
}

async function countClassProperties(
  schemaProvider: ECSchemaProvider,
  fullClassName: EC.FullClassNameDotNotation,
): Promise<number> {
  const { schemaName, className } = parseFullClassName(fullClassName);
  const schema = await schemaProvider.getSchema(schemaName);
  return schema?.getClass(className)?.getProperties().length ?? 0;
}

function keyId(key: InstanceKey): string {
  return `${key.className.toLowerCase()}:${key.id.toLowerCase()}`;
}

/**
 * Selects up to `sampleSize` deterministic elements per iModel for Benchmark 1:
 * prioritizes elements that have related properties dropped by `compactRelatedElements` (spread across
 * distinct classes and relationship buckets), then fills remaining slots with elements from classes
 * that have the most EC properties.
 */
export async function selectBenchmark1Elements(imodel: IModelDb, sampleSize = 10): Promise<ElementSampleResult> {
  const executor = createECSqlQueryExecutor(imodel);
  const schemaProvider = createECSchemaProvider(imodel);
  const classRows = await queryClassRows(executor);

  const buckets: Array<{ source: SampleSource; candidates: InstanceKey[] }> = [
    {
      source: "typeDef3d",
      candidates: await queryTypeDefCandidates({
        executor,
        schemaProvider,
        classRows,
        baseClass: "BisCore.GeometricElement3d",
        maxClasses: sampleSize * 2,
      }),
    },
    {
      source: "typeDef2d",
      candidates: await queryTypeDefCandidates({
        executor,
        schemaProvider,
        classRows,
        baseClass: "BisCore.GeometricElement2d",
        maxClasses: sampleSize,
      }),
    },
    {
      source: "groups",
      candidates: await queryDistinctBucketCandidates(
        executor,
        `
          SELECT ec_classname([e].[ECClassId], 's.c'), [e].[ECInstanceId]
          FROM BisCore.ElementGroupsMembers [r]
          JOIN BisCore.Element [e] ON [e].[ECInstanceId] = [r].[TargetECInstanceId]
          WHERE [e].[ECClassId] IS NOT (${OMITTED_CLAUSE})
          LIMIT 500
        `,
        sampleSize,
      ),
    },
    {
      source: "links",
      candidates: await queryDistinctBucketCandidates(
        executor,
        `
          SELECT ec_classname([e].[ECClassId], 's.c'), [e].[ECInstanceId]
          FROM BisCore.ElementHasLinks [r]
          JOIN BisCore.Element [e] ON [e].[ECInstanceId] = [r].[SourceECInstanceId]
          WHERE [e].[ECClassId] IS NOT (${OMITTED_CLAUSE})
          LIMIT 500
        `,
        sampleSize,
      ),
    },
    {
      source: "represents3d",
      candidates: await queryDistinctBucketCandidates(
        executor,
        `
          SELECT ec_classname([e].[ECClassId], 's.c'), [e].[ECInstanceId]
          FROM BisCore.GraphicalElement3dRepresentsElement [r]
          JOIN BisCore.GraphicalElement3d [e] ON [e].[ECInstanceId] = [r].[SourceECInstanceId]
          WHERE [e].[ECClassId] IS NOT (${OMITTED_CLAUSE})
          LIMIT 500
        `,
        sampleSize,
      ),
    },
    {
      source: "represents2d",
      candidates: await queryDistinctBucketCandidates(
        executor,
        `
          SELECT ec_classname([e].[ECClassId], 's.c'), [e].[ECInstanceId]
          FROM BisCore.DrawingGraphicRepresentsElement [r]
          JOIN BisCore.DrawingGraphic [e] ON [e].[ECInstanceId] = [r].[SourceECInstanceId]
          WHERE [e].[ECClassId] IS NOT (${OMITTED_CLAUSE})
          LIMIT 500
        `,
        sampleSize,
      ),
    },
  ];

  const selected: SampledElement[] = [];
  const seenKeys = new Set<string>();
  const seenClasses = new Set<string>();
  const bucketCounts: Partial<Record<SampleSource, number>> = {};

  const tryAdd = (key: InstanceKey, source: SampleSource, requireNewClass: boolean): boolean => {
    const id = keyId(key);
    if (seenKeys.has(id)) {
      return false;
    }
    if (requireNewClass && seenClasses.has(key.className)) {
      return false;
    }
    seenKeys.add(id);
    seenClasses.add(key.className);
    selected.push({ key, source });
    bucketCounts[source] = (bucketCounts[source] ?? 0) + 1;
    return true;
  };

  // Pass 1: round-robin across relationship buckets picking distinct classes first.
  const cursors = buckets.map(() => 0);
  let progressed = true;
  while (selected.length < sampleSize && progressed) {
    progressed = false;
    for (let i = 0; i < buckets.length && selected.length < sampleSize; i++) {
      const bucket = buckets[i];
      while (cursors[i] < bucket.candidates.length) {
        const candidate = bucket.candidates[cursors[i]++];
        if (tryAdd(candidate, bucket.source, true)) {
          progressed = true;
          break;
        }
      }
    }
  }

  // Pass 2: if still < sampleSize, allow multiple elements from the same class within relationship buckets.
  if (selected.length < sampleSize) {
    for (const bucket of buckets) {
      for (const candidate of bucket.candidates) {
        if (selected.length >= sampleSize) {
          break;
        }
        tryAdd(candidate, bucket.source, false);
      }
    }
  }

  const relatedCount = selected.length;

  // Pass 3: fill any remaining slots with elements from classes that have the most EC properties.
  if (selected.length < sampleSize && classRows.length > 0) {
    const rankedClasses = await Promise.all(
      classRows.map(async (row) => ({
        ...row,
        propertyCount: await countClassProperties(schemaProvider, row.className),
      })),
    );
    rankedClasses.sort(
      (lhs, rhs) => rhs.propertyCount - lhs.propertyCount || lhs.className.localeCompare(rhs.className),
    );

    // First pick 1 element per highest-property class not yet sampled.
    for (const cls of rankedClasses) {
      if (selected.length >= sampleSize) {
        break;
      }
      if (seenClasses.has(cls.className)) {
        continue;
      }
      const reader = executor.createQueryReader(
        {
          ecsql: `SELECT [ECInstanceId] FROM BisCore.Element WHERE [ECClassId] = ? LIMIT 1`,
          bindings: [{ type: "id", value: cls.classId }],
        },
        { rowFormat: "Indexes" },
      );
      for await (const row of reader) {
        tryAdd({ className: cls.className, id: row[0] as Id64String }, "many-properties", false);
        break;
      }
    }

    // If the iModel has fewer distinct classes than sampleSize, pull additional elements from top-property classes.
    for (const cls of rankedClasses) {
      if (selected.length >= sampleSize) {
        break;
      }
      const needed = sampleSize - selected.length;
      const reader = executor.createQueryReader(
        {
          ecsql: `SELECT [ECInstanceId] FROM BisCore.Element WHERE [ECClassId] = ? LIMIT ?`,
          bindings: [
            { type: "id", value: cls.classId },
            { type: "int", value: needed + 10 },
          ],
        },
        { rowFormat: "Indexes" },
      );
      for await (const row of reader) {
        if (selected.length >= sampleSize) {
          break;
        }
        tryAdd({ className: cls.className, id: row[0] as Id64String }, "many-properties", false);
      }
    }
  }

  return { elements: selected, relatedCount, fallbackCount: selected.length - relatedCount, bucketCounts };
}
