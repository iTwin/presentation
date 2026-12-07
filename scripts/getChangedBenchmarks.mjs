/*---------------------------------------------------------------------------------------------
 * Copyright (c) Bentley Systems, Incorporated. All rights reserved.
 * See LICENSE.md in the project root for license terms and full copyright notice.
 *--------------------------------------------------------------------------------------------*/

/**
 * Writes the benchmark suites affected by changes between `BASE_SHA` and `HEAD_SHA` to a GitHub Actions output.
 * All suites are selected when `BASE_SHA` is not set (e.g. manual runs).
 * Each suite contains its shard assignments, shared between base and head for PR comparisons.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";

const PACKAGE_FILES = "{src/**,package.json,tsconfig*.json,types.d.ts,vitest.performance.config.ts}";

const COMMON_PATHS = [
  "packages/performance-test-utilities/{src/**,tools/**,package.json,tsconfig*.json}",
  "packages/{core-interop,shared,test-utilities}/{src/**,package.json,tsconfig*.json,types.d.ts}",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  ".github/workflows/benchmark.yml",
  "scripts/getChangedBenchmarks.mjs",
];

const SUITES = [
  // Each suite runs the `src/test/performance` tests of the package in `directory` across `shards` parallel jobs.
  // Browser suites don't use datasets.
  {
    id: "content",
    name: "Content",
    directory: "packages/content",
    shards: 8,
    paths: [`packages/content/${PACKAGE_FILES}`],
  },
  {
    id: "hierarchies",
    name: "Hierarchies",
    directory: "packages/hierarchies",
    shards: 4,
    paths: [`packages/hierarchies/${PACKAGE_FILES}`],
  },
  {
    id: "tree-definitions",
    name: "Tree definitions",
    directory: "packages/tree-definitions",
    shards: 1,
    paths: [`packages/{hierarchies,tree-definitions}/${PACKAGE_FILES}`],
  },
  {
    id: "unified-selection",
    name: "Unified selection",
    directory: "packages/unified-selection",
    shards: 2,
    paths: [`packages/unified-selection/${PACKAGE_FILES}`],
  },
  {
    id: "hierarchies-react",
    name: "Hierarchies React",
    directory: "packages/hierarchies-react",
    shards: 1,
    browser: true,
    paths: [`packages/hierarchies-react/${PACKAGE_FILES}`],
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
      // unit tests don't affect benchmarks, but performance tests do
      .filter(
        (file) =>
          file &&
          (!matchesGlob(file, "packages/*/src/test/**") || matchesGlob(file, "packages/*/src/test/performance/**")),
      );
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
).map(({ id, name, directory, shards: requestedShards, browser = false }) => {
  const testsDirectory = `${directory}/src/test/performance`;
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
    package: JSON.parse(readFileSync(`${directory}/package.json`, "utf8")).name,
    directory,
    browser,
    shards: Array.from({ length: count }, (_, index) => ({
      index: index + 1,
      files: files
        .filter((_file, fileIndex) => fileIndex % count === index)
        .map((file) => file.slice(`${directory}/`.length))
        .join(" "),
    })),
  };
});

console.log(`Changed benchmark suites: ${suites.map(({ name }) => name).join(", ") || "none"}`);
appendFileSync(output, `suites=${JSON.stringify(suites)}\n`);
