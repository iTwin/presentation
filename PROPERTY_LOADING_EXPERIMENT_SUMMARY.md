# Property loading & navigation experiment summary

Summary of UX and technical changes made in the `experiment/navigation-properties` branch (`5a5598801..345ad67d3`).

---

## UX changes

### 1. Navigation links instead of flattened related-instance properties

- **Before:** Selecting an element eagerly loaded and flattened related-instance properties (such as `TypeDefinition`, represented elements, and group properties) directly into the element's property grid, while hiding the `TypeDefinition` and `Parent` navigation properties.
- **Now:** Uncategorized related-instance expansions are disabled, `TypeDefinition` and `Parent` are surfaced as navigation properties, and direct navigation properties (`Category`, `Model`, `Parent`, `Type Definition`, `Physical Material`) act as navigable links to their target instances.
- **Why:** Flattening related instances mixed another element's properties with the selected element's own properties, bloated queries, and made it unclear what belonged to which element.

| Before (`Initial` view) | After (`Changed` view, read-only) |
| --- | --- |
| ![Before: flattened related-instance properties](./property-loading-experiment-media/01-before-flattened.png) | ![After: direct navigation links](./property-loading-experiment-media/01-after-nav-links.png) |

### 2. Separate `Properties` and `Relationships` tabs

- **Before:** Related elements were mixed into a category inside the main property list alongside lower-priority categories, making them hard to discover and forcing users to scroll past dozens of properties.
- **Now:** A native StrataKit `Tabs` bar separates **Properties** from **Relationships (`N`)**. Direct navigation properties stay on **Properties** (where they can also be edited) and are mirrored alongside incoming/outgoing references, reverse BisCore navigation relationships, and URL links on **Relationships**. Switching tabs is sticky across navigation hops, and relationship queries defer until **Relationships** is opened.
- **Why:** Relationships became a primary navigation surface once related properties were no longer flattened; separating them into a dedicated tab makes them immediately discoverable and avoids firing relationship queries when the user only wants properties.

| Before (`Initial` view) | After (`Relationships` tab on a `Basic Wall`) |
| --- | --- |
| ![Before: no Relationships tab](./property-loading-experiment-media/01-before-flattened.png) | ![After: dedicated Relationships tab](./property-loading-experiment-media/02-after-wall-relationships.png) |

### 3. Searchable, collapsible relationship directory

- **Before:** Element references were loaded eagerly as a single flat list or nested multi-level struct, reverse navigation relationships (elements in a category, model contents, child elements, usages of a type or material) were missing, and high-cardinality elements with dozens of target classes were impossible to scan or search.
- **Now:** **Relationships** replaces `VirtualizedPropertyGrid` with a native StrataKit MUI panel (`Accordion`, `List`, `ListItemButton`, inline `Badge` counts) covering `ElementRefersToElements`, 9 reverse BisCore navigation relationships, direct navigation properties, and URL links. Groups with 4 or fewer total groups open expanded; elements with 5 or more groups open collapsed with zero eager element queries. Expanding a group lazily loads 10 items at a time with `Load more`, `Search group` (scoping via a removable `Chip`), and error retry. A single search input filters group names synchronously at 0ms while running consolidated debounced ECSQL searches across related elements and URL links, and a compact toolbar adds `Sort: A–Z` / `Sort: Count` and `Collapse all` when 6 or more groups are present.
- **Why:** Hubs like `PhysicalModel` can have 50+ target classes and thousands of related elements. Adaptive collapse avoids firing dozens of page queries on tab open, while unified class + element search lets users check whether a specific class or element is related in one step.

| Before (`Physical Model` in `Initial` view) | After (59 collapsed groups, 6,645 relationships) | After (sort, expand, and unified search) |
| --- | --- | --- |
| ![Before: Physical Model without reverse relationships](./property-loading-experiment-media/03-before-relationships-hub.png) | ![After: collapsed 59-group Relationships directory](./property-loading-experiment-media/03-after-relationships-hub.png) | ![After: Relationships hub sort, expand, and search flow](./property-loading-experiment-media/03-after-relationships-hub.gif) |

