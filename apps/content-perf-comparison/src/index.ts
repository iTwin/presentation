/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _nativeDb, IModelHost, SnapshotDb } from "@itwin/core-backend";
import { Logger, LogLevel } from "@itwin/core-bentley";
import { runBenchmark1ForMode, runConsolidatedAndBulkForMode, warmupPipeline } from "./Benchmarks.js";
import { loadDatasets } from "./Datasets.js";
import { writeReport } from "./Report.js";
import { selectBenchmark1Elements } from "./Sampling.js";

import type { Benchmark1ModeResult, ConsolidatedAndBulkModeResult, Mode } from "./Benchmarks.js";
import type { ComparisonReport, IModelBenchmarkReport } from "./Report.js";
import type { ElementSampleResult } from "./Sampling.js";

interface CliOptions {
  configPath: string;
  datasetsDir: string;
  outputDir: string;
  filter?: RegExp;
  sampleSize: number;
  itemLimit: number;
  resume: boolean;
  timeoutMinutes: number;
  workerFilePath?: string;
  workerMode?: Mode;
  workerSampleFile?: string;
  workerResultFile?: string;
}

interface WorkerOutput {
  singleElement?: Benchmark1ModeResult;
  singleElementError?: string;
  consolidatedAndBulk?: ConsolidatedAndBulkModeResult;
  consolidatedAndBulkError?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    configPath: "/home/grigas/datasets/config.json",
    datasetsDir: "/home/grigas/datasets",
    outputDir: path.resolve(process.cwd(), "output"),
    sampleSize: 10,
    itemLimit: 50_000,
    resume: false,
    timeoutMinutes: 20,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config" && argv[i + 1]) {
      options.configPath = argv[++i];
    } else if (arg === "--datasets-dir" && argv[i + 1]) {
      options.datasetsDir = argv[++i];
    } else if (arg === "--output-dir" && argv[i + 1]) {
      options.outputDir = path.resolve(argv[++i]);
    } else if (arg === "--filter" && argv[i + 1]) {
      options.filter = new RegExp(argv[++i], "i");
    } else if (arg === "--sample-size" && argv[i + 1]) {
      options.sampleSize = Number.parseInt(argv[++i], 10);
    } else if (arg === "--item-limit" && argv[i + 1]) {
      options.itemLimit = Number.parseInt(argv[++i], 10);
    } else if (arg === "--timeout-minutes" && argv[i + 1]) {
      options.timeoutMinutes = Number.parseFloat(argv[++i]);
    } else if (arg === "--resume") {
      options.resume = true;
    } else if (arg === "--worker-file" && argv[i + 1]) {
      options.workerFilePath = argv[++i];
    } else if (arg === "--worker-mode" && argv[i + 1]) {
      options.workerMode = argv[++i] as Mode;
    } else if (arg === "--worker-sample" && argv[i + 1]) {
      options.workerSampleFile = argv[++i];
    } else if (arg === "--worker-result" && argv[i + 1]) {
      options.workerResultFile = argv[++i];
    }
  }
  return options;
}

function loadExistingResults(outputDir: string): Map<string, IModelBenchmarkReport> {
  const map = new Map<string, IModelBenchmarkReport>();
  const resultsPath = path.join(outputDir, "results.json");
  if (!fs.existsSync(resultsPath)) {
    return map;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(resultsPath, "utf8")) as ComparisonReport;
    for (const entry of parsed.imodels) {
      if (
        !entry.error &&
        entry.singleElement?.before &&
        entry.singleElement.after &&
        entry.consolidatedAndBulk?.before?.bulk &&
        entry.consolidatedAndBulk.after?.bulk
      ) {
        map.set(entry.name, entry);
      }
    }
  } catch {
    // Ignore corrupt previous file.
  }
  return map;
}

