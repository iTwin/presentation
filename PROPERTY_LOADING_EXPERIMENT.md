# Property loading experiment: navigation links instead of related properties

These changes are an experiment. Tests, changesets and API reports are not updated.

## StrataKit Agentic Design System Feedback

- Second step after repo clone - `npm install` resulted in NPM dependency errors that needed to be fixed.
- Third step after that is running their app - resulted in empty screen and build errors.
- It's not obvious how to communicate with their "Concierge" - the docs should be more clear about it.
- The Concierge response to "Load OpenSite+, then create my own prototype from it.", which I got from the starter app:
  > In VS Code, open the `Strata workspace`, select **Strata Forge**, and send `load opensite+`.
  >
  > Once it loads, ask: “Create a separate prototype from this session and register it as `<team>/<slug>`. Leave the OpenSite+ template unchanged.” Use a team you have write access to and a name you want for your prototype.
  >
  > After registration, reopen it with `load prototype <team>/<slug>`. I haven’t loaded or registered anything from this chat.

## Content package: stop loading uncategorized related-instance properties

Changes are in `packages/content/src/content/extensions/biscore/`.

### `BisCoreFieldsProviders.ts`

Commented out the related properties that use the default `relatedInstance` meaning and have no explicit category:

- `createGroupsContribution` (Element → GroupInformationElement over `ElementGroupsMembers`, then → LinkElement over `ElementHasLinks`), and its use in `createBisCoreFieldsProvider`.
- `TYPE_DEFINITION_AND_REPRESENTED_ELEMENT_RELATED_PROPERTIES`, and its use in `createBisCoreFieldsProvider`:
  - `GeometricElement3dHasTypeDefinition` (GeometricElement3d → TypeDefinitionElement)
  - `GraphicalElement3dRepresentsElement` (GraphicalElement3d → Element)
  - `GeometricElement2dHasTypeDefinition` (GeometricElement2d → TypeDefinitionElement)
  - `DrawingGraphicRepresentsElement` (DrawingGraphic → Element)

Direct element links (`ElementHasLinks`) are loaded into one "Links" array. Each entry uses the target link element's instance label as its text and its `Url` property (shown elsewhere as "Path") as its destination. The new-gen property grid renders entries as hyperlinks. Model-source links and external-source information still use their existing categories.

### `BisCoreDescriptorTransformers.ts` and `BisCoreContentConfiguration.ts`

Of the disabled paths, only the two type-definition ones are single-step and backed by a navigation property: `GeometricElement3d.TypeDefinition` and `GeometricElement2d.TypeDefinition`. The new `showTypeDefinitionNavigationPropertiesTransformer` sets `hidden = false` on those two fields. `createBisCoreContentConfiguration` registers it.

### `BisCoreElementReferencesFieldsProvider.ts`

Each reference struct has a `direction` member: `Forward` when the selected element is the relationship source (refers to the related element), `Backward` when it is the target (is referred to by it).

## Components package: `InstanceKeyValueRenderer` rewrite

`packages/components/src/presentation-components/properties/InstanceKeyValueRenderer.tsx` and a new `InstanceKeyValueRenderer.scss`:

- The clickable value is an iTwinUI `Anchor` rendered `as="button"`. The old `Anchor` had no `href`, so keyboard users couldn't focus it.
- A leading `SvgCursorClick` icon marks it as "click to select", which sets it apart from URL links. The icon comes before the label, so an ellipsis can't hide it.
- The inherited text color and solid underline match URL links. The label is ellipsized on its own.
- The tooltip is "Select element: {label}", so the full label is available when it's cut off.

`pnpm build` in `packages/components` fails at `build:locale` while the test app's `Sample.json` is modified. The script treats any changed `public/locales` path in the repo as a change to its own locale file. Run `npm run -s copy && npm run -s typecheck && npm run -s build:lib` instead.

## Test app: clickable navigation property values

### `apps/test-app/frontend/src/index.tsx`

After `Presentation.initialize`, registers `InstanceKeyValueRenderer` from `@itwin/presentation-components` by name on `PropertyValueRendererManager.defaultManager`. Only the new-gen widget's navigation properties and related-element links opt in to that renderer. The legacy widget and table keep their existing navigation value rendering.

The renderer accepts an optional tooltip wrapper that receives `(link, label, instanceKey, context)`. The test app renders a structured Strata-styled MUI tooltip showing the target instance icon, its full label, its ECClass display label, and a "Click to view properties" hint separated by a subtle divider, rather than a native browser tooltip saying "Select element". Browsing does not change the primary app selection. Other consumers retain the renderer's default tooltip.