### 4. Element header, multi-selection class summary, navigation history, and `Select in app`

- **Before:** Clicking a navigation link replaced the app's primary selection (changing tree selection and viewport highlight/zoom) with no way to step back, multi-selection headers showed only a raw count with no type context, and the widget had only a plain title.
- **Now:** A fixed-height header shows the active instance's large `BisCore` icon, `subtitle-md` label, ECClass subtitle, and a settings button. Multi-selections show a class subtitle below `"N elements selected"` computed from already-loaded items: 1 class shows the class label and its `BisCore` icon, 2 classes show `"Class A, Class B"`, and 3+ classes show `"N types"`. For 2+ classes, the subtitle is a keyboard- and touch-accessible trigger showing a sorted count breakdown in a StrataKit `Tooltip` and click `Popover`, and the subtitle carries into navigation history and the Back tooltip. Underneath, a toolbar provides a split **Back** (`←`) + **Navigation history** (`⌄`) dropdown and a **Select in app** (`cursor-click`) button. Navigating through links writes to selection level `1` so the viewport and tree stay on level `0`; a muted blue (`color="info"`) `"Selected in app"` badge marks whichever item matches the app's primary selection, and **Select in app** promotes the current instance to level `0` without losing history.
- **Why:** Users need to follow chains of related elements without losing their place in the viewport/tree, and seeing the ECClass breakdown on multi-selection explains why only shared properties appear in the grid.

| After: navigation chain & history dropdown | After: multi-selection class breakdown popover |
| --- | --- |
| ![After: navigation history flow](./property-loading-experiment-media/04-after-navigation-history.gif) | ![After: multi-selection class breakdown](./property-loading-experiment-media/04-after-multiselect-classes.png) |

### 5. Rich navigation links, type icons, and tooltips

- **Before:** Navigation links rendered as plain unstyled `Anchor` elements with a generic `"Select element"` browser tooltip and no visual distinction from URLs or indication of target class.
- **Now:** Every instance link displays a `BisCore`-derived type icon, its label, and its target ECClass display label underneath, plus a wider Strata-styled tooltip showing icon, full label, class, and action hint. External URLs use a distinct external-link icon and open in a new tab with the destination URL in the tooltip.
- **Why:** Labels alone are often ambiguous (e.g. a model and its modeled partition share the same name); showing the type icon and ECClass removes guesswork before clicking.

![After: navigation link icon, target class subtitle, and structured Strata tooltip](./property-loading-experiment-media/05-after-link-tooltip.png)

### 6. Always-on editing mode (mock) with navigation & URI editors

- **Before:** The new-gen property grid was strictly read-only, had no editor for navigation (`instanceKey`) properties, and rendered URI-typed properties like `Model Source > Path` as plain text inputs when editing was enabled.
- **Now:** An in-memory mock editing toggle (`On` by default, with `Reset mock edits (N)`) shows editors across all rows, including disabled editors for read-only properties (`Model`, `Parent`, `Elevation from Level`, etc.). Navigation properties render inside a StrataKit-bordered picker box displaying the target's icon, label, and class subtitle (or `Select...` when empty), paired with a matching full-height bordered **Go to** (`→`) button on the right (always present for uniform width, disabled when empty, enabled on populated read-only rows). Clicking an editable picker turns the trigger box itself into an inline search input (`Search <TargetClass>...`) with a `<Popper>` list of ECSQL-filtered candidates (omitting redundant class subtitles when candidates match the target class). Required navigation properties (`1..1` like `Category`) disallow clearing; `Parent` is read-only. Properties marked as `URI`/`URL` in schema metadata (`Model Source > Path`) render a matching full-height `window-popout` link button to the right of the input.
- **Why:** Users editing properties still need one-click navigation to referenced elements and external URLs without accidentally opening edit mode or mistaking a link for an editable field, and candidate lists must narrow to valid target classes and respect schema nullability.

