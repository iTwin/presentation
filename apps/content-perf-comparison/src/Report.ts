/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import fs from "node:fs";
import path from "node:path";

import type { Benchmark1Result, ConsolidatedAndBulkResult } from "./Benchmarks.js";
import type { SizeTier } from "./Datasets.js";

export interface IModelBenchmarkReport {
  name: string;
  tier: SizeTier;
  iModelId: string;
  fileSizeBytes: number;
  completedAt: string;
  singleElement?: Benchmark1Result;
  consolidatedAndBulk?: ConsolidatedAndBulkResult;
  error?: string;
}

export interface ComparisonReport {
  generatedAt: string;
  itemLimit: number;
  sampleSize: number;
  imodels: IModelBenchmarkReport[];
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(1)}ms`;
}

function fmtBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  const sign = bytes < 0 ? "-" : "";
  if (abs >= 1024 * 1024) {
    return `${sign}${(abs / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (abs >= 1024) {
    return `${sign}${(abs / 1024).toFixed(1)} KB`;
  }
  return `${sign}${abs} B`;
}

function fmtSignedBytes(deltaBytes: number): string {
  if (deltaBytes === 0) {
    return "0 B";
  }
  const sign = deltaBytes > 0 ? "+" : "-";
  return `${sign}${fmtBytes(Math.abs(deltaBytes))}`;
}

function fmtSpeedup(before: number, after: number): string {
  if (after <= 0) {
    return "-";
  }
  return `${(before / after).toFixed(2)}x`;
}

function fmtPctDelta(before: number, after: number): string {
  if (before <= 0) {
    return "-";
  }
  const pct = ((after - before) / before) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function fmtBytesAndPctDelta(before: number, after: number): string {
  if (before <= 0) {
    return "-";
  }
  return `${fmtSignedBytes(after - before)} (${fmtPctDelta(before, after)})`;
}

function sumOf(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}

function medianOf(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function shortName(name: string): string {
  // Trim trailing commit/changeset hash suffix for readable tables.
  return name.replace(/\s*-?\s*[0-9a-f]{32,40}$/i, "").trim();
}

function droppedRelatedFields(m: IModelBenchmarkReport): number {
  const b = m.consolidatedAndBulk?.before;
  const a = m.consolidatedAndBulk?.after;
  if (!b || !a) {
    return 0;
  }
  return Math.max(0, b.relatedFieldCount - a.relatedFieldCount);
}

function renderGroupSummaryTable(props: {
  title: string;
  description: string;
  models: IModelBenchmarkReport[];
  itemLimit: number;
}): string[] {
  const { title, description, models, itemLimit } = props;
  const okB1 = models.filter((m) => m.singleElement?.before && m.singleElement.after && !m.error);
  const okB2 = models.filter((m) => m.consolidatedAndBulk?.before && m.consolidatedAndBulk.after && !m.error);
  const okB3 = okB2.filter((m) => m.consolidatedAndBulk!.before!.bulk && m.consolidatedAndBulk!.after!.bulk);

  const lines: string[] = [];
  lines.push(`### ${title} (${models.length} iModels)`);
  lines.push("");
  lines.push(description);
  lines.push("");
  lines.push("| Metric | Before | After | Change |");
  lines.push("| --- | ---: | ---: | ---: |");
  if (okB1.length > 0) {
    const b1Before = medianOf(okB1.map((m) => m.singleElement!.before!.medianMs));
    const b1After = medianOf(okB1.map((m) => m.singleElement!.after!.medianMs));
    const b1Speedup = medianOf(
      okB1.map((m) => m.singleElement!.before!.medianMs / Math.max(m.singleElement!.after!.medianMs, 0.001)),
    );
    const b1QBefore = medianOf(okB1.map((m) => m.singleElement!.before!.totalQueries / m.singleElement!.sampleCount));
    const b1QAfter = medianOf(okB1.map((m) => m.singleElement!.after!.totalQueries / m.singleElement!.sampleCount));
    const b1QDelta = medianOf(
      okB1.map((m) => {
        const b = m.singleElement!.before!.totalQueries;
        const a = m.singleElement!.after!.totalQueries;
        return b > 0 ? ((a - b) / b) * 100 : 0;
      }),
    );
    lines.push(
      `| B1 single-element property grid (median ms) | ${fmtMs(b1Before)} | ${fmtMs(b1After)} | ${b1Speedup.toFixed(2)}x |`,
    );
    lines.push(
      `| B1 queries / element (median) | ${b1QBefore.toFixed(1)} | ${b1QAfter.toFixed(1)} | ${b1QDelta >= 0 ? "+" : ""}${b1QDelta.toFixed(1)}% |`,
    );
  }
  if (okB2.length > 0) {
    const descTBefore = medianOf(okB2.map((m) => m.consolidatedAndBulk!.before!.descriptorTotalMs));
    const descTAfter = medianOf(okB2.map((m) => m.consolidatedAndBulk!.after!.descriptorTotalMs));
    const descSpeedup = medianOf(
      okB2.map(
        (m) =>
          m.consolidatedAndBulk!.before!.descriptorTotalMs /
          Math.max(m.consolidatedAndBulk!.after!.descriptorTotalMs, 0.001),
      ),
    );
    const descSBeforeMed = medianOf(okB2.map((m) => m.consolidatedAndBulk!.before!.descriptorBytes));
    const descSAfterMed = medianOf(okB2.map((m) => m.consolidatedAndBulk!.after!.descriptorBytes));
    const descSDeltaBytesMed = medianOf(
      okB2.map((m) => m.consolidatedAndBulk!.after!.descriptorBytes - m.consolidatedAndBulk!.before!.descriptorBytes),
    );
    const descSDeltaPctMed = medianOf(
      okB2.map((m) => {
        const b = m.consolidatedAndBulk!.before!.descriptorBytes;
        const a = m.consolidatedAndBulk!.after!.descriptorBytes;
        return b > 0 ? ((a - b) / b) * 100 : 0;
      }),
    );
    const descSTotalB = sumOf(okB2.map((m) => m.consolidatedAndBulk!.before!.descriptorBytes));
    const descSTotalA = sumOf(okB2.map((m) => m.consolidatedAndBulk!.after!.descriptorBytes));

    lines.push(
      `| B2 consolidated descriptor time (median) | ${fmtMs(descTBefore)} | ${fmtMs(descTAfter)} | ${descSpeedup.toFixed(2)}x |`,
    );
    lines.push(
      `| B2 descriptor JSON size (median) | ${fmtBytes(descSBeforeMed)} | ${fmtBytes(descSAfterMed)} | ${fmtSignedBytes(descSDeltaBytesMed)} (${descSDeltaPctMed >= 0 ? "+" : ""}${descSDeltaPctMed.toFixed(1)}%) |`,
    );
    lines.push(
      `| B2 descriptor JSON size (total across ${okB2.length} iModels) | ${fmtBytes(descSTotalB)} | ${fmtBytes(descSTotalA)} | ${fmtBytesAndPctDelta(descSTotalB, descSTotalA)} |`,
    );
    if (okB3.length > 0) {
      const bulkTBefore = medianOf(okB3.map((m) => m.consolidatedAndBulk!.before!.bulk!.bulkLoadMs));
      const bulkTAfter = medianOf(okB3.map((m) => m.consolidatedAndBulk!.after!.bulk!.bulkLoadMs));
      const bulkSpeedup = medianOf(
        okB3.map(
          (m) =>
            m.consolidatedAndBulk!.before!.bulk!.bulkLoadMs /
            Math.max(m.consolidatedAndBulk!.after!.bulk!.bulkLoadMs, 0.001),
        ),
      );
      const bulkSBeforeMed = medianOf(okB3.map((m) => m.consolidatedAndBulk!.before!.bulk!.outputBytes));
      const bulkSAfterMed = medianOf(okB3.map((m) => m.consolidatedAndBulk!.after!.bulk!.outputBytes));
      const bulkSDeltaBytesMed = medianOf(
        okB3.map(
          (m) => m.consolidatedAndBulk!.after!.bulk!.outputBytes - m.consolidatedAndBulk!.before!.bulk!.outputBytes,
        ),
      );
      const bulkSDeltaPctMed = medianOf(
        okB3.map((m) => {
          const b = m.consolidatedAndBulk!.before!.bulk!.outputBytes;
          const a = m.consolidatedAndBulk!.after!.bulk!.outputBytes;
          return b > 0 ? ((a - b) / b) * 100 : 0;
        }),
      );
      const bulkSTotalB = sumOf(okB3.map((m) => m.consolidatedAndBulk!.before!.bulk!.outputBytes));
      const bulkSTotalA = sumOf(okB3.map((m) => m.consolidatedAndBulk!.after!.bulk!.outputBytes));
      lines.push(
        `| B3 bulk load up to ${itemLimit.toLocaleString()} elements (median) | ${fmtMs(bulkTBefore)} | ${fmtMs(bulkTAfter)} | ${bulkSpeedup.toFixed(2)}x |`,
      );
      lines.push(
        `| B3 bulk output JSON size (median) | ${fmtBytes(bulkSBeforeMed)} | ${fmtBytes(bulkSAfterMed)} | ${fmtSignedBytes(bulkSDeltaBytesMed)} (${bulkSDeltaPctMed >= 0 ? "+" : ""}${bulkSDeltaPctMed.toFixed(1)}%) |`,
      );
      lines.push(
        `| B3 bulk output JSON size (total across ${okB3.length} iModels) | ${fmtBytes(bulkSTotalB)} | ${fmtBytes(bulkSTotalA)} | ${fmtBytesAndPctDelta(bulkSTotalB, bulkSTotalA)} |`,
      );
    }
    const classDupBefore = medianOf(
      okB2.map((m) => m.consolidatedAndBulk!.before!.duplication.avgDuplicateFieldsPerClass),
    );
    const classDupAfter = medianOf(
      okB2.map((m) => m.consolidatedAndBulk!.after!.duplication.avgDuplicateFieldsPerClass),
    );
    lines.push(
      `| Avg duplicate labels / primary class (median) | ${classDupBefore.toFixed(1)} | ${classDupAfter.toFixed(1)} | ${fmtPctDelta(classDupBefore, classDupAfter)} |`,
    );
  }
  lines.push("");
  return lines;
}

export function writeReport(outputDir: string, report: ComparisonReport): void {
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, "results.json"), JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(path.join(outputDir, "report.md"), renderMarkdownReport(report), "utf8");
}

export function renderMarkdownReport(report: ComparisonReport): string {
  const lines: string[] = [];
  const okB1 = report.imodels.filter((m) => m.singleElement?.before && m.singleElement.after && !m.error);
  const okB2 = report.imodels.filter((m) => m.consolidatedAndBulk?.before && m.consolidatedAndBulk.after && !m.error);
  const okB3 = okB2.filter((m) => m.consolidatedAndBulk!.before!.bulk && m.consolidatedAndBulk!.after!.bulk);
  const anyB1 = report.imodels.filter((m) => m.singleElement && !m.error);
  const anyB3 = report.imodels.filter((m) => m.consolidatedAndBulk && !m.error);
  const failed = report.imodels.filter((m) => m.error);

  lines.push("# `presentation-content` performance comparison (`compactRelatedElements: false` vs `true`)");
  lines.push("");
  lines.push(
    `Generated: ${report.generatedAt} | iModels completed: ${report.imodels.length - failed.length}/${report.imodels.length} | Sample size: ${report.sampleSize} | Bulk limit: ${report.itemLimit.toLocaleString()} physical elements`,
  );
  lines.push("");

  // Split summary by whether the iModel actually has related elements dropped on PhysicalElement
  lines.push("## Summary split by related-element presence");
  lines.push("");
  const withMajorRelated = okB2.filter((m) => droppedRelatedFields(m) >= 20);
  const withMinorRelated = okB2.filter((m) => {
    const d = droppedRelatedFields(m);
    return d > 0 && d < 20;
  });
  const withAnyRelated = okB2.filter((m) => droppedRelatedFields(m) > 0);
  const withoutRelated = okB2.filter((m) => droppedRelatedFields(m) === 0);

  if (withMajorRelated.length > 0) {
    lines.push(
      ...renderGroupSummaryTable({
        title: "iModels with substantial related elements (TypeDefinition / BIM, >= 20 fields dropped)",
        description:
          "Revit/IFC/BIM iModels where `compactRelatedElements: true` drops `TypeDefinitionElement`, `GroupInformationElement`, `ElementHasLinks`, or `RepresentsElement` fields on `BisCore.PhysicalElement`.",
        models: withMajorRelated,
        itemLimit: report.itemLimit,
      }),
    );
  }
  if (withMinorRelated.length > 0) {
    lines.push(
      ...renderGroupSummaryTable({
        title: "iModels with minimal related elements (Groups / Links only, 1-19 fields dropped)",
        description:
          "iModels where only a handful of group or link fields (8-18 fields) were dropped out of thousands of schema/aspect fields.",
        models: withMinorRelated,
        itemLimit: report.itemLimit,
      }),
    );
  }
  if (withAnyRelated.length > 0 && withMinorRelated.length > 0) {
    lines.push(
      ...renderGroupSummaryTable({
        title: "All iModels with any related elements dropped (> 0 fields dropped)",
        description: "Combined view of all iModels where at least one related-element field was dropped.",
        models: withAnyRelated,
        itemLimit: report.itemLimit,
      }),
    );
  }
  if (withoutRelated.length > 0) {
    lines.push(
      ...renderGroupSummaryTable({
        title: "iModels without related elements on `PhysicalElement` (0 fields dropped)",
        description:
          "DGN, civil, and plant iModels whose `BisCore.PhysicalElement` instances have no expanded related elements (`TypeDefinition`, groups, or direct links). B1 still speeds up by skipping empty probe queries; B2 and B3 descriptors and outputs are identical.",
        models: withoutRelated,
        itemLimit: report.itemLimit,
      }),
    );
  }
  lines.push(
    ...renderGroupSummaryTable({
      title: "All completed iModels combined",
      description: "Overall medians and total byte sizes across every completed iModel.",
      models: report.imodels.filter((m) => !m.error),
      itemLimit: report.itemLimit,
    }),
  );

  // Per-tier summary
  const tiers: SizeTier[] = ["S", "M", "L", "XL"];
  const activeTiers = tiers.filter((t) => okB2.some((m) => m.tier === t));
  if (activeTiers.length > 1) {
    lines.push("## Summary by dataset size tier (per-iModel medians & total JSON deltas)");
    lines.push("");
    lines.push(
      "| Tier | iModels | B1 speedup | B2 desc speedup | B2 total JSON delta | B3 bulk speedup | B3 total output delta | Avg dup/class (B -> A) |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const tier of activeTiers) {
      const group = okB2.filter((m) => m.tier === tier);
      const b3Group = okB3.filter((m) => m.tier === tier);
      const b1Group = okB1.filter((m) => m.tier === tier);
      const b1Spd = medianOf(
        b1Group.map((m) => m.singleElement!.before!.medianMs / Math.max(m.singleElement!.after!.medianMs, 0.001)),
      );
      const b2Spd = medianOf(
        group.map(
          (m) =>
            m.consolidatedAndBulk!.before!.descriptorTotalMs /
            Math.max(m.consolidatedAndBulk!.after!.descriptorTotalMs, 0.001),
        ),
      );
      const b2TotalB = sumOf(group.map((m) => m.consolidatedAndBulk!.before!.descriptorBytes));
      const b2TotalA = sumOf(group.map((m) => m.consolidatedAndBulk!.after!.descriptorBytes));
      const b3Spd =
        b3Group.length > 0
          ? `${medianOf(b3Group.map((m) => m.consolidatedAndBulk!.before!.bulk!.bulkLoadMs / Math.max(m.consolidatedAndBulk!.after!.bulk!.bulkLoadMs, 0.001))).toFixed(2)}x`
          : "-";
      const b3TotalDelta =
        b3Group.length > 0
          ? fmtBytesAndPctDelta(
              sumOf(b3Group.map((m) => m.consolidatedAndBulk!.before!.bulk!.outputBytes)),
              sumOf(b3Group.map((m) => m.consolidatedAndBulk!.after!.bulk!.outputBytes)),
            )
          : "-";
      const dupB = medianOf(group.map((m) => m.consolidatedAndBulk!.before!.duplication.avgDuplicateFieldsPerClass));
      const dupA = medianOf(group.map((m) => m.consolidatedAndBulk!.after!.duplication.avgDuplicateFieldsPerClass));
      lines.push(
        `| ${tier} | ${group.length} | ${b1Spd.toFixed(2)}x | ${b2Spd.toFixed(2)}x | ${fmtBytesAndPctDelta(b2TotalB, b2TotalA)} | ${b3Spd} | ${b3TotalDelta} | ${dupB.toFixed(1)} -> ${dupA.toFixed(1)} |`,
      );
    }
    lines.push("");
  }

  // Benchmark 1 table
  if (anyB1.length > 0) {
    lines.push("## Benchmark 1: Single-element initial property grid load (per-element)");
    lines.push("");
    lines.push(
      "| iModel | Size | Sample (rel/fill) | Before med | After med | Speedup | Queries (B -> A) | Visible fields (B -> A) |",
    );
    lines.push("| --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of anyB1) {
      const b1 = m.singleElement!;
      const b = b1.before;
      const a = b1.after;
      lines.push(
        `| ${shortName(m.name)} | ${fmtBytes(m.fileSizeBytes)} | ${b1.relatedCount}/${b1.fallbackCount} | ${b ? fmtMs(b.medianMs) : (b1.beforeError ?? "ERR")} | ${a ? fmtMs(a.medianMs) : (b1.afterError ?? "ERR")} | ${b && a ? fmtSpeedup(b.medianMs, a.medianMs) : "-"} | ${b ? (b.totalQueries / b1.sampleCount).toFixed(1) : "ERR"} -> ${a ? (a.totalQueries / b1.sampleCount).toFixed(1) : "ERR"} | ${b ? b.meanVisibleFields.toFixed(0) : "ERR"} -> ${a ? a.meanVisibleFields.toFixed(0) : "ERR"} |`,
      );
    }
    lines.push("");
  }

  // Benchmark 2+3a: Consolidated descriptor
  if (anyB3.length > 0) {
    lines.push("## Benchmark 2: Consolidated `BisCore.PhysicalElement` descriptor");
    lines.push("");
    lines.push(
      "| iModel | Time B | Time A | Speedup | JSON B | JSON A | Size delta | Fields (B -> A) | Related fields (B -> A) |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of anyB3) {
      const { before, after, beforeError, afterError } = m.consolidatedAndBulk!;
      lines.push(
        `| ${shortName(m.name)} | ${before ? fmtMs(before.descriptorTotalMs) : (beforeError ?? "ERR")} | ${after ? fmtMs(after.descriptorTotalMs) : (afterError ?? "ERR")} | ${before && after ? fmtSpeedup(before.descriptorTotalMs, after.descriptorTotalMs) : "-"} | ${before ? fmtBytes(before.descriptorBytes) : "ERR"} | ${after ? fmtBytes(after.descriptorBytes) : "ERR"} | ${before && after ? fmtBytesAndPctDelta(before.descriptorBytes, after.descriptorBytes) : "-"} | ${before ? before.totalFieldCount : "ERR"} -> ${after ? after.totalFieldCount : "ERR"} | ${before ? before.relatedFieldCount : "ERR"} -> ${after ? after.relatedFieldCount : "ERR"} |`,
      );
    }
    lines.push("");

    // Benchmark 3b: Bulk load 50k physical elements
    lines.push(`## Benchmark 3: Bulk load up to ${report.itemLimit.toLocaleString()} \`BisCore.PhysicalElement\`s`);
    lines.push("");
    lines.push("| iModel | Items | Time B | Time A | Speedup | Output B | Output A | Size delta | Queries (B -> A) |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of anyB3) {
      const { before, after, beforeError, afterError } = m.consolidatedAndBulk!;
      const bBulk = before?.bulk;
      const aBulk = after?.bulk;
      const bErr = before?.bulkError ?? beforeError ?? "ERR";
      const aErr = after?.bulkError ?? afterError ?? "ERR";
      const items = bBulk?.itemsLoaded ?? aBulk?.itemsLoaded ?? 0;
      lines.push(
        `| ${shortName(m.name)} | ${items.toLocaleString()} | ${bBulk ? fmtMs(bBulk.bulkLoadMs) : bErr} | ${aBulk ? fmtMs(aBulk.bulkLoadMs) : aErr} | ${bBulk && aBulk ? fmtSpeedup(bBulk.bulkLoadMs, aBulk.bulkLoadMs) : "-"} | ${bBulk ? fmtBytes(bBulk.outputBytes) : "ERR"} | ${aBulk ? fmtBytes(aBulk.outputBytes) : "ERR"} | ${bBulk && aBulk ? fmtBytesAndPctDelta(bBulk.outputBytes, aBulk.outputBytes) : "-"} | ${bBulk ? bBulk.bulkQueryCount : "ERR"} -> ${aBulk ? aBulk.bulkQueryCount : "ERR"} |`,
      );
    }
    lines.push("");

    // Benchmark 3c: Property label duplication
    lines.push("## Property duplication (by `field.label` on consolidated descriptor)");
    lines.push("");
    lines.push(
      "| iModel | Visible fields (B -> A) | Distinct labels (B -> A) | Dup fields (B -> A) | Dup rate (B -> A) | Avg dup/class (B -> A) | Max dup/class (B -> A) |",
    );
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const m of anyB3) {
      const bd = m.consolidatedAndBulk!.before?.duplication;
      const ad = m.consolidatedAndBulk!.after?.duplication;
      lines.push(
        `| ${shortName(m.name)} | ${bd ? bd.visibleFieldCount : "ERR"} -> ${ad ? ad.visibleFieldCount : "ERR"} | ${bd ? bd.distinctLabelCount : "ERR"} -> ${ad ? ad.distinctLabelCount : "ERR"} | ${bd ? bd.duplicateFieldCount : "ERR"} -> ${ad ? ad.duplicateFieldCount : "ERR"} | ${bd ? `${bd.duplicationRatePct.toFixed(1)}%` : "ERR"} -> ${ad ? `${ad.duplicationRatePct.toFixed(1)}%` : "ERR"} | ${bd ? bd.avgDuplicateFieldsPerClass.toFixed(1) : "ERR"} -> ${ad ? ad.avgDuplicateFieldsPerClass.toFixed(1) : "ERR"} | ${bd ? bd.maxDuplicateFieldsPerClass : "ERR"} -> ${ad ? ad.maxDuplicateFieldsPerClass : "ERR"} |`,
      );
    }
    lines.push("");
  }

  if (failed.length > 0) {
    lines.push("## Errors");
    lines.push("");
    for (const m of failed) {
      lines.push(`- **${m.name}**: ${m.error}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