### `content-properties-widget/TransformToPropertyRecord.ts`

`createPropertyData(content, imodelKey)` sets `imodelKey` on every `PropertyRecord`, including nested struct and array members. `InstanceKeyValueRenderer` only renders a clickable link when the record has `imodelKey`, because unified selection needs it to change the selection. Without it the value is plain text.

`createPropertyData(content, imodelKey, relatedRecords)` puts "Related elements" inside "Selected Item(s)", alongside its other child categories. Collapsing the root hides the relationships too. The category is omitted when it has no records.

### `content-properties-widget/RelatedCollections.tsx`

For a single selected element or model the widget bypasses the eager reference and link field providers. It counts incoming and outgoing `BisCore.ElementRefersToElements` relationships plus the reverse side of visible BisCore navigation properties (`ModelModelsElement`, `ElementOwnsChildElements`, `GeometricElement*HasTypeDefinition`, `Physical*IsOfPhysicalMaterial`, `GeometricElement*IsInCategory`, and `ModelContainsElements`) by class in ECSQL without fetching their targets or labels. `BisCore.Element.Parent` is also un-hidden when `compactRelatedElements` is enabled so child elements link back to their parent. Each grid row uses the role as seen from the selected instance: for example, "Is made of" on a wall and "Is used in" on its material.

The whole category shares a five-element preview, not five per role. One slot goes to the first URL link if present. Smaller roles get first pick of the remaining slots; the grid still lists roles alphabetically. A single loaded reference is a navigation link. A role with several elements starts expanded and shows its total even if only part of it has loaded. For example, "5 of 135: Load more" fetches and appends the next five just for that role. The elements remain ordinary navigation links and use the same relationship label in the selection history.

The "Links" row shows the first URL link. Its count determines whether to offer "View all", without fetching a second preview item. The grid and dialog show the full destination in a Strata-styled tooltip without replacing the link's accessible name. The searchable dialog loads 20 results at a time with a keyset cursor. Search filters the projected label in an outer query because ECSQL instance-property expressions cannot appear directly in `WHERE`. Late responses from earlier searches or "Load more" requests cannot replace the current results.

The grid copies records into new `PropertyRecord`s and keeps only own properties, so the renderer reads its data from an own `linksCollection` property rather than a `WeakMap` keyed by record.

The content package's providers are unchanged by this widget-specific paging. Other consumers can still request the complete reference field.

## Test app: selection header with a Back button (new-gen widget only)

Paths are relative to `apps/test-app/frontend/src/components/content-properties-widget/`.

### `SelectionHeader.tsx` (new)

A two-row header above the property grid with zero layout shift between states. Navigation links write to selection level 1 in the app's selection storage; the tree and viewport use the primary selection at level 0. Changing that selection in the tree or viewport starts a fresh history. Selection changes with source `"InstanceKeyValueRenderer"` (navigation link clicks) push the previous selection onto a history, together with the relationship role. Both navigation properties and related-element links read from the instance being left: a forward step uses the source constraint's role label and a backward step uses the target constraint's. A link without a schema role keeps its grid label. The property names in the grid do not change. Clicking any history entry restores that selection at level 1 using source `"ContentPropertiesWidget"`.

Row 1 displays the current element's type-dependent `BisCore` icon, bold label, ECClass subtitle, and the settings gear button on the right. Row 2 is a left-aligned toolbar with a split **Back** (`arrow-left`) + **Navigation history** (`chevron-down`) control separated from an icon-only **Select in app** (`cursor-click`) button. Row 3 is a native StrataKit `Tabs` bar switching between **Properties** and **Relationships** (keeping the selected tab sticky across navigation hops): **Properties** shows the element's properties (including its direct navigation properties), while **Relationships** loads on demand when the tab is active (showing its total count `Relationships (N)` once loaded and caching per element), mirroring all populated direct navigation properties alongside `ElementRefersToElements`, reverse BisCore navigation relationships, and URL links with every group expanded (eagerly loading the first 5 items of the first 6 groups in parallel and lazy-loading off-screen groups as they scroll into view) and a narrower left column (`72px`) with no column resizer. A single `createIModelInstanceLabelSelectClauseFactory` is cached per widget and shared across the header and Relationships loader. Clicking **Back** returns to the previous entry (with a structured tooltip showing that element); clicking the dropdown chevron opens the full path menu from the initial selection down to the active selection (reusing the relationship / icon / label / class item layout, with the active item highlighted at the bottom). Both navigation buttons are disabled when history is empty.

