# Presentation performance test utilities

Test runner, reporting, datasets and CI tooling for the performance tests in each package's `src/test/performance` folder.

| Entry point                                        | Contents                                               |
| -------------------------------------------------- | ------------------------------------------------------ |
| `presentation-performance-test-utilities/backend`  | `initialize`/`terminate` for Node test setup files     |
| `presentation-performance-test-utilities/config`   | Vitest project options for performance tests           |
| `presentation-performance-test-utilities/datasets` | Generated test iModels                                 |
| `presentation-performance-test-utilities/reporter` | Vitest reporter that prints and saves the measurements |
| `presentation-performance-test-utilities/utils`    | `run` test runner, logger                              |

The [tools](./tools) folder has scripts that are run directly: dataset preparation and the CI benchmark comparison.

## Usage

| Suite             | Package                      | Environment           |
| ----------------- | ---------------------------- | --------------------- |
| Content           | `packages/content`           | Node, datasets        |
| Hierarchies       | `packages/hierarchies`       | Node, datasets        |
| Tree definitions  | `packages/tree-definitions`  | Node, datasets        |
| Unified selection | `packages/unified-selection` | Node, datasets        |
| Hierarchies React | `packages/hierarchies-react` | Chromium, no datasets |

Build this package from the repository root (`pnpm lage build --to presentation-performance-test-utilities`), then run `pnpm test:performance` in the tested package's directory. Set `BENCHMARK_OUTPUT_PATH` to also write the results in the GitHub benchmark action's JSON format. The hierarchies React tests need Chromium: `pnpm install-browsers`.

The Node test setup gives iModelHost its own temporary cache directory and removes it after shutdown, so concurrent runs don't share a locked profile. Prepare missing datasets before running concurrently in the same checkout.

To add performance tests to a package:

1. Add a `presentation-performance-test-utilities` dev dependency and put the tests in `src/test/performance`, next to the unit tests in `src/test/unit`.
2. Add a `<package>-performance` project to `vitest.config.ts` with `performanceTestProjectOptions` from `presentation-performance-test-utilities/config`. Node tests need a setup file that calls `initialize` and `terminate` from `presentation-performance-test-utilities/backend`, and `Datasets.initialize` from `presentation-performance-test-utilities/datasets` if they use the datasets.
3. Add a `test:performance` script that runs `vitest run --project <package>-performance --reporter=presentation-performance-test-utilities/reporter`.
4. Add a suite to [getChangedBenchmarks.mjs](../../scripts/getChangedBenchmarks.mjs).

## Measurement

The [test runner](./src/utils/TestUtilities.ts) measures the `test` callback, including its assertions. Dataset initialization, `setup`, and `cleanup` are outside the measurement. Test files run sequentially, as set by the [project options](./src/config/PerformanceTestProject.ts).

By default, each test runs once. Set `BENCHMARK_ITERATIONS=3` to report the fastest of three iterations and its blocking measurements. Setup and cleanup run only once, so each measured callback must repeat the intended work rather than return a cached result. The Node configuration enables explicit garbage collection, which runs before each timed iteration.

[MainThreadBlocksDetector.ts](./src/utils/MainThreadBlocksDetector.ts) measures delayed timer callbacks to detect main-thread blocking. [TestReporter.ts](./src/reporter/TestReporter.ts) prints durations and blocking statistics, and writes elapsed-time and, when measured, P95 blocking metrics in the GitHub benchmark action's JSON format when `BENCHMARK_OUTPUT_PATH` is set.

## Datasets

[Datasets.ts](./src/datasets/Datasets.ts) initializes the iModels in `./datasets`, creating or downloading any that are missing. All packages' performance tests share them. To prepare them without running benchmarks, build this package and run `pnpm prepare:datasets`. After changing a generator, delete the affected `.bim` files from `./datasets` and run `pnpm prepare:datasets` again.
Dataset preparation downloads Baytown first, then creates the missing iModels in a single process and logs each one's generation time. Set `RECREATE=true` to regenerate all of them.

## GitHub workflows

The [benchmark workflow](../../.github/workflows/benchmark.yml) runs on pull requests, pushes to `master` and manual dispatch:

1. [getChangedBenchmarks.mjs](../../scripts/getChangedBenchmarks.mjs) picks suites whose performance tests, package source, dependency manifests or TypeScript build configuration changed. Each suite runs the performance tests of one package. This package and the benchmark workflow affect all suites, as do shared, core-interop and test-utilities source changes. Hierarchies changes also affect tree definitions. Package unit tests, docs and API reports don't trigger benchmarks. Dependency lockfile and workspace configuration changes select all suites. Manual runs pick all suites. Content uses 8 shards, hierarchies 4, unified selection 2, and tree definitions and hierarchies React 1 each. Long content cases are in separate files so they can run on separate workers. Content item tests are grouped by operation, with file names such as `GetItems.Sorted.*`, `GetItems.RelatedProperties.*`, `GetItems.IdsFilter.*`, and `GetItems.Filters.*`.
2. The datasets get generated and cached before any benchmark starts. Separate jobs check the head and, on pull requests, base caches; generation jobs run only for cache misses. The cache key depends on the contents of the generators, test utilities and dependency lockfile. These jobs are skipped when none of the selected suites use the datasets; browser suites don't.
3. On pull requests, each shard builds the suite's package in both the exact base and PR head revisions on the same runner. The shard runs its assigned files in A/B/A/B/A/B order, with one measured iteration per test per invocation. [BenchmarkComparison.ts](./tools/BenchmarkComparison.ts) keeps each test's fastest duration and the blocking metrics from that same invocation.
4. The matrix assigns the union of base and head test files to shards. Each A/B invocation tags its results with a unique ID. Percentages are shown only when both measurements have the same invocation ID; benchmarks moved across shards retain their timings but have no percentage comparison. Tests present in only one revision are reported as new or removed, without a percentage comparison.
5. PR-only benchmark and comparison jobs combine shard results separately for base and head, then post one comparison comment per suite. Timings are rounded to whole milliseconds; percentages and status icons use unrounded values. Icons mark changes greater than both 10% and 50 ms as faster or slower, smaller changes as below threshold, and equal values as unchanged. Later runs update the same comment. The comparison is also available in the job summary; fork pull requests use only the summary because their tokens cannot write comments.
6. Separate benchmark and merge jobs handle `master` and manual runs. Each test still uses the fastest of three iterations with shared setup and cleanup. The merge job combines all suites into one result set, and a publishing job sends `master` results to the "Performance benchmark" history on `gh-pages`. PR comparisons never read or write that history.

Draft pull requests are skipped.

Pushes to a pull request don't cancel benchmarks on their own. When the pushed changes (compared to the previous PR head) don't touch anything that selects a suite, e.g. only docs changed, the run skips benchmarks and runs in progress continue, so the existing comparison stays current. Rebasing on or merging the base branch puts base changes into the pushed changes, so relevant base updates still rerun benchmarks. Otherwise the new run cancels earlier unfinished runs of the same pull request. Fork pull requests can't cancel runs, so their earlier runs finish.

### Publishing

The publishing job uses its `GITHUB_TOKEN` with `contents: write` to push benchmark history to `gh-pages`. The branch allows GitHub Actions to push, but blocks force pushes and deletions.
