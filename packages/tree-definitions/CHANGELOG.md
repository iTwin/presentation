# @itwin/presentation-tree-definitions

## 0.3.7

### Patch Changes

- [#1782](https://github.com/iTwin/presentation/pull/1782): Bump iTwin.js dependencies to `^5.16.1`.
- Updated dependencies:
  - @itwin/presentation-shared@3.0.2
  - @itwin/presentation-hierarchies@2.3.2

## 0.3.6

### Patch Changes

- [#1781](https://github.com/iTwin/presentation/pull/1781): Version bump only
- Updated dependencies:
  - @itwin/presentation-hierarchies@2.3.1
  - @itwin/presentation-shared@3.0.1

## 0.3.5

### Patch Changes

- [#1784](https://github.com/iTwin/presentation/pull/1784): Models tree: Category nodes under a model now load faster on some large iModels.

## 0.3.4

### Patch Changes

- [#1765](https://github.com/iTwin/presentation/pull/1765): Bump iTwin.js Core dependencies to `^5.15.2`.
- [#1768](https://github.com/iTwin/presentation/pull/1768): Removed the `@itwin/core-common` dependency.
- Updated dependencies:
  - @itwin/presentation-hierarchies@2.3.0
  - @itwin/presentation-shared@3.0.0

## 0.3.3

### Patch Changes

- [#1707](https://github.com/iTwin/presentation/pull/1707): `createModelsTree`: When label merging is disabled for subjects, categories and models, the returned `hierarchyDefinition` is also a `PathBasedHierarchyDefinition`, so it can be passed to `createIModelHierarchyNodePaths` from `@itwin/presentation-hierarchies` to load hierarchy nodes for paths created by `createInstanceKeyPaths`. For each path, it returns the hierarchy nodes from the root up to and including the target node.
  
  ```ts
  const tree = createModelsTree({
    imodelAccess,
    hierarchyConfig: {
      subjects: { labelMerging: "disable" },
      categories: { labelMerging: "disable" },
      models: { labelMerging: "disable" },
    },
  });
  for await (const nodesPath of createIModelHierarchyNodePaths({
    imodelAccess,
    hierarchyDefinition: tree.hierarchyDefinition,
    paths: tree.createInstanceKeyPaths({ targetItems }),
  })) {
    // `nodesPath` is a path of hierarchy nodes from the root to a target found in the hierarchy
  }
  ```
  
  Paths must be created with the default `includeOnlyVisibleNodeInstanceKeys: false`, because nodes that are hidden in the hierarchy have to be included in them.
- Updated dependencies:
  - @itwin/presentation-hierarchies@2.2.0

## 0.3.2

### Patch Changes

- [#1738](https://github.com/iTwin/presentation/pull/1738): Models and Categories trees: Improve performance of loading child nodes of elements.
- [#1717](https://github.com/iTwin/presentation/pull/1717): Improve query performance
- [#1719](https://github.com/iTwin/presentation/pull/1719): Bump iTwin.js Core dependencies to `5.15.1`.
- Updated dependencies:
  - @itwin/presentation-hierarchies@2.1.1
  - @itwin/presentation-shared@2.2.1

## 0.3.1

### Patch Changes

- [#1709](https://github.com/iTwin/presentation/pull/1709): Update iTwin.js Core dependencies to `5.14.5`.
- Updated dependencies:
  - @itwin/presentation-hierarchies@2.1.0
  - @itwin/presentation-shared@2.2.0

## 0.3.0

### Minor Changes

- [#1621](https://github.com/iTwin/presentation/pull/1621): Expose `createSharedIdsProvider`, `createModelsTreeIdsProvider`, `createCategoriesTreeIdsProvider`, and `createClassificationsTreeIdsProvider` for sharing cached ID data.
  
  - `createModelsTree`, `createCategoriesTree`, and `createClassificationsTree` accept an optional `idsProvider` created for the same iModel. The factories throw if the provider's `config` doesn't match the tree's configuration.
  - Each provider reports its loading state through `IdsProviderDataState` values, without starting any queries.
  - `createSharedIdsProvider` accepts optional `loadDataOverrides` to replace its iModel queries with custom data loaders. `SharedIdsProvider` exposes the loaded data through `getData()`, for example to reuse it in another provider:
  
    ```ts
    const provider = createSharedIdsProvider({
      imodelAccess,
      elementClassName,
      loadDataOverrides: { loadElementModelCategories: () => otherProvider.models.getData() },
    });
    ```
  
  Breaking changes:
  
  - The `definition` returned by tree factories has been renamed to `hierarchyDefinition`.
  - `createCategoriesTree`: The `viewType` prop has been replaced by a required `hierarchyConfig.perspective` property, so `hierarchyConfig` is now required. The accepted values (`"2d"` and `"3d"`) are unchanged.
  
  `createClassificationsTree` no longer requires the supplied `imodelAccess` to include `imodelKey`.

### Patch Changes

- [#1672](https://github.com/iTwin/presentation/pull/1672): Bump iTwin.js Core dependencies to `5.14.4`.
- Updated dependencies:
  - @itwin/presentation-shared@2.1.0
  - @itwin/presentation-hierarchies@2.0.1

## 0.2.0

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0
  - @itwin/presentation-hierarchies@2.0.0

## 0.1.4

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-hierarchies@2.0.0-alpha.22

## 0.1.3

### Patch Changes

- [#1606](https://github.com/iTwin/presentation/pull/1606): Fix instances of classes, hidden through `HiddenClass` or `HiddenSchema` custom attributes, affecting hierarchies created by `createModelsTree`, `createCategoriesTree` and `createClassificationsTree`.

  - Elements of such classes are no longer taken into account when determining whether nodes have children, or whether subjects, models, categories, definition containers and sub-models have content to display. They are also excluded from search results, together with their descendants, and no longer count towards the search limit.
  - Models, definition containers, classification tables and classifications of such classes are no longer displayed, together with their content. They're also no longer taken into account when determining whether their parent nodes have children, and are excluded from search results and paths.
  - In `createModelsTree`, elements in models of such classes, private models, or template models no longer count towards the label-search limit.
- [#1622](https://github.com/iTwin/presentation/pull/1622): Exclude template models and their contents from models, categories, and classifications trees, including cached IDs and hierarchy searches. Classifications trees now also exclude elements belonging to private models.
- [#1629](https://github.com/iTwin/presentation/pull/1629): Categories tree: Fixed descendants of private definition containers incorrectly appearing as root nodes after the hierarchy cache is populated, including when a hidden-class ancestor contains the private container.
- [#1628](https://github.com/iTwin/presentation/pull/1628): Cleaned up classifications tree ids provider to not save unnecessary data.
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.16
  - @itwin/presentation-hierarchies@2.0.0-alpha.21

## 0.1.2

### Patch Changes

- [#1604](https://github.com/iTwin/presentation/pull/1604): Fixed top-level category detection in models and categories tree definitions when excluded parents have included children.
- [#1611](https://github.com/iTwin/presentation/pull/1611): `createModelsTree`: Added an optional `includeOnlyVisibleNodeInstanceKeys` search flag to omit hidden model entries from paths returned by `createInstanceKeyPaths` and trees returned by `createSearchTree`. Hidden models remain included by default, and existing subject-visibility behavior is unchanged.
- [#1601](https://github.com/iTwin/presentation/pull/1601): Classifications tree: Fix classification tables indicating children when they contain no non-private root classifications.
- [#1610](https://github.com/iTwin/presentation/pull/1610): Narrowed the `className` type in search paths and search trees returned by `createModelsTree`, `createCategoriesTree` and `createClassificationsTree`.

  `createInstanceKeyPaths` now yields `ModelsTreeSearchPath` / `CategoriesTreeSearchPath` / `ClassificationsTreeSearchPath`, and `createSearchTree` resolves to `ModelsTreeSearchTree[]` / `CategoriesTreeSearchTree[]` / `ClassificationsTreeSearchTree[]`. In these types, `className` is a string union of the classes that specific hierarchy can return, so it can be switched on in a type-safe way without casting:

  - Models tree: `"BisCore.Subject" | "BisCore.GeometricModel3d" | "BisCore.SpatialCategory" | "BisCore.GeometricElement3d"`
  - Categories tree: `"BisCore.DefinitionContainer" | "BisCore.SpatialCategory" | "BisCore.DrawingCategory" | "BisCore.SubCategory" | "BisCore.GeometricModel3d" | "BisCore.GeometricModel2d" | "BisCore.GeometricElement3d" | "BisCore.GeometricElement2d"`
  - Classifications tree: `"ClassificationSystems.Classification" | "ClassificationSystems.ClassificationTable" | "BisCore.GeometricElement3d"`

- [#1603](https://github.com/iTwin/presentation/pull/1603): Classifications tree: Fix classifications incorrectly indicating children when all classified elements are excluded but share a category with unrelated included elements.

## 0.1.1

### Patch Changes

- [#1587](https://github.com/iTwin/presentation/pull/1587): Added `createClassificationsTree` to create configurable classification hierarchies with bound search helpers for labels and instance keys. Added `ClassificationsTreeNode` utilities for identifying and narrowing classifications tree nodes.
- [#1594](https://github.com/iTwin/presentation/pull/1594): Improved models tree and categories tree initial load performance by using the schema provider to validate class support instead of running separate metadata ECSQL queries.
- [#1598](https://github.com/iTwin/presentation/pull/1598): `createModelsTree`: Added `subjects.labelMerging`, `models.labelMerging` and `categories.labelMerging` hierarchy configuration options that control whether sibling Subject, Model and Category nodes with the same label are merged into a single node. All default to `"enable"`.

  Previously, only Subject and Category nodes were merged by label. Model nodes are now merged as well - set `models.labelMerging` to `"disable"` to keep them separate.

  ```ts
  const { definition } = createModelsTree({
    imodelAccess,
    hierarchyConfig: {
      subjects: { labelMerging: "disable" },
      models: { labelMerging: "disable" },
      categories: { labelMerging: "disable" },
    },
  });
  ```

- [#1584](https://github.com/iTwin/presentation/pull/1584): Added `createCategoriesTree` to create configurable 2D or 3D categories hierarchy definitions with bound label search helpers. Added `CategoriesTreeNode` utilities for identifying and narrowing categories tree nodes.
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.15
  - @itwin/presentation-hierarchies@2.0.0-alpha.20

## 0.1.0

### Minor Changes

- [#1576](https://github.com/iTwin/presentation/pull/1576): Initial release of `@itwin/presentation-tree-definitions`, providing a reusable, UI-independent models tree backed by iModel data. Includes `createModelsTree` for creating configurable hierarchy definitions with search helpers, and `ModelsTreeNode` for identifying subject, model, category, element, and element class grouping nodes.