When the displayed element is the sole primary level-0 selection, a 6px accent dot appears on the top-right corner of its label (with a `Selected in app` tooltip) and **Select in app** is disabled. When browsing another element whose primary level-0 selection is earlier in history, the accent dot appears on the history dropdown trigger and on the matching item's label inside the menu (alongside `Selected in app`). Clicking **Select in app** replaces the primary selection with the displayed element without changing the navigation history.

Under the label there is a caption with the element's class label, read with `getClass` from `@itwin/presentation-shared`.

Labels come from `createIModelInstanceLabelSelectClauseFactory` in `@itwin/presentation-shared`. When nothing is selected, only the settings button is shown in the header.

History entries retain the already-loaded instance label, class and displayed element count, so the history menu does not need another asynchronous label query. A grouping node keeps its resolved element count instead of counting the single grouping selection key. Each history menu item shows the relationship first, the element label or selection count next, and the class last, each on its own line. Missing details are omitted.

Following a link to an instance already in the current path returns to that entry and removes the later steps instead of creating a cycle. Matching uses the instance ID and normalized class name, so a model and its modeled element remain distinct even when their IDs match.

### `WidgetSettings.tsx` (new)

A settings button at the right of the top row lets you switch the widget between the **Changed** view (default) and the **Initial** pre-branch view (default `createIModelContentConfiguration` without `compactRelatedElements`, `"Miscellaneous"` target category, plain property renderers, and the original `Properties (presentation-content)` header). In the Changed view, related-element groups are always split by target ECClass directly at the root level as `Role › Class (count)` (e.g. `Is used in › M_Fixed (24)`), including single-item groups, with their headers spanning the unused value column, unloaded groups collapsed, and auto-loading on expand. Navigation links always show their target ECClass label in muted secondary text below the link. Choices reset when the widget remounts.

### `ContentPropertiesWidget.tsx`

- `SelectionHeader` puts the settings button on the right of the element header row and places the split **Back** + **Navigation history** control and **Select in app** button in a fixed-height toolbar row below it, so the header, toolbar, and property grid never shift vertically.
- Passes `imodelAccess.imodelKey` to `createPropertyData`.
- Keeps the last loaded heading, breadcrumb and rows visible until the next selection's properties are ready, then swaps them together. During the wait, navigation is disabled and a progress bar appears after 250ms without moving the rows. The first load still shows a spinner; clearing the selection, exceeding the selection limit or a load failure shows the corresponding message instead of stale properties.
- The header counts displayed content items, not selection keys. Selecting a tree grouping node therefore shows "N elements selected" instead of an empty label beside the Back button.
- Provides the existing app selection storage to `InstanceKeyValueRenderer` with `selectionLevel={1}`. Navigation changes only level 1; tree selection and viewport hilite remain based on level 0. The app zoom listener ignores higher-level changes. Changes at level 0 clear level 1 in storage, but **Select in app** keeps the widget's history.
- Uses the legacy widget's "Selected Item(s)" label for the default root category of target properties, instead of "Miscellaneous".
- Creates the grid model synchronously from the loaded records using a `MutableGridItemFactory` subclass that assigns stable keys from `selectionKey`, and renders `VirtualizedPropertyGrid` directly. That avoids both the extra asynchronous load in `VirtualizedPropertyGridWithDataProvider` and full-list remount flashes when "Load more" appends related items.
- Keeps the property grid horizontal at any width: `isOrientationFixed` replaces `horizontalOrientationMinWidth={500}`, which switched to the vertical layout in narrow widgets.
- Resolves EC navigation properties by their declaring class and property name in the iModel schema view. The selection header looks up the role by descriptor field ID, not by the displayed property name. It matches navigation values by both class and instance ID so a model is distinct from its modeled element.
- Labels the group arrays using the role labels from `BisCore.ElementGroupsMembers`: "Is grouped by" on a member and "Groups" on a group. This override only applies to the new-gen test-app widget.
- Navigation items in arrays use the parent property label in history, so following a group link adds "Is grouped by" instead of an index like "[0]". Named navigation members inside structs keep their own labels.

### `ContentPropertiesWidget.css`

- Hardcoded padding and gap values replaced with `--stratakit-space-*` tokens.
- URL links use the same inherited text color and solid underline as navigation links. A leading external-link icon, sized and colored to match `SvgCursorClick`, marks that they open a new tab. It goes before the text so an ellipsis can't hide it in narrow widgets. The widget uses the grid's URL matcher for ordinary string properties such as Repository Link's URL, then renders each matched link with a Strata tooltip showing its destination.
- The breadcrumb stays on one line and truncates within the space left by the settings button. The label row keeps 8px of space before the properties grid.