| Before (read-only `Initial` view) | After (always-on editing with navigation pickers & Go to) | After (inline target search picker) |
| --- | --- | --- |
| ![Before: read-only properties](./property-loading-experiment-media/01-before-flattened.png) | ![After: always-on editing with navigation pickers](./property-loading-experiment-media/06-after-editing-picker.png) | ![After: opening and searching the navigation picker](./property-loading-experiment-media/06-after-editing-picker.gif) |

### 7. Scoped search on both tabs

- **Before:** The new-gen widget had no property or relationship search.
- **Now:** The **Properties** tab includes a StrataKit search bar (`Search properties...`) below `<Tabs>` that filters synchronously across category names, property labels, and values (primitive values and navigation labels), highlights matches, and supports prev/next navigation (`Enter` / `Shift+Enter`, `Escape` to clear). The **Relationships** tab has its own unified search bar (`Search classes, relationships, or elements...`) that matches group headers immediately and queries related elements and URL links via consolidated ECSQL queries.
- **Why:** Property grids and relationship directories have different data models (in-memory records vs lazy-loaded ECSQL hubs), so each tab uses a search mechanism suited to its data.

| After: `Properties` tab search with match count & highlighting | After: `Relationships` tab unified group + element search |
| --- | --- |
| ![After: Properties tab search](./property-loading-experiment-media/07-after-property-search.png) | ![After: Relationships tab search](./property-loading-experiment-media/03-after-relationships-hub.gif) |

### 8. Narrow-width layout & comparison toggle

- **Before:** Below `500px` width, `VirtualizedPropertyGrid` flipped to a vertical stacked layout, expandable group headers truncated at the column divider, and there was no quick way to compare against the pre-experiment behavior.
- **Now:** The grid stays horizontal at any width, non-primitive group headers span both columns cleanly, the root category uses `"Selected Item(s)"`, and a `View` (`Changed` / `Initial`) toggle in widget settings lets you compare the experiment against the original behavior side by side.
- **Why:** Property panels in CAD/BIM apps are frequently docked narrow, and an inline `Initial` toggle makes evaluating every change fast.

| Before (`Initial` view at ~355px width: vertical stack) | After (`Changed` view at ~355px width: stays horizontal + settings toggle) |
| --- | --- |
| ![Before: narrow width stacked vertically](./property-loading-experiment-media/08-before-narrow.png) | ![After: narrow width stays horizontal with View/Editing settings](./property-loading-experiment-media/08-after-narrow.png) |

---

## Performance comparison

Benchmarked `compactRelatedElements: false` (before) vs `true` (after) in `apps/content-perf-comparison` across 37 of 39 iModels from the dataset suite (1.5 MB to 19.5 GB; zero timeouts or OOMs; the final 2 XL models, `Hatch Jadar` and `Hatch Covalent`, remain pending `--resume`).

Each iModel ran three measurements with `gc()` and fresh `imodelAccess` per mode in isolated child processes:
1. **Single-element initial property grid load (B1):** 10 sampled elements per iModel run individually (`resolveContentSources -> createContentProvider -> getContentDescriptor -> getItems -> transformContent({ type: "propertyGrid" })`), prioritizing elements with related properties and filling remaining slots with high-property-count elements.
2. **Consolidated `BisCore.PhysicalElement` descriptor (B2):** descriptor build time, UTF-8 JSON size, and once-per-iModel property label duplication by `field.label`.
3. **Bulk load of up to 50,000 `BisCore.PhysicalElement`s (B3):** streaming time (no ID filter) and total serialized item JSON byte size.

Because 24 of the 37 models are DGN, civil, or plant iModels whose `BisCore.PhysicalElement` instances have no `TypeDefinitionElement`, `GroupInformationElement`, or `ElementHasLinks` expansions to drop (and 4 more drop only 8 to 18 group/link fields), the results below are split by whether the iModel has related elements on `PhysicalElement`.

### Performance (latency and query count)

