# Property loading and navigation experiment

The [`experiment/navigation-properties`](https://github.com/iTwin/presentation/tree/experiment/navigation-properties) branch keeps the property grid focused on the selected element. Users can follow links to related elements and browse their properties without changing the app's selection.

## UX changes

### Navigation links replace inline related properties

The grid used to mix properties from type definitions, represented elements, and groups with the selected element's own properties. It no longer loads those uncategorized properties inline. Instead, users can follow direct links such as **Category**, **Model**, **Parent**, **Type Definition**, and **Physical Material**.

![Before: related properties inline. After: direct links.](./property-loading-experiment-media/01-navigation-comparison.png)

Each element link shows the target's icon, name, and class. This helps tell apart elements with the same name, such as a model and its partition. The tooltip shows the full name and what clicking does. External links have their own icon, show the URL in the tooltip, and open in a new tab.

![Link with a type icon, class label, and tooltip](./property-loading-experiment-media/05-after-link-tooltip.png)

### Navigation history and app selection

Following a link leaves the tree and viewport selection alone. Use **Back** to retrace one step or open **Navigation history** to jump to an earlier element. Each entry shows how you got there, with labels such as "Is in" and "Is contained by."

**Select in app** updates the app's selection without clearing the history. The **Selected in app** badge marks the item that matches that selection.

![Following links and opening navigation history](./property-loading-experiment-media/04-after-navigation-history.gif)

### Element types in the header

The header shows the active element's icon, name, and class next to **Settings**. For a multi-selection, it shows how many elements are selected and names up to two classes. With three or more classes, it shows the number of types instead. If more than one class is selected, open the subtitle by keyboard, mouse, or touch to see a count for each class. The class summary also appears in navigation history and the **Back** tooltip.

![Class counts for a multi-selection](./property-loading-experiment-media/04-after-multiselect-classes.png)

### A separate Relationships tab

Direct links stay on **Properties**, where users can also edit them. **Relationships** groups direct links, incoming and outgoing references, and primary `BisCore` relationships such as model contents and child elements. A **Links** group appears only when the element has attached URL links. URL-valued properties stay on **Properties**. The app remembers the active tab as users follow links and queries relationships only when that tab is open.

| Before | After: Relationships tab for a basic wall |
| --- | --- |
| ![Before: no Relationships tab](./property-loading-experiment-media/01-before-flattened.png) | ![After: dedicated Relationships tab](./property-loading-experiment-media/02-after-wall-relationships.png) |

The tab opens with groups expanded if there are four or fewer. With five or more, it waits until you expand a group to load its elements. Each group loads 10 items at a time and offers **Load more** and a retry if loading fails. At six or more groups, users can sort by name or count and collapse them all.

| Before: Physical Model | After: 59 collapsed groups, 6,645 relationships |
| --- | --- |
| ![Physical Model without reverse relationships](./property-loading-experiment-media/03-before-relationships-hub.png) | ![Relationships tab with 59 collapsed groups](./property-loading-experiment-media/03-after-relationships-hub.png) |

### Search on both tabs

**Properties** searches loaded category names, property labels, and values, including link names. Use `Enter` or `Shift+Enter` to move between matches and `Escape` to clear the search.

**Relationships** filters group names as you type and waits for a pause before querying related elements and attached links. Use **Search group** to limit the search to one group. Both tabs highlight matches.

| Property search | Relationship search |
| --- | --- |
| ![Property matches with count and highlighting](./property-loading-experiment-media/07-after-property-search.png) | ![Searching relationship groups and elements](./property-loading-experiment-media/03-after-relationships-hub.gif) |

### Navigation and URL editors

The navigation picker shows the current target's icon, name, and class. Open it to search for targets allowed by the schema. You can change a required value such as **Category**, but you can't clear it.

**Go to** opens the current target, even on read-only rows such as **Model** and **Parent**. The button is disabled if the field is empty. Fields the schema marks as `URI` or `URL`, such as **Model Source > Path**, have a separate button to open the link.

| Navigation pickers and Go to | Searching for a target |
| --- | --- |
| ![Navigation pickers and Go to buttons](./property-loading-experiment-media/06-after-editing-picker.png) | ![Searching the navigation picker](./property-loading-experiment-media/06-after-editing-picker.gif) |

## Performance comparison

The property grid loaded faster in 37 of 39 iModels. Skipping five or six checks for related data per element cut query counts by 22% to 31% across the three groups below.

Bulk loading saw the biggest gains on iModels with many related fields. On Model 6, a Revit iModel with 42,315 elements and about 900 concrete types, it dropped from 620.82 s and 16,558 queries to 12.08 s and 388 queries. The old load hit SQLite's 64-table join limit and had to split each 1,000-element page across 387 queries.

### How we tested

We compared `compactRelatedElements: false` (before) with `true` (after) in `apps/content-perf-comparison`. All 39 iModels, ranging from 1.5 MB to 32.3 GB, finished without timeouts or out-of-memory errors. Each mode ran in its own process with `gc()` and fresh `imodelAccess`.

1. **B1: Property grid load.** We loaded 10 elements per iModel, one at a time. We picked elements with related properties first, then filled the sample with elements that had many properties.
2. **B2: Descriptor.** We measured the time to build a single `BisCore.PhysicalElement` descriptor, its JSON size, and how often property labels repeated.
3. **B3: Bulk load.** We timed streaming up to 50,000 `BisCore.PhysicalElement` items without an ID filter and measured their total JSON size.

The tables group iModels by how many related fields the switch removed from the descriptor. For median speedups and changes, we compare before with after for each iModel first, then take the median.

### Load time and query count

| Related fields removed | B1 median load time | B1 queries per element | B2 median build time | B3 median load time |
| --- | ---: | ---: | ---: | ---: |
| 20 or more, 9 iModels | 46.5 ms -> 25.0 ms (1.66x) | 31.7 -> 21.3 (-30.4%) | 641.6 ms -> 515.7 ms (1.67x) | 5.54 s -> 2.71 s (2.11x) |
| 1 to 19, 6 iModels | 60.5 ms -> 39.2 ms (1.23x) | 28.5 -> 20.1 (-30.6%) | 57.88 s -> 56.35 s (1.00x) | 82.00 s -> 81.23 s (1.03x) |
| None, 24 iModels | 19.1 ms -> 15.0 ms (1.28x) | 25.3 -> 19.3 (-22.4%) | 1.76 s -> 1.88 s (0.99x) | 3.77 s -> 3.75 s (1.01x) |
| **All 39 iModels** | **31.0 ms -> 20.2 ms (1.32x)** | **26.1 -> 20.6 (-27.5%)** | **2.43 s -> 1.43 s (1.09x)** | **4.75 s -> 3.83 s (1.04x)** |

### JSON size

Across the nine iModels that dropped 20 or more fields, descriptors shrank by 56% and bulk output by 27%. Models 8 and 9 saw almost no change in bulk output size. Their first 50,000 items had no `TypeDefinition` values, but skipping the joins still made both loads faster.

| Related fields removed | B2 median descriptor size | B2 total descriptor size | B3 median size change | B3 total output size |
| --- | ---: | ---: | ---: | ---: |
| 20 or more, 9 iModels | 4.94 MB -> 1.83 MB (-3.19 MB / -58.1%) | 103.53 MB -> 45.53 MB (-58.00 MB / -56.0%) | -5.66 MB (-29.0%) | 1,078.22 MB -> 788.91 MB (-289.31 MB / -26.8%) |
| 1 to 19, 6 iModels | 12.55 MB -> 12.54 MB (-10.3 KB / -0.1%) | 77.44 MB -> 77.37 MB (-75.0 KB / -0.1%) | -2.1 KB (-0.0%) | 771.69 MB -> 770.86 MB (-850.0 KB / -0.1%) |
| None, 24 iModels | 26.1 KB -> 26.1 KB (+18 B / +0.1%) | 21.68 MB -> 21.69 MB (+433 B / +0.0%) | 0 B (+0.0%) | 3,098.24 MB -> 3,098.24 MB (0 B / +0.0%) |
| **All 39 iModels** | **1.96 MB -> 998.8 KB (+18 B / +0.0%)** | **202.66 MB -> 144.58 MB (-58.07 MB / -28.7%)** | **0 B (+0.0%)** | **4,948.16 MB -> 4,658.02 MB (-290.14 MB / -5.9%)** |

### Duplicate property labels

For those nine iModels, the median fell from 11.2 to 1.3 duplicate labels per class. The remaining duplicates in Models 3 and 9 came from aspects on the elements themselves, which the experiment keeps. The IFC connector repeated fitting labels across 18 custom-parameter aspects in Model 3. In Model 9, the DWG connector repeated block attribute labels across 32 aspects, leaving 370 duplicates out of 507 fields on `Generic.PhysicalObject`.

### Results for the nine iModels that dropped 20 or more fields

| iModel | B1 median (ms) | B2 build time | B2 size change | B3 load time | B3 size change | Avg. duplicate labels per class |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Model 1 (S, 19 MB) | 32.9 -> 21.8 (1.51x) | 186 -> 100ms (1.87x) | -1.50 MB (-60.5%) | 459 -> 266ms (1.72x) | -3.42 MB (-38.8%) | 5.9 -> 1.3 |
| Model 2 (S, 28 MB) | 27.3 -> 16.1 (1.69x) | 71 -> 35ms (2.03x) | -95.0 KB (-62.5%) | 274 -> 241ms (1.14x) | -5.66 MB (-47.4%) | 13.5 -> 0.0 |
| Model 3 (M, 45 MB) | 49.3 -> 29.7 (1.66x) | 642 -> 516ms (1.24x) | -3.19 MB (-64.6%) | 6.16 -> 2.88s (2.14x) | -48.68 MB (-26.6%) | 70.9 -> 15.5 |
| Model 4 (M, 56 MB) | 44.2 -> 30.9 (1.43x) | 431 -> 283ms (1.52x) | -3.76 MB (-65.8%) | 1.98 -> 0.94s (2.11x) | -18.88 MB (-30.8%) | 11.2 -> 4.3 |
| Model 5 (M, 62 MB) | 47.5 -> 33.8 (1.40x) | 819 -> 627ms (1.31x) | -4.05 MB (-57.8%) | 5.54 -> 2.71s (2.04x) | -54.82 MB (-29.0%) | 13.4 -> 4.5 |
| Model 6 (L, 345 MB) | 49.6 -> 26.9 (1.84x) | 4.30 -> 2.57s (1.67x) | -36.73 MB (-56.0%) | 620.82 -> 12.08s (51.37x) | -155.57 MB (-38.1%) | 6.5 -> 0.6 |
| Model 7 (M, 460 MB) | 46.5 -> 25.0 (1.86x) | 234 -> 126ms (1.86x) | -1.31 MB (-58.1%) | 1.33 -> 0.89s (1.50x) | -2.24 MB (-21.2%) | 5.1 -> 1.0 |
| Model 8 (L, 1.1 GB) | 31.0 -> 19.8 (1.57x) | 1.06 -> 1.43s (0.74x) | -5.22 MB (-45.7%) | 10.51 -> 4.60s (2.28x) | 0 B (+0.0%) | 3.5 -> 1.1 |
| Model 9 (XL, 19.5 GB) | 85.7 -> 20.2 (4.25x) | 3.01 -> 1.26s (2.40x) | -2.16 MB (-54.1%) | 38.58 -> 8.85s (4.36x) | -44.3 KB (-0.0%) | 51.9 -> 12.9 |

## StrataKit Substrate experience

We couldn't prototype with the Substrate starter app. `npm install` failed, and after we fixed the dependency errors, the app still showed a blank screen. The docs didn't explain how to reach the Concierge. When asked to load OpenSite+ and make a prototype, it pointed us to Strata Forge instead.

Using `@stratakit/mui` and `@stratakit/icons` directly in `test-app` worked. Real iModels exposed large relationship groups, expensive queries, schema rules the picker had to enforce, and property grid editing bugs.

Substrate's docs were most useful once we had working code. Automated design and accessibility reviews found more than 50 issues, including low contrast, duplicate IDs, incorrect focus order, and link targets smaller than 24 px. The final review found no issues.

## Technical changes in dependencies

<details>
<summary>Package changes</summary>

`@itwin/presentation-content` added `compactRelatedElements` to control how related data loads. It exposes read-only `TypeDefinition` and `Parent` links on the element itself and omits `Parent` on document links. It loads incoming and outgoing references and attached `BisCore.UrlLink` records on demand, in pages. The picker uses constraints from derived relationship classes to determine valid targets and whether a value is required.

Benchmarking also exposed performance issues in `@itwin/presentation-content`:

- The row decoder now reads and stores only values present in each row. This removed 300 to 800 MB memory spikes per 1,000 elements and prevented out-of-memory errors on Model 6. In a separate run, Model 3's bulk output dropped from 11.3 GB to 182.9 MB and its load time from 83.6 s to 10.8 s.
- The query planner indexes selectors and caches class lookups. The decoder caches property readers and maps only populated navigation values. Page queries start with `IdSet` and `CROSS JOIN` the class so SQLite looks up page IDs instead of scanning the class. Together these changes cut Model 6's descriptor build from 50.1 s to 4.3 s in before mode, and its bulk load from 151.5 s to 12.1 s in after mode. In before mode, bulk loading dropped from about 42 min to 10.3 min on Model 6 and from 28.0 s to 5.5 s on Model 5.

Other packages:

- `@itwin/presentation-shared` added `required` to navigation descriptors and `roleLabel` to relationship constraints.
- `@itwin/presentation-core-interop` reads `roleLabel` from metadata and no longer sends the delayed `SELECT 1` when a reader closes.
- `@itwin/unified-selection-react` added `selectionLevel` so widgets can browse at level 1 without changing the app's selection at level 0.
- `@itwin/presentation-components` made `InstanceKeyValueRenderer` keyboard-focusable. It supports custom icons and tooltips, respects the selection level, and reuses the dynamic selection-context import.

</details>

<details>
<summary>Local dependency patch</summary>

The local copy of `@itwin/imodel-components-react` skips quantity formatting when a property has no value. Without that check, `KoqPropertyRenderer.js` throws on unset values.

</details>

<details>
<summary>App workarounds and code to move into packages</summary>

For `@itwin/components-react`, the app:

- Intercepts label clicks so the grid doesn't shrink 40 px navigation rows to 28 px when editing starts.
- Maps URI values to strings and marks them with `extendedData.isUri` so they use the intended editor. It supplies the missing navigation and URL editors and searches raw values when `displayValue` is missing.
- Keeps grid item keys stable so **Load more** doesn't flash the whole list. CSS overrides prevent indented labels from clipping and let non-primitive headers span both columns.

The app also widens `@stratakit/mui` tooltips beyond the default 196 px and overrides the focus outline on inline search inputs. The `BisCore` icon and class-label helpers and the selection history could move into the presentation packages for other apps to reuse.

</details>