### `NavigationPropertyEditor.tsx` (new) & mock editing mode

- **Widget settings (`Editing (mock)`)** toggles always-on mock editing (**On** by default, or **Off**) without mutating the iModel, plus a **Reset mock edits (N)** button when in-memory overrides exist. Mock edits persist across navigation hops and update both **Properties** and **Relationships**.
- **New editor system (`EditorsRegistryProvider`):** registers a custom `instanceKey` editor spec (`createNavigationEditorSpec`) via `@itwin/components-react`'s `createEditorSpec`. `TransformToPropertyRecord.ts` forwards `targetClassName` and `required` in `PropertyRecord.extendedData` so `EditorInterop` exposes them to the editor.
- **Derived-relationship target narrowing & multiplicity (`packages/shared`, `packages/content`):** `NavigationValueDescriptor` carries an optional `required?: true` flag set when the target constraint's `multiplicity.lowerLimit > 0` (e.g. `GeometricElement3dIsInCategory` `1..1`), so required navigation properties like `Category` disallow clearing to null while optional ones (`0..1`, like `Type Definition` and `Physical Material`) remain clearable. `resolveNavigationValueDescriptor` in `PropertyValueDescriptor.ts` (invoked from `BuildContentDefinition.ts` after `mergePropertyFieldsByIdentity`) narrows each navigation field's `targetClassName` (and `required`) when derived subclasses of the property's base relationship specialize it for the field's concrete `valueClassNames` (taking the lowest common base class across all matching derived relationships' targets). For example, `GeometricElement3d.TypeDefinition` narrows from `BisCore.TypeDefinitionElement` to `BisCore.PhysicalType` on `PhysicalElement`s via `BisCore.PhysicalElementIsOfType`, while multi-selecting mixed hierarchies (`PhysicalElement` + `SpatialLocationElement`) safely stays at `BisCore.TypeDefinitionElement`.
- **StrataKit combobox picker, navigate action & URI link button:** navigation properties render inside a StrataKit-bordered picker box matching read-only navigation rows (target `BisCore` icon, target label, and muted target ECClass description below; `"Select..."` when empty and editable; blank when empty and disabled), with inline `Clear` (`×`, hidden when required or disabled) and dropdown chevron controls. Every navigation row (populated or empty, editable or disabled/read-only) renders a full-height bordered **Go to** (`arrow-right.svg`) button to the right (disabled when empty) so null and non-null selectors keep identical width and matching height. Clicking an editable picker turns the trigger box itself into an inline search input (`Search <TargetClass>...`) with a `<Popper>` candidate list below backed by ECSQL (`LIMIT 25`, debounced server-side `LIKE` filtering, keyboard navigation, omitting redundant class subtitles when an item matches the target class). Properties whose schema metadata marks them as URI/URL (`extendedTypeName="URI"` / `"URL"`, e.g. `Model Source > Path`, plus `BisCore.UrlLink`) forward `extendedData.isUri = true` to `createUrlTextEditorSpec`, rendering a matching full-height `window-popout` link button (disabled when empty/invalid) without affecting plain string properties.
- **Read-only properties & label clicks:** `showElementParentNavigationPropertyTransformer` marks `BisCore.Element.Parent` read-only (`field.readOnly = true`). In editing mode, read-only properties render disabled editors (using StrataKit's disabled border/text tokens), while the right-side **Go to** button on populated read-only navigation properties (`Model`, `Parent`, `Modeled Element`) remains enabled. An `onClickCapture` guard on the grid stops clicks on primitive labels from triggering `@itwin/components-react`'s hardcoded 28px `useResetHeightOnEdit` collapse on 40px rows.

- **Properties tab search (`PropertySearch.ts`):** renders a compact StrataKit search bar (`Search properties...`) directly below the `<Tabs>` bar only when the **Properties** tab is active (hidden on **Relationships** and when nothing is selected). `filterPropertyData` filters synchronously client-side across category labels, property labels, and values (including raw primitive values and navigation labels), expands matching categories, passes `highlight` + `activeHighlight` to `VirtualizedPropertyGrid`, shows match count + prev/next navigation (`Enter` / `Shift+Enter`) + clear (`×` / `Escape`), stays sticky across selection changes and tab switches, and renders an inline empty state when no properties match.

### `apps/test-app/frontend/public/locales/en/Sample.json`

New `property-grid` strings: `selected-elements-count`, `return-to-initial-selection`, `select-in-app`, `back` and `relation` (`"{{label}} > {{property}}"`).