| Segment (iModels) | B1 single-element median | B1 queries / element | B2 descriptor median | B3 50k bulk median |
| --- | ---: | ---: | ---: | ---: |
| **Substantial related elements (>= 20 fields dropped, n=9)** | 46.5ms -> 25.0ms (**1.66x**) | 31.7 -> 21.3 (**-30.4%**) | 641.6ms -> 515.7ms (**1.67x**) | 5.54s -> 2.71s (**2.11x**) |
| Minimal related elements (1 to 19 fields dropped, n=4) | 45.4ms -> 38.2ms (1.23x) | 29.0 -> 20.1 (-30.6%) | 48.84s -> 41.03s (1.00x) | 73.59s -> 73.23s (1.03x) |
| Without related elements (0 fields dropped, n=24) | 19.1ms -> 15.0ms (**1.28x**) | 25.3 -> 19.3 (**-22.4%**) | 1.76s -> 1.88s (0.99x) | 3.77s -> 3.75s (1.01x) |
| **All completed combined (n=37)** | **29.7ms -> 19.8ms (1.32x)** | **26.1 -> 20.6 (-26.7%)** | **1.10s -> 1.26s (1.09x)** | **4.67s -> 3.82s (1.04x)** |

- **Single-element property grid is faster everywhere (36/37 models):** Even on the 24 models with zero related elements on `PhysicalElement`, `compactRelatedElements: true` skips the 5 to 6 per-element existence probes during `resolveContentSources` (`ElementHasLinks`, `ElementGroupsMembers`, 2d/3d `TypeDefinition`, 2d/3d `RepresentsElement`), cutting query count by 22% to 31% and median load time by 1.28x to 1.66x (up to **4.25x** on 19.5 GB `XL - Sweco - BT4 Bergen`, 85.7ms -> 20.2ms).
- **Bulk loading scales cleanly on rich Revit/IFC schemas:** On the 9 BIM/Revit/IFC models, median bulk load is **2.11x faster**, and on `L - WSP - Parliament (RVT)` (42,315 elements, ~900 concrete Revit types) bulk load drops from **620.82s (16,558 queries) to 12.08s (388 queries), a 51.4x speedup**, because `before` overflows SQLite's 64-table join limit into 387 stitched queries per 1,000-element page. On `XL - Sweco - BT4 Bergen` (50,000 elements), bulk load drops from **38.58s to 8.85s (4.36x)**.

### Amount of data (JSON payload size)

| Segment (iModels) | B2 descriptor JSON (median) | B2 descriptor JSON (total) | B3 bulk output JSON (median delta) | B3 bulk output JSON (total) |
| --- | ---: | ---: | ---: | ---: |
| **Substantial related elements (n=9)** | 4.94 MB -> 1.83 MB (**-3.19 MB / -58.1%**) | 103.53 MB -> 45.53 MB (**-58.00 MB / -56.0%**) | -5.66 MB (**-29.0%**) | 1,078.22 MB -> 788.91 MB (**-289.31 MB / -26.8%**) |
| Minimal related elements (n=4) | 12.76 MB -> 12.74 MB (-12.6 KB / -0.1%) | 52.34 MB -> 52.29 MB (-56.9 KB / -0.1%) | -2.1 KB (-0.0%) | 534.83 MB -> 534.66 MB (-177.3 KB / -0.0%) |
| Without related elements (n=24) | 26.1 KB -> 26.1 KB (+18 B / +0.1%) | 21.68 MB -> 21.69 MB (+433 B / +0.0%) | 0 B (+0.0%) | 3,098.24 MB -> 3,098.24 MB (0 B / +0.0%) |
| **All completed combined (n=37)** | **1.56 MB -> 967.2 KB (+18 B / +0.0%)** | **177.56 MB -> 119.51 MB (-58.05 MB / -32.7%)** | **0 B (+0.0%)** | **4,711.30 MB -> 4,421.82 MB (-289.48 MB / -6.1%)** |

Per-iModel breakdown for the 9 affected BIM/Revit/IFC models:

