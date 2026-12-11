# @itwin/presentation-content

Copyright © Bentley Systems, Incorporated. All rights reserved. See LICENSE.md for license terms and full copyright notice.

The `@itwin/presentation-content` package provides APIs for loading property content from [iTwin.js iModels](https://www.itwinjs.org/learning/imodels/#imodel-overview). It implements a modular pipeline that resolves EC schemas, builds content descriptors describing available fields, and loads property values — all with clearly defined extension points at each stage.

The package doesn't depend on any backend, frontend, or UI specific packages, making it usable in both environments.

## Concepts

### Content target

A `ContentTarget` is the starting point for any content request. It specifies:

- A **primary EC class** whose properties you want to load.
- Optional **instance IDs** to narrow the request to specific instances.
- An optional **instance filter** (ECSQL expression) for further filtering.

### Content source

A `ContentSource` is the resolved join shape for a content target. It captures which EC classes need to be JOINed to retrieve available properties based on relationship paths declared by fields providers. Content sources are produced by the source resolution stage of the pipeline and serve as input to descriptor building.

### Content descriptor

A `ContentDescriptor` is the public schema of the result — it describes all available fields, their metadata (labels, types, categories, read-only flags), and the sources they originate from. It does not expose query columns or field-to-column bindings; the provider keeps those loading details private. The descriptor is computed before loading any values, allowing consumers to inspect and customize what will be loaded.

### Categories

Fields are grouped into categories, which the descriptor's `categories` defines. A field's `category` and a category's `parent` say where it's placed:

- `{ type: "category", id }` — in a category defined in `categories`.
- `{ type: "target" }` — in the category of the content target's own properties: direct properties and properties of related classes shown as if they belonged to the target, such as element aspects. It has no definition in `categories`, so its label is up to the UI (e.g. "Selected Item(s)").

A category without a `parent` is at the top level, next to the content target's category. Categories of related instances, such as element links, start there.

### Fields

A `Field` represents a single loadable value in the content. There are three kinds:

- **`PropertyField`** — backed by a real EC property. Carries the source class, property name, and the relationship path from the target.
- **`CalculatedField`** — backed by an ECSQL expression that is evaluated during query execution.
- **`ExternalField`** — contributed by an external provider. Values are fetched from non-iModel sources (e.g., REST APIs, IoT systems).

### Content item

A `ContentItem` wraps the loaded values for a single instance together with a reference to the descriptor. Use `getValue(field)` to read a field value and `getRelatedInstances(field)` to retrieve the instances reached by a property field. A direct property field returns no related instances. You can also pass an explicit path as `getRelatedInstances({ pathFromTarget })`. Each returned entry provides a scoped `getValue(field)` for that instance's own values.

### Pipeline stages

The content loading process is split into four stages:

| Stage                   | Purpose                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Source resolution**   | Queries the iModel to resolve declared relationship paths to concrete classes, producing `ContentSource` objects.  |
| **Descriptor building** | Reads EC schema metadata and consults fields providers to produce a `ContentDescriptor` with all available fields. |
| **Query building**      | Constructs ECSQL from provider-owned loading requirements.                                                         |
| **Value loading**       | Executes the query and populates field values, calling external providers for non-iModel fields.                   |

Not all requests execute every stage. For example, `ContentProvider.getContentDescriptor()` only runs stages 1–2, and `getSize()` runs a simplified COUNT query after stage 1.

## Extension points

The package provides three extension mechanisms, each targeting a different stage of the pipeline:

- **`defineIModelFieldsProvider`** — contribute related properties and calculated fields by declaring relationship paths and ECSQL expressions. The provider is consulted during source resolution and descriptor building.

- **`defineDescriptorTransformer`** — customize the descriptor after all fields providers have contributed. Use this to hide fields, override labels, change categories, or apply any cross-cutting metadata adjustments.

- **`defineExternalFieldsProvider`** — declare fields whose values come from external sources. The provider specifies which iModel properties it needs as inputs and supplies values for its own fields in a batch callback. Direct inputs pass through the property's value unchanged. Related inputs specify `related.path`, which must be nonempty, and an optional `related.cardinalityHint`. A `"many"` hint supplies an array with one value per related instance.

Related inputs can also declare `instanceLabel: true` to receive Presentation labels, or `instance: true` to receive `NavigationValue` references containing concrete instance keys and unformatted Presentation labels. Instance inputs can set `includeRelationshipClassName: true` to include the concrete relationship class for each reference. These inputs are loaded by the content query and follow the same cardinality rules as related property inputs.

All extension points are registered through the `ContentConfiguration` object passed to `resolveContentSources` and `createContentProvider`.

`createIModelContentConfiguration` includes the BisCore configuration. By default it expands related elements (direct links, groups, 2d/3d type definitions, and represented elements) into nested fields. Passing `compactRelatedElements: true` switches to compact arrays and navigation properties instead:

- `Links` holds a label/URL pair for each direct `BisCore.UrlLink`. Links without a URL are skipped.
- `Other Links` holds `NavigationValue` references to direct links that aren't URL links, such as `BisCore.EmbeddedFileLink`.
- `Element References` combines the forward and reverse `BisCore.ElementRefersToElements` paths. Each array item contains the concrete relationship class name and a `NavigationValue` reference to the related element. This includes groups, group members and represented elements; consumers can group references by relationship class.

Elements with no references get an empty array, and non-element targets get `undefined`. 2d and 3d type definitions are shown as `TypeDefinition` navigation properties. Override the link field labels through `localizedStrings.links` and `otherLinks`.

## Transforming content

The pipeline returns raw values: one `ContentItem` per primary instance. The values aren't formatted, and many-cardinality related fields hold arrays. `transformContent` shapes a descriptor and its items for a specific kind of UI, selected by the `config` prop. The result type depends on the configuration type - for `propertyGrid` it's `PropertyGridEntries` - and UI components map it into their own format, such as property grid records:

```ts
const { entries } = transformContent({ descriptor, items, config: { type: "propertyGrid" } });
```

Each entry is either a single field with its raw values, one per item, or a group of fields of a many-cardinality relationship path holding the related instances of every item. Read related instance values with `getValue(field)`. Entries don't carry categories, so use the fields' `category` and the descriptor's `categories`.

The `propertyGrid` configuration shows content of one or more selected instances as a single set of entries:

- Fields marked `hidden` are dropped.
- Only fields that apply to every item's primary class are kept. Pass `fields: "all"` to keep all fields instead.
- Many-cardinality related values are unwrapped when every item reaches at most one related instance. Otherwise they're grouped by related instance.
- Each entry's `varies` tells whether its values differ between the items it applies to.
