/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/**
 * Writes the benchmark suites affected by changes between `BASE_SHA` and `HEAD_SHA`, and whether any of them needs the
 * datasets, to GitHub Actions outputs.
 * All suites are selected when `BASE_SHA` is not set (e.g. manual runs).
 * Each suite contains its shard assignments, shared between base and head for PR comparisons.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";

// Package files that can affect benchmarks: everything except unit and component tests.
const PACKAGE_FILES =
  "{src/!(test)/**,src/*.ts,src/test/performance/**,package.json,tsconfig*.json,types.d.ts,vitest.config.ts}";

const COMMON_PATHS = [
  ".github/workflows/benchmark.yml",
  "package.json",
  `packages/{core-interop,shared,test-utilities}/${PACKAGE_FILES}`,
  "packages/performance-test-utilities/{src/**,tools/**,package.json,tsconfig.json}",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/getChangedBenchmarks.mjs",
  "tsconfig.json",
];

const SUITES = [
  // Each suite runs the `src/test/performance` tests of the package in `packageDir` across `shards` parallel jobs.
  {
    id: "content",
    name: "Content",
    packageDir: "packages/content",
    shards: 8,
    needsDatasets: true,
    paths: [`packages/content/${PACKAGE_FILES}`],
  },
  {
    id: "hierarchies",
    name: "Hierarchies",
    packageDir: "packages/hierarchies",
    shards: 4,
    needsDatasets: true,
    paths: [`packages/hierarchies/${PACKAGE_FILES}`],
  },
  {
    id: "hierarchies-react",
    name: "Hierarchies React",
    packageDir: "packages/hierarchies-react",
    shards: 1,
    needsBrowser: true,
    paths: [`packages/hierarchies-react/${PACKAGE_FILES}`],
  },
  {
    id: "tree-definitions",
    name: "Tree definitions",
    packageDir: "packages/tree-definitions",
    shards: 1,
    needsDatasets: true,
    paths: [`packages/{hierarchies,tree-definitions}/${PACKAGE_FILES}`],
  },
  {
    id: "unified-selection",
    name: "Unified selection",
    packageDir: "packages/unified-selection",
    shards: 2,
    needsDatasets: true,
    paths: [`packages/unified-selection/${PACKAGE_FILES}`],
  },
];

const { BASE_SHA: base, HEAD_SHA: head, EVENT_NAME: eventName, GITHUB_OUTPUT: output } = process.env;
// A zero SHA means there's no previous commit, e.g. when a branch is created.
let changedFiles;
if (base && !/^0+$/.test(base)) {
  const range = eventName === "pull_request" ? `${base}...${head}` : `${base}..${head}`;
  try {
    changedFiles = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", range], { encoding: "utf8" })
      .split("\0")
      .filter(Boolean);
  } catch (error) {
    if (eventName !== "push") {
      throw error;
    }
    console.warn(`Could not compare push commits ${range}: ${error.message}; running all benchmark suites.`);
  }
}

const suites = SUITES.filter(
  ({ paths }) =>
    !changedFiles || changedFiles.some((file) => [...COMMON_PATHS, ...paths].some((glob) => matchesGlob(file, glob))),
).map(({ id, name, packageDir, shards: requestedShards, needsBrowser = false, needsDatasets = false }) => {
  const testsDirectory = `${packageDir}/src/test/performance`;
  const headFiles = globSync(`${testsDirectory}/**/*.test.{ts,tsx}`);
  const baseFiles =
    eventName === "pull_request" && base
      ? execFileSync("git", ["ls-tree", "-r", "--name-only", base, "--", testsDirectory], { encoding: "utf8" })
          .split("\n")
          .filter((file) => /\.test\.tsx?$/.test(file))
      : [];
  const files = [...new Set([...headFiles, ...baseFiles])].sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new Error(`No benchmark test files found for suite "${id}".`);
  }
  const count = Math.min(requestedShards, files.length);
  return {
    id,
    name,
    packageName: JSON.parse(readFileSync(`${packageDir}/package.json`, "utf8")).name,
    packageDir,
    needsBrowser,
    needsDatasets,
    shards: Array.from({ length: count }, (_, index) => ({
      index: index + 1,
      files: files
        .filter((_file, fileIndex) => fileIndex % count === index)
        .map((file) => file.slice(`${packageDir}/`.length))
        .join(" "),
    })),
  };
});

console.log(`Changed benchmark suites: ${suites.map(({ name }) => name).join(", ") || "none"}`);
appendFileSync(output, `suites=${JSON.stringify(suites)}\n`);
appendFileSync(output, `needs-datasets=${suites.some(({ needsDatasets }) => needsDatasets)}\n`);