| iModel | B1 med (ms) | B2 desc time | B2 JSON delta | B3 bulk time | B3 output delta | Avg dup/class |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dom Bldg60 Facade | 32.9 -> 21.8 (1.51x) | 186 -> 100ms (1.87x) | -1.50 MB (-60.5%) | 459 -> 266ms (1.72x) | -3.42 MB (-38.8%) | 5.9 -> 1.3 |
| PT MRT Jakarta | 27.3 -> 16.1 (1.69x) | 71 -> 35ms (2.03x) | -95.0 KB (-62.5%) | 274 -> 241ms (1.14x) | -5.66 MB (-47.4%) | 13.5 -> 0.0 |
| Bentley DRWR04-IFC | 49.3 -> 29.7 (1.66x) | 642 -> 516ms (1.24x) | -3.19 MB (-64.6%) | 6.16 -> 2.88s (2.14x) | -48.68 MB (-26.6%) | 70.9 -> 15.5 |
| Architecture_2021.rvt | 44.2 -> 30.9 (1.43x) | 431 -> 283ms (1.52x) | -3.76 MB (-65.8%) | 1.98 -> 0.94s (2.11x) | -18.88 MB (-30.8%) | 11.2 -> 4.3 |
| Forge revit advance | 47.5 -> 33.8 (1.40x) | 819 -> 627ms (1.31x) | -4.05 MB (-57.8%) | 5.54 -> 2.71s (2.04x) | -54.82 MB (-29.0%) | 13.4 -> 4.5 |
| WSP Parliament (RVT) | 49.6 -> 26.9 (1.84x) | 4.30 -> 2.57s (1.67x) | -36.73 MB (-56.0%) | 620.82 -> 12.08s (51.37x) | -155.57 MB (-38.1%) | 6.5 -> 0.6 |
| GHD Revit BAS Test | 46.5 -> 25.0 (1.86x) | 234 -> 126ms (1.86x) | -1.31 MB (-58.1%) | 1.33 -> 0.89s (1.50x) | -2.24 MB (-21.2%) | 5.1 -> 1.0 |
| Bentley DRWR04-S1 | 31.0 -> 19.8 (1.57x) | 1.06 -> 1.43s (0.74x) | -5.22 MB (-45.7%) | 10.51 -> 4.60s (2.28x) | 0 B (+0.0%) | 3.5 -> 1.1 |
| XL Sweco BT4 Bergen | 85.7 -> 20.2 (4.25x) | 3.01 -> 1.26s (2.40x) | -2.16 MB (-54.1%) | 38.58 -> 8.85s (4.36x) | -44.3 KB (-0.0%) | 51.9 -> 12.9 |

- **Descriptor payloads shrink by more than half on BIM models:** Across the 9 affected models, consolidated descriptor JSON drops **58.00 MB (-56.0%)** in total, led by `Parliament (RVT)` (**65.59 MB -> 28.86 MB, -36.73 MB / -56.0%**) and `DRWR04-S1` (**11.43 MB -> 6.21 MB, -5.22 MB / -45.7%**).
- **Bulk item payloads shrink by 289.31 MB (-26.8%) across the 9 BIM models:** Largest drops are `Parliament (RVT)` (**408.58 MB -> 253.01 MB, -155.57 MB / -38.1%**), `Forge revit advance` (**-54.82 MB / -29.0%**), and `DRWR04-IFC` (**-48.68 MB / -26.6%**). Note that `DRWR04-S1` and `BT4 Bergen` show ~0% B3 output delta despite ~50% smaller descriptors because the first 50,000 scanned `PhysicalElement`s in those two models happened to be generic classes without populated `TypeDefinition` values while still paying the query-execution cost of joining those paths (`2.28x` and `4.36x` faster).

### Property label duplication (by `field.label`)