async function runWorker(options: CliOptions): Promise<void> {
  const filePath = options.workerFilePath!;
  const mode = options.workerMode!;
  const sample = JSON.parse(fs.readFileSync(options.workerSampleFile!, "utf8")) as ElementSampleResult;
  const resultFile = options.workerResultFile!;

  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.None);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "content-perf-worker-"));
  await IModelHost.startup({ cacheDir });
  const output: WorkerOutput = {};
  let imodel: SnapshotDb | undefined;
  try {
    imodel = SnapshotDb.openFile(filePath);
    // Raise ConcurrentQuery's default 60s time quota so full-table scans on 16-32 GB XL iModels complete.
    imodel[_nativeDb].concurrentQueryResetConfig({ globalQuota: { time: 600 } });
    await warmupPipeline(imodel, sample);
    try {
      output.singleElement = await runBenchmark1ForMode(imodel, sample, mode);
    } catch (error) {
      output.singleElementError = error instanceof Error ? error.message : String(error);
    }
    // Persist B1 immediately so even if B3 OOMs, B1 result survives!
    fs.writeFileSync(resultFile, JSON.stringify(output), "utf8");
    try {
      output.consolidatedAndBulk = await runConsolidatedAndBulkForMode(
        imodel,
        mode,
        options.itemLimit,
        (descResult) => {
          output.consolidatedAndBulk = descResult;
          fs.writeFileSync(resultFile, JSON.stringify(output), "utf8");
        },
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (output.consolidatedAndBulk) {
        output.consolidatedAndBulk.bulkError = msg;
      } else {
        output.consolidatedAndBulkError = msg;
      }
    }
    fs.writeFileSync(resultFile, JSON.stringify(output), "utf8");
  } finally {
    imodel?.close();
    await IModelHost.shutdown();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

function invokeWorker(props: {
  scriptPath: string;
  filePath: string;
  mode: Mode;
  sampleFile: string;
  resultFile: string;
  itemLimit: number;
  timeoutMs: number;
}): WorkerOutput {
  const { scriptPath, filePath, mode, sampleFile, resultFile, itemLimit, timeoutMs } = props;
  if (fs.existsSync(resultFile)) {
    fs.rmSync(resultFile, { force: true });
  }
  const proc = spawnSync(
    process.execPath,
    [
      "--max-old-space-size=6144",
      "--expose-gc",
      scriptPath,
      "--worker-file",
      filePath,
      "--worker-mode",
      mode,
      "--worker-sample",
      sampleFile,
      "--worker-result",
      resultFile,
      "--item-limit",
      String(itemLimit),
    ],
    { timeout: timeoutMs, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  const partial: WorkerOutput = fs.existsSync(resultFile)
    ? (JSON.parse(fs.readFileSync(resultFile, "utf8")) as WorkerOutput)
    : {};
  if (proc.status === 0 && !proc.signal) {
    return partial;
  }
  const stderr = proc.stderr || "";
  let reason: string;
  if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
    reason = `TIMEOUT (>${Math.round(timeoutMs / 60_000)}m)`;
  } else if (stderr.includes("heap out of memory") || proc.status === 134 || proc.signal === "SIGABRT") {
    reason = "OOM (>6GB heap)";
  } else {
    reason = `CRASH (exit=${proc.status ?? "null"}, signal=${proc.signal ?? "none"})`;
  }
  if (!partial.singleElement && !partial.singleElementError) {
    partial.singleElementError = reason;
  }
  if (partial.consolidatedAndBulk && !partial.consolidatedAndBulk.bulk && !partial.consolidatedAndBulk.bulkError) {
    partial.consolidatedAndBulk.bulkError = reason;
  } else if (!partial.consolidatedAndBulk && !partial.consolidatedAndBulkError) {
    partial.consolidatedAndBulkError = reason;
  }
  return partial;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.workerFilePath && options.workerMode && options.workerSampleFile && options.workerResultFile) {
    await runWorker(options);
    return;
  }

  const scriptPath = fileURLToPath(import.meta.url);
  const datasets = loadDatasets({
    configPath: options.configPath,
    datasetsDir: options.datasetsDir,
    filter: options.filter,
  });
  console.log(
    `[info] Loaded ${datasets.length} dataset(s) from ${options.configPath} (sampleSize=${options.sampleSize}, itemLimit=${options.itemLimit}, timeout=${options.timeoutMinutes}m/mode)`,
  );

  const existing = options.resume ? loadExistingResults(options.outputDir) : new Map<string, IModelBenchmarkReport>();
  const resultsByName = new Map<string, IModelBenchmarkReport>(existing);

  const persist = () => {
    const report: ComparisonReport = {
      generatedAt: new Date().toISOString(),
      itemLimit: options.itemLimit,
      sampleSize: options.sampleSize,
      imodels: [...resultsByName.values()].sort((a, b) => a.fileSizeBytes - b.fileSizeBytes),
    };
    writeReport(options.outputDir, report);
  };

  Logger.initializeToConsole();
  Logger.setLevelDefault(LogLevel.None);
  const parentCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "content-perf-parent-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "content-perf-work-"));
  await IModelHost.startup({ cacheDir: parentCacheDir });

  try {
    for (const [index, dataset] of datasets.entries()) {
      if (resultsByName.has(dataset.name)) {
        console.log(`[${index + 1}/${datasets.length}] Skipping already completed: ${dataset.name}`);
        continue;
      }
      const order: readonly [Mode, Mode] = index % 2 === 0 ? ["before", "after"] : ["after", "before"];
      console.log(
        `\n[${index + 1}/${datasets.length}] Running: ${dataset.name} (${(dataset.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB, order=${order.join("->")})`,
      );

      try {
        // Sample 10 elements in parent, close SnapshotDb before spawning workers so SQLite handles don't overlap.
        let sample: ElementSampleResult;
        const imodel = SnapshotDb.openFile(dataset.filePath);
        try {
          imodel[_nativeDb].concurrentQueryResetConfig({ globalQuota: { time: 600 } });
          sample = await selectBenchmark1Elements(imodel, options.sampleSize);
        } finally {
          imodel.close();
        }
        console.log(
          `  Sampled ${sample.elements.length} element(s) (${sample.relatedCount} related, ${sample.fallbackCount} fallback: ${JSON.stringify(sample.bucketCounts)})`,
        );

        const sampleFile = path.join(workDir, "sample.json");
        fs.writeFileSync(sampleFile, JSON.stringify(sample), "utf8");

        const modeOutputs: Partial<Record<Mode, WorkerOutput>> = {};
        for (const mode of order) {
          const resultFile = path.join(workDir, `result-${mode}.json`);
          console.log(`  -> worker [${mode}] starting...`);
          modeOutputs[mode] = invokeWorker({
            scriptPath,
            filePath: dataset.filePath,
            mode,
            sampleFile,
            resultFile,
            itemLimit: options.itemLimit,
            timeoutMs: Math.round(options.timeoutMinutes * 60_000),
          });
        }

        const bOut = modeOutputs.before!;
        const aOut = modeOutputs.after!;
        const singleElement = {
          sampleCount: sample.elements.length,
          relatedCount: sample.relatedCount,
          fallbackCount: sample.fallbackCount,
          bucketCounts: sample.bucketCounts as Record<string, number>,
          before: bOut.singleElement,
          after: aOut.singleElement,
          beforeError: bOut.singleElementError,
          afterError: aOut.singleElementError,
        };
        const consolidatedAndBulk = {
          targetClass: "BisCore.PhysicalElement" as const,
          itemLimit: options.itemLimit,
          before: bOut.consolidatedAndBulk,
          after: aOut.consolidatedAndBulk,
          beforeError: bOut.consolidatedAndBulkError,
          afterError: aOut.consolidatedAndBulkError,
        };

        console.log(
          `  B1 single-element median: ${bOut.singleElement ? `${bOut.singleElement.medianMs.toFixed(1)}ms` : bOut.singleElementError} -> ${aOut.singleElement ? `${aOut.singleElement.medianMs.toFixed(1)}ms` : aOut.singleElementError}`,
        );
        console.log(
          `  B2 descriptor: ${bOut.consolidatedAndBulk ? `${bOut.consolidatedAndBulk.descriptorTotalMs.toFixed(1)}ms (${(bOut.consolidatedAndBulk.descriptorBytes / 1024).toFixed(1)}KB)` : bOut.consolidatedAndBulkError} -> ${aOut.consolidatedAndBulk ? `${aOut.consolidatedAndBulk.descriptorTotalMs.toFixed(1)}ms (${(aOut.consolidatedAndBulk.descriptorBytes / 1024).toFixed(1)}KB)` : aOut.consolidatedAndBulkError}`,
        );
        const bBulk = bOut.consolidatedAndBulk?.bulk;
        const aBulk = aOut.consolidatedAndBulk?.bulk;
        console.log(
          `  B3 bulk: ${bBulk ? `${bBulk.bulkLoadMs.toFixed(1)}ms (${(bBulk.outputBytes / (1024 * 1024)).toFixed(2)}MB, ${bBulk.itemsLoaded} items)` : (bOut.consolidatedAndBulk?.bulkError ?? bOut.consolidatedAndBulkError)} -> ${aBulk ? `${aBulk.bulkLoadMs.toFixed(1)}ms (${(aBulk.outputBytes / (1024 * 1024)).toFixed(2)}MB, ${aBulk.itemsLoaded} items)` : (aOut.consolidatedAndBulk?.bulkError ?? aOut.consolidatedAndBulkError)}`,
        );

        resultsByName.set(dataset.name, {
          name: dataset.name,
          tier: dataset.tier,
          iModelId: dataset.iModelId,
          fileSizeBytes: dataset.fileSizeBytes,
          completedAt: new Date().toISOString(),
          singleElement,
          consolidatedAndBulk,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`  [ERROR] ${dataset.name}: ${message}`);
        resultsByName.set(dataset.name, {
          name: dataset.name,
          tier: dataset.tier,
          iModelId: dataset.iModelId,
          fileSizeBytes: dataset.fileSizeBytes,
          completedAt: new Date().toISOString(),
          error: message,
        });
      } finally {
        persist();
      }
    }

    console.log(`\n[done] Wrote report to ${path.join(options.outputDir, "report.md")}`);
  } finally {
    await IModelHost.shutdown();
    fs.rmSync(parentCacheDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
