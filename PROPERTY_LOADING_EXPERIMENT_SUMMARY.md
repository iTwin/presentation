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

## Technical changes in dependencies

### In-repo packages changed

- **`@itwin/presentation-content`:** Added `compactRelatedElements` option to `BisCoreContentConfiguration`, commented out uncategorized related-instance field providers, added `showTypeDefinitionNavigationPropertiesTransformer` and `showElementParentNavigationPropertyTransformer` (direct-only, read-only), and excluded `Parent` from `Document Link` (`BisCore.RepositoryLink`).
- **`@itwin/presentation-content`:** Added `direction` (`Forward`/`Backward`) to `BisCoreElementReferencesFieldsProvider`, added `BisCoreLinksFieldsProvider` (`BisCore.UrlLink` struct), and added deferred/paginated related-instance loading (`GetRelatedInstances`).
- **`@itwin/presentation-content`:** Added `resolveNavigationValueDescriptor` in `PropertyValueDescriptor.ts` / `BuildContentDefinition.ts` to narrow navigation `targetClassName` and `required` multiplicity across derived `ECRelationshipClass` subclasses (e.g. `GeometricElement3dHasTypeDefinition` -> `PhysicalElementIsOfType` -> `BisCore.PhysicalType`).
- **`@itwin/presentation-content`:** Fixed dense per-selector allocations in `RowDecoder.ts` (`decodeRow`, `decodeGroupRows`, `createContentValuesProjector`, `projectPropertyFieldValue`) by indexing property reads by `(column, propertyName)` to iterate only present JSON blob keys, keeping group selector maps sparse instead of pre-seeding `[undefined]` / `[]` for every descriptor selector, indexing field projection by `selectorId`, and omitting empty/all-`undefined` `"many"` arrays from `item.values`. Eliminated 300 to 800 MB / 1k-element memory spikes and 4 GB heap OOMs on large consolidated descriptors (`Parliament (RVT)`), cutting `DRWR04-IFC` bulk output 32x to 62x (11.3 GB -> 182.9 MB) and load time ~7.7x (83.6s -> 10.8s).
- **`@itwin/presentation-shared`:** Added optional `required?: true` to `NavigationValueDescriptor` to carry non-zero target-constraint lower multiplicity (`lowerLimit > 0`).
- **`@itwin/core-interop`:** Removed the 100ms delayed `"SELECT 1"` cancellation query from `ECSqlQueryReaderImpl.return()` in `QueryExecutor.ts`, which was firing redundant RPCs on every cancelled/closed reader.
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
- **`@itwin/presentation-content`:** Lazy per-group counting, class-grouped pagination, and reverse BisCore navigation queries (`RelatedCollections.tsx`), plus schema role-label lookup (`RelationshipLabels.ts`), currently live in the test app and should become first-class APIs in `presentation-content`.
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