- **Per-class duplicate labels drop 88.6% median on affected models:** Across the 9 BIM/Revit/IFC models, average duplicate `field.label` collisions visible on a single concrete primary class fell from **11.2 to 1.3** (`PT MRT Jakarta`: `13.5 -> 0.0`, `Parliament`: `6.5 -> 0.6`, `GHD Revit BAS`: `5.1 -> 1.0`, `DRWR04-S1`: `3.5 -> 1.1`).
- **Why `DRWR04-IFC` (15.5 avg / 158 max) and `XL - Sweco - BT4 Bergen` (12.9 avg / 370 max) still show duplicates:** None of their remaining duplicates come from related elements. They come entirely from same-instance `BisCore.ElementOwnsMultiAspects` classes generated by the IFC and DWG connectors, which `compactRelatedElements` intentionally keeps:
  - In **`DRWR04-IFC`**, the IFC connector attached 18 separate `IFCDynamic.ifcAspect_CustomParam*` multi-aspect classes (`CustomParamBMPCap`, `CustomParamBMPElbow`, `CustomParamBMPPipe`, `CustomParamBMPTee`, `CustomParamSanitaryTee`, etc.) to generic classes like `IFCDynamic.Footprint` (158 dupes), `IfcDuctFitting` (89 dupes), and `IfcPipeFitting` (43 dupes). Each aspect class repeats `EndType` (up to 18x), `ViewDisplay` (18x), `StraightLen1` (15x), and `StraightLen2` (12x).
  - In **`XL - Sweco - BT4 Bergen`**, almost all remaining duplication sits on `Generic.PhysicalObject` (370 dupes out of 507 fields), where the DWG connector created 32 separate `ElementMultiAspect` classes (one per AutoCAD pole block definition: `DC_0900ElementAspect`, `DC_1100ElementAspect`, `DC_1500ElementAspect`, `DC_2000ElementAspect`, etc.), each repeating the same ~12 block attributes (`HEIGHTTOSOK`, `KP`, `OFFSET`, `POLE_NUMBER`, `POLE_STATUS`, `POLE_TYPE`, `ROTATION`, `X_COORDINATE`, `Y_COORDINATE`, `Z_COORDINATE`, etc.) 32 times.

---

## Technical changes in dependencies

### In-repo packages changed

- **`@itwin/presentation-content`:** Added `compactRelatedElements` option to `BisCoreContentConfiguration`, commented out uncategorized related-instance field providers, added `showTypeDefinitionNavigationPropertiesTransformer` and `showElementParentNavigationPropertyTransformer` (direct-only, read-only), and excluded `Parent` from `Document Link` (`BisCore.RepositoryLink`).
- **`@itwin/presentation-content`:** Added `direction` (`Forward`/`Backward`) to `BisCoreElementReferencesFieldsProvider`, added `BisCoreLinksFieldsProvider` (`BisCore.UrlLink` struct), added deferred/paginated related-instance loading (`GetRelatedInstances`), and moved all Relationships tab data loading (`loadBisCoreRelatedElements`, `getNavigationRoleLabels`) into `BisCoreRelatedElements.ts` so `compactRelatedElements` is the sole switch controlling data loading.
- **`@itwin/presentation-content`:** Added `resolveNavigationValueDescriptor` in `PropertyValueDescriptor.ts` / `BuildContentDefinition.ts` to narrow navigation `targetClassName` and `required` multiplicity across derived `ECRelationshipClass` subclasses (e.g. `GeometricElement3dHasTypeDefinition` -> `PhysicalElementIsOfType` -> `BisCore.PhysicalType`).
- **`@itwin/presentation-content`:** Fixed dense per-selector allocations in `RowDecoder.ts` (`decodeRow`, `decodeGroupRows`, `createContentValuesProjector`, `projectPropertyFieldValue`) by indexing property reads by `(column, propertyName)` to iterate only present JSON blob keys, keeping group selector maps sparse instead of pre-seeding `[undefined]` / `[]` for every descriptor selector, indexing field projection by `selectorId`, and omitting empty/all-`undefined` `"many"` arrays from `item.values`. Eliminated 300 to 800 MB / 1k-element memory spikes and 4 GB heap OOMs on large consolidated descriptors (`Parliament (RVT)`), cutting `DRWR04-IFC` bulk output 32x to 62x (11.3 GB -> 182.9 MB) and load time ~7.7x (83.6s -> 10.8s).
- **`@itwin/presentation-content`:** Fixed four query-planning and row-decoding bottlenecks uncovered while benchmarking large schemas:
  - `SelectBuilder.ts` + `GetItems.ts`: pre-indexed selectors by filter-aware `pathKey` once per `loadItems` call (`prepareSelectSelectors`) and lifted `propertySelectorPaths`, `calculatedFields`, and `cardinalityHints` out of `createSourcePlan`, avoiding `O(sources * groups * selectors)` rescanning and repeated `serializeRelationshipPath` calls.
  - `BuildContentDefinition.ts` + `RowDecoder.ts`: cached `applicableClassNames` once per declaring class in `prepareSelectorDefinitions` (avoiding repeated `getDerivedClassNames()` calls per property) and added a lazy `(column, className, propertyName)` reader cache in `decodeRow` so common property names across hundreds of concrete subclasses do an O(1) lookup instead of testing every subclass reader per row.
  - `NavigationValues.ts`: replaced scanning all navigation selectors per row with iterating each sparse row's populated entries against a `Map<selectorId, mapper>`.
  - `PageQueries.ts`: changed `buildValueQuery` from `FROM <class> ... JOIN IdSet(:pres_page_ids)` to `FROM IdSet(:pres_page_ids) [pres_page] CROSS JOIN <class> ON [this].[ECInstanceId] = [pres_page].[id]` so SQLite seeks page IDs instead of scanning the primary class on every stitched query. Together these cut `Parliament (RVT)` B2 descriptor (`before`) from 50.1s to 4.3s (11.7x), B3 `after` from 151.5s to 12.1s (12.5x), B3 `before` from ~42 min to 10.3 min, and `Forge revit advance` B3 `before` from 28.0s to 5.5s.
- **`@itwin/presentation-shared`:** Added optional `required?: true` to `NavigationValueDescriptor` to carry non-zero target-constraint lower multiplicity (`lowerLimit > 0`), and added optional `roleLabel?: string` to `EC.RelationshipConstraint`.
- **`@itwin/core-interop`:** Removed the 100ms delayed `"SELECT 1"` cancellation query from `ECSqlQueryReaderImpl.return()` in `QueryExecutor.ts`, which was firing redundant RPCs on every cancelled/closed reader, and populated `roleLabel` in `Metadata.ts`.
- **`@itwin/unified-selection-react`:** Added optional `selectionLevel` to `UnifiedSelectionContext` so widgets can browse linked elements on level `1` without overwriting the app's primary level `0` selection.
- **`@itwin/presentation-components`:** Rewrote `InstanceKeyValueRenderer` to render a keyboard-focusable `<Anchor as="button">` with `stopPropagation()`, custom tooltip/icon hooks, and `selectionContext.selectionLevel` support, and cached the dynamic `@itwin/unified-selection-react` import in `useOptionalUnifiedSelectionContext`.

### External dependency patches (local `node_modules`)

- **`@itwin/imodel-components-react` (`KoqPropertyRenderer.js`):** Patched `formatKoqValue` to guard against `undefined` values before calling `IModelApp.quantityFormatter.formatQuantity` (which threw `Cannot destructure property 'value' of 'args' as it is undefined` on unset KOQ properties).

### App-side workarounds & code that should move into dependencies

- **`@itwin/components-react`:** `FlatPropertyRenderer`'s `useResetHeightOnEdit` hardcodes `onHeightChanged(28)` when `isEditing` flips to `true`, collapsing 40px navigation rows on label click, which we worked around with an `onClickCapture` guard in `ContentPropertiesWidget.tsx`.
- **`@itwin/components-react`:** `EditorInterop.getMetadataAndValue` only maps `"string"` / `"text"` typenames and falls back to the legacy editor for `"URI"` / `"URL"` extended types, so `TransformToPropertyRecord.ts` rewrites URI typenames to `"string"` with `extendedData.isUri = true`.
- **`@itwin/components-react`:** `.components-primitive-property-label-renderer` computes `padding-left: Npx; width: calc(100% - Npx)` assuming `content-box`, which double-subtracts the indent under `border-box` and clips labels, worked around with `width: 100% !important` in CSS.
- **`@itwin/components-react`:** `MutableGridItemFactory` assigns unstable keys on `setPropertyData` updates (causing full-list remount flashes during `Load more`) and non-primitive header rows truncate at the column divider, worked around with `StableKeyGridItemFactory` and CSS `grid-column: 1 / -1`.
- **`@itwin/components-react`:** Ships no default `"instanceKey"` (`navigation`) editor or URI string editor in `DefaultEditors`, and `DisplayValuePropertyDataFilterer` ignores primitive values that omit `displayValue`, so both were implemented in `NavigationPropertyEditor.tsx` and `PropertySearch.ts`.
- **`@itwin/presentation-components` / `@itwin/presentation-shared`:** `BisCore` instance icon & class-label resolution (`BisCoreIcons.tsx`) and level-1 selection history (`SelectionHeader.tsx`) could be offered as reusable helpers/components rather than app-specific code.
- **`@stratakit/mui`:** Default `MuiTooltip` caps width at `196px` (`12.25rem`, clipping structured element tooltips) and global `:focus-visible:not(#a#b)` applies `!important` `2px` outlines to borderless inline search inputs, worked around with targeted CSS overrides.

---

## StrataKit Substrate experience

**For initial prototyping, Substrate's starter app / Concierge workflow was not usable; for design-system and accessibility review of working code, Substrate's docs were genuinely valuable.**

- **Setup blockers:** Immediately after cloning the repo, `npm install` failed with NPM dependency errors that had to be resolved manually, and running the starter app produced build errors and a blank screen.
- **Unclear Concierge workflow:** The docs did not make clear how to talk to the Concierge, and asking it to load OpenSite+ and create a prototype returned instructions pointing to a separate `Strata workspace` / **Strata Forge** flow without loading or registering anything.
- **Real-data gap:** Even beyond setup, the discoveries that shaped the UX (lazy paging on 250+ related items, query counts, derived-relationship narrowing via `PhysicalElementIsOfType`, `1..1` multiplicity constraints, and `@itwin/components-react` virtualization/editing bugs) only surfaced by running against real iModels and real `presentation-content` queries in `test-app`.
- **Where Substrate shone (automated design-system & accessibility review):** Pointing separate read-only review sub-agents at Substrate's static guidelines (`Guidelines.md`, `Strata-UX-Rules.md`, `components.md`, `icon-discovery.md`, `properties-panel.md`, `check.mjs`, `review-methodology.md`) and the installed `@stratakit/*` packages surfaced over 50 concrete issues across multiple iterative review loops until reaching zero findings. It caught non-obvious defects we would have missed, including MUI v9 silently ignoring `color="text.secondary"`, fragment-less `.svg` URLs scaling 16px icons up to 24px, `textTertiary` dropping below 4.5:1 contrast on hovered/selected `MenuItem`s, duplicate DOM `id`s on MUI `AccordionDetails`, `<ListItemButton>` missing `<ListItem>` wrappers, controlled/uncontrolled `Tooltip` toggles, portaled `Popper` focus-order bugs, WCAG 2.5.3 Label in Name mismatches, and `< 24px` link targets in dialogs.
- **StrataKit packages directly:** Using `@stratakit/mui` and `@stratakit/icons` directly inside `test-app` worked well once aligned with Substrate's docs. The BIS/CAD icon library (`bis-subject`, `bis-category-3d`, `model-cube`, `cursor-click`, `window-popout`, etc.), CSS tokens (`--stratakit-color-*`, `--stratakit-space-*`, `--stratakit-font-size-*`), and StrataKit-themed MUI primitives (`Tabs`, `Badge`, `Divider`, `TextField`, `IconButton variant="outlined"`, `Paper elevation={8}`) gave a clean, consistent look.
