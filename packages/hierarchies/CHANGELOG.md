# @itwin/presentation-hierarchies

## 2.3.2

### Patch Changes

- [#1782](https://github.com/iTwin/presentation/pull/1782): Bump iTwin.js dependencies to `^5.16.1`.
- Updated dependencies:
  - @itwin/presentation-shared@3.0.2

## 2.3.1

### Patch Changes

- [#1781](https://github.com/iTwin/presentation/pull/1781): Version bump only
- Updated dependencies:
  - @itwin/presentation-shared@3.0.1

## 2.3.0

### Minor Changes

- [#1754](https://github.com/iTwin/presentation/pull/1754): `HierarchyProvider`: Added an optional `TNode` type parameter, which allows providers to narrow the type of nodes they return from `getNodes`. Parent nodes accepted by `getNodes` and `getNodeInstanceKeys` are narrowed accordingly. It defaults to `HierarchyNode`, so existing usages are unaffected.
  
  Also added an optional `TParentNode` type parameter to `GetHierarchyNodesProps`, which narrows the type of its `parentNode` attribute. It defaults to `ParentHierarchyNode`.
- [#1747](https://github.com/iTwin/presentation/pull/1747): `InstanceNodesQueryDefinition`: Added support for alternative queries. Setting `query` to `{ race: [...] }` runs all given queries in parallel, takes nodes from the one that responds first and cancels the others.
  
  This is useful when different queries perform better on different iModels. All alternatives are expected to return the same nodes.
  
  ```ts
  const hierarchyDefinition: HierarchyDefinition = {
    defineHierarchyLevel: async () => [
      {
        fullClassName: "BisCore.Element",
        query: { race: [{ ecsql: QUERY_1 }, { ecsql: QUERY_2 }] },
      },
    ],
  };
  ```
- [#1754](https://github.com/iTwin/presentation/pull/1754): Added `createStreamingIModelHierarchyProvider` for creating a hierarchy provider that streams iModel-based hierarchy levels, loading them in pages.
  
  The provider implements the `HierarchyProvider` interface, but doesn't group, sort or merge nodes - it returns them in hierarchy definition order. Instead of requesting all nodes of a hierarchy level at once, the provider requests them page by page as they're read, so a hierarchy level of any size can be loaded in full. The page size defaults to 1k rows and can be changed through the `pageSize` prop. The number of queries executed in parallel is limited by the `queryConcurrency` prop, which defaults to `10`. The iterator returned by `getNodes` has a `getContinuationToken` function that returns a token, identifying the last node it returned. The token can be passed to `getNodes` to continue loading the hierarchy level from the node that follows it. Similarly, the iterator returned by `getNodeInstanceKeys` has a `getContinuationToken` function for continuing to load instance keys:
  
  ```ts
  using provider = createStreamingIModelHierarchyProvider({ imodelAccess, hierarchyDefinition });
  
  // read the first 100 root nodes
  const nodes = [];
  const iterator = provider.getNodes({ parentNode: undefined });
  for await (const node of iterator) {
    nodes.push(node);
    if (nodes.length === 100) {
      break;
    }
  }
  
  // later, continue from the node that follows the last one
  for await (const node of provider.getNodes({ parentNode: undefined, continuationToken: iterator.getContinuationToken() })) {
    nodes.push(node);
  }
  ```
  
  `getNodes` fails with the new `InvalidContinuationTokenError` when the given `continuationToken` can't be used - it's malformed or was created for a different iModel, parent node, instance filter or hierarchy search. Whenever iModel data changes, all previously returned tokens become invalid, so consumers should discard them and load hierarchy levels again from the beginning. `getNodes` fails with the new `HierarchyRequestInterruptedError` when the hierarchy changes or the provider is disposed before all nodes are loaded.

### Patch Changes

- [#1765](https://github.com/iTwin/presentation/pull/1765): Bump iTwin.js Core dependencies to `^5.15.2`.
- [#1761](https://github.com/iTwin/presentation/pull/1761): iModel hierarchy provider: Cancelling an active query now frees its slot so the next queued query can start.
- [#1767](https://github.com/iTwin/presentation/pull/1767): `createIModelHierarchyProvider`: Improved performance of loading children for grouping nodes when results are not cached.
- Updated dependencies:
  - @itwin/presentation-shared@3.0.0

## 2.2.0

### Minor Changes

- [#1707](https://github.com/iTwin/presentation/pull/1707): Added `createIModelHierarchyNodePaths` function, which asynchronously loads paths of hierarchy nodes for the given instance key paths, e.g. the ones created by tree definitions' `createInstanceKeyPaths`. Each nodes path contains the same nodes that `HierarchyProvider.getNodes` returns when the hierarchy is loaded from the root down to the path's target.
  
  The function takes a `PathBasedHierarchyDefinition` - a hierarchy definition whose callbacks get a `path` of node identifiers to the parent node, instead of the parent node. Nodes with multiple instance keys, e.g. nodes merged by label, are not supported - the hierarchy must not have such nodes.
  
  ```ts
  const hierarchyDefinition: PathBasedHierarchyDefinition = {
    defineHierarchyLevel: async ({ path, createSelectClause }) => [
      // ...
    ],
  };
  for await (const nodesPath of createIModelHierarchyNodePaths({
    imodelAccess,
    hierarchyDefinition,
    paths: [{ path: [rootElementKey, childElementKey] }],
  })) {
    // ...
  }
  ```
  
  `NodeParser`, `NodePreProcessor` and `NodePostProcessor` got a `TParentProps` type parameter that specifies props identifying the parent of the node. It defaults to the `parentNode` attribute, so existing code is not affected.

## 2.1.1

### Patch Changes

- [#1719](https://github.com/iTwin/presentation/pull/1719): Bump iTwin.js Core dependencies to `5.15.1`.
- Updated dependencies:
  - @itwin/presentation-shared@2.2.1

## 2.1.0

### Minor Changes

- [#1677](https://github.com/iTwin/presentation/pull/1677): `NodesQueryClauseFactory`: Added support for filtering by `ECInstanceId` in `createFilterClauses`. Previously, `GenericInstanceFilter` rules referencing the `ECInstanceId` system property resulted in no instances being returned.
  
  The rule's `value.rawValue` is expected to be an `Id64String`, for example:
  
  ```ts
  const nodes = provider.getNodes({
    parentNode: undefined,
    instanceFilter: {
      propertyClassNames: ["BisCore.Element"],
      relatedInstances: [],
      rules: {
        sourceAlias: "this",
        propertyName: "ECInstanceId",
        operator: "is-equal",
        propertyTypeName: "long",
        value: { rawValue: "0x123", displayValue: "0x123" },
      },
    },
  });
  ```
  
  Supported operators are `is-equal`, `is-not-equal`, `less`, `less-or-equal`, `greater`, `greater-or-equal`, `is-null` and `is-not-null`.
- [#1711](https://github.com/iTwin/presentation/pull/1711): Added `NodesQueryRowsLimitExceededError`, which allows consumers to get hierarchy nodes when a hierarchy level exceeds the size limit.
  
  Hierarchy providers, created using `createIModelHierarchyProvider` or `createMergedIModelHierarchyProvider`, now throw `NodesQueryRowsLimitExceededError` from `getNodes` when the hierarchy level size limit is exceeded. In addition to `limit`, the error contains `nodes` - the hierarchy level's nodes, processed the same way as nodes returned by `getNodes`. Queries that exceeded the limit contribute nodes created from the rows that were read before the limit was exceeded, while the rest of the hierarchy level - other queries, generic nodes, and child hierarchy levels of hidden nodes - is created as usual.
  
  The error extends `RowsLimitExceededError`, so existing checks for `RowsLimitExceededError` keep working. Its `rows` list is always empty - use `nodes` instead. In the next major release, `NodesQueryRowsLimitExceededError` will no longer extend `RowsLimitExceededError`, so prefer checking for `NodesQueryRowsLimitExceededError` explicitly. In addition, `RowsLimitExceededError` now contains `rows` - the rows that were read before the limit was exceeded. The executor, created using `createLimitingECSqlQueryExecutor`, includes up to `limit` rows.
  
  `RowsLimitExceededError` got a new constructor overload that takes a `{ limit, rows }` props object. The constructor that only takes `limit` is deprecated - errors created with it have an empty `rows` list.
  
  ```ts
  try {
    for await (const node of provider.getNodes({ parentNode: undefined, hierarchyLevelSizeLimit: 100 })) {
      // handle node
    }
  } catch (e) {
    if (e instanceof NodesQueryRowsLimitExceededError) {
      // hierarchy nodes created before the limit was exceeded
      const nodes = e.nodes;
    }
  }
  ```

### Patch Changes

- [#1709](https://github.com/iTwin/presentation/pull/1709): Update iTwin.js Core dependencies to `5.14.5`.
- Updated dependencies:
  - @itwin/presentation-shared@2.2.0

## 2.0.1

### Patch Changes

- [#1672](https://github.com/iTwin/presentation/pull/1672): Bump iTwin.js Core dependencies to `5.14.4`.
- Updated dependencies:
  - @itwin/presentation-shared@2.1.0

## 2.0.0

### Major Changes

- 7b2a618172ad2d3a02dc8923f3454ccda6e75807: Change `HierarchyProvider.hierarchyChanged` argument to be required.
  
  This simplifies the API for users of `HierarchyProvider`, as they no longer need to check for `undefined` when handling hierarchy changes.
  
  For implementors of custom `HierarchyProvider`, this change means that they must always provide an even argument when raising the `hierarchyChanged` event. Since all members of the argument type are optional, it's okay to raise the even with an empty object, e.g.: `this.hierarchyChanged.raiseEvent({})`.
- 198da124c5547b23494769ea5e8aab694f39d073: Adjust `HierarchyDefinition` and `createMergedIModelHierarchyProvider` APIs for better usability with hierarchy definitions that require iModel access outside of their `defineHierarchyLevel` method.
  
  - `createMergedIModelHierarchyProvider`: Replaced `hierarchyDefinition` with `getHierarchyDefinition(imodelAccess)`, which creates a hierarchy definition for each iModel version. The latest version's definition handles pre-processing and post-processing of merged nodes.
  - Removed `imodelAccess` from `DefineHierarchyLevelProps`. Definitions that need iModel access must capture it when they are created instead of reading it from `defineHierarchyLevel` props.
  
  Before:
  
  ```ts
  createMergedIModelHierarchyProvider({
  	imodels,
  	hierarchyDefinition: {
  		async defineHierarchyLevel({ imodelAccess, parentNode }) {
  			return parentNode ? [] : [{ node: { key: "imodel", label: imodelAccess.imodelKey } }];
  		},
  	},
  });
  ```
  
  After:
  
  ```ts
  createMergedIModelHierarchyProvider({
  	imodels,
  	getHierarchyDefinition: (imodelAccess) => ({
  		async defineHierarchyLevel({ parentNode }) {
  			return parentNode ? [] : [{ node: { key: "imodel", label: imodelAccess.imodelKey } }];
  		},
  	}),
  });
  ```
- 71b2f0e279cc9f9fda9c46aa8785dce85bbe47fc: Removed `createNodesQueryClauseFactory` and `NodeSelectClauseColumnNames` from the public API.
  
  The `NodesQueryClauseFactory` is now created internally by `createIModelHierarchyProvider` and its methods (`createSelectClause`, `createFilterClauses`) are passed directly as props to `HierarchyDefinition.defineHierarchyLevel`.
  
  - Added `instanceLabelSelectClauseFactory` option to `createIModelHierarchyProvider` and `createMergedIModelHierarchyProvider` props, allowing consumers to override the default instance label select clause factory. Defaults to the result of `createIModelInstanceLabelSelectClauseFactory`.
  
  - Added `{ of: ... }` variant to `NodeSelectClauseProps.nodeLabel`, which delegates label select clause creation to the `IInstanceLabelSelectClauseFactory` used by the provided `createSelectClause` function. This replaces the previous pattern of manually calling `instanceLabelSelectClauseFactory.createSelectClause()` and wrapping the result in a selector.
  
  Before:
  
  ```ts
  const labelSelectClauseFactory = createIModelInstanceLabelSelectClauseFactory({ imodelAccess });
  const nodeSelectClauseFactory = createNodesQueryClauseFactory({ imodelAccess, instanceLabelSelectClauseFactory: labelSelectClauseFactory });
  const hierarchyDefinition: HierarchyDefinition = {
    async defineHierarchyLevel() {
      return [
        {
          fullClassName: "SomeClass",
          query: {
            ecsql: `
              SELECT ${await nodeSelectClauseFactory.createSelectClause({
                ecClassId: { selector: "this.ECClassId" },
                ecInstanceId: { selector: "this.ECInstanceId" },
                nodeLabel: { selector: await labelSelectClauseFactory.createSelectClause({ classAlias: "this", className: "SomeClass" }) },
              })}
              FROM SomeClass this
            `,
          },
        },
      ];
    },
  };
  ```
  
  After:
  
  ```ts
  // Note: if a custom `IInstanceLabelSelectClauseFactory` is needed, it should be supplied to `createIModelHierarchyProvider`
  // and will be used by the `createSelectClause` function provided to `defineHierarchyLevel`.
  const hierarchyDefinition: HierarchyDefinition = {
    async defineHierarchyLevel({ createSelectClause }) {
      return [
        {
          fullClassName: "SomeClass",
          query: {
            ecsql: `
              SELECT ${await createSelectClause({
                ecClassId: { selector: "this.ECClassId" },
                ecInstanceId: { selector: "this.ECInstanceId" },
                // Use `{ of: ... }` to delegate label creation to the instance label select clause factory
                nodeLabel: { of: { classAlias: "this", className: "SomeClass" } },
              })}
              FROM SomeClass this
            `,
          },
        },
      ];
    },
  };
  ```
- 7fb81ddd57acfc5f31790f19e79bba8b6cf10859: `createMergedIModelHierarchyProvider`: The `getHierarchyDefinition` prop now receives a props object `{ imodelAccess }` instead of a positional `imodelAccess` argument, so more props can be added later.
  
  Migration:
  
  ```ts
  const provider = createMergedIModelHierarchyProvider({
    imodels,
    // before
    getHierarchyDefinition: (imodelAccess) => createMyHierarchyDefinition({ imodelAccess }),
    // after
    getHierarchyDefinition: ({ imodelAccess }) => createMyHierarchyDefinition({ imodelAccess }),
  });
  ```
- e06a48b2877a1c93df51d7037fd8cca701af47a8: Support creating ECSQL query definitions based on instance filters, containing schema items that don't exist in the _current_ iModel.
  
  To support that, the `NodesQueryClauseFactory` created by `createNodesQueryClauseFactory` returns a query-disabling result when it encounters such schema items. To ensure that's possible,
  the `createNodesQueryClauseFactory` function should be called with `imodelAccess` that is passed to `HierarchyDefinition.defineHierarchyLevel`.
  
  **Breaking changes:**
  
  - `DefineHierarchyLevelProps.imodelKey` was replaced with `imodelAccess`. If needed, the key can be accessed using `imodelAccess.imodelKey`. This affects the following APIs:
    - `HierarchyDefinition.defineHierarchyLevel` (function that uses these props),
    - `DefineRootHierarchyLevelProps` (extends the props type),
    - `DefineInstanceNodeChildHierarchyLevelProps` (extends the props type).
- db0bef7d84e641214e2c376cf6e98539a3094856: Fix hierarchy search only handling a single (latest) iModel results when searching multi-iModel hierarchies.
  
  Notable API changes:
  
  - **BREAKING:** `NodeParser` (type of `HierarchyDefinition.parseNode` function) now gets a single props argument instead of multiple arguments. In addition, the props object now also contains an imodel key argument.
  
    ```ts
    // old:
    function myParser(row: [columnName: string]: any, parentNode?: HierarchyDefinitionParentNode) {
      // implementation...
    }
    // new:
    function myParser(props: { row: [columnName: string]: any; parentNode?: HierarchyDefinitionParentNode; imodelKey: string; }) {
      // implementation...
    }
    ```
  
  - Exposed `IModelInstanceKey` type, which extends `InstanceKey` with an optional `imodelKey` prop. This type is used in iModel-based instance nodes and is useful outside of this package, too.
  
  - Props for `HierarchyDefinition.defineHierarchyLevel` now include an `imodelKey` prop, identifying the iModel for which the hierarchy level is being requested. This change extends into `createPredicateBasedHierarchyDefinition` - it's props for defining root and child nodes also get the new prop.
- 3c65fce84d12aafaaaf5379e1a62623eca46e62d: Dropped CommonJS support. These packages are now published as ES modules (ESM) only.
- 6a00754233e6d1b8956a5fc7680829562156d659: Fixed a bug causing `HierarchyNode.autoExpand` flag to be set on non-grouping nodes, when `HierarchyFilteringPathOptions.autoExpand.depthInHierarchy` points to a grouping node whose child non-grouping node is not a filter target.
  
  **Breaking changes:**
  
  - `GroupingHierarchyNode` no longer contains `filtering` attribute. This was always the case, but now the types have been updated to match it.
  - Changed return type of `createHierarchyFilteringHelper`:
    - Removed `createChildNodePropsAsync` - it became an overload of `createChildNodeProps`, whose path matching is done through `asyncPathMatcher` callback.
    - `createChildNodeProps` now has multiple overloads and returns different types based on provided props. `autoExpand` flag is only returned when `parentKeys` are provided.
  - Renamed `HierarchyFilteringPathOptions.autoExpand` -> `HierarchyFilteringPathOptions.reveal` to match intent.
  - Changed `HierarchyFilteringPathOptions.reveal.depthInHierarchy` and `depthInPath` to use 0-based indexing instead of 1-based indexing.
  - Changed `HierarchyFilteringPathOptions.reveal.depthInHierarchy` to not set `autoExpand` flag on the node that is at the `depthInHierarchy` position.
- 61b0c43b6c737786a8230c965c77d09b566e84d3: `createInstanceKeysFilteredQuery` now correctly appends `IdSet` bindings in both positional and named binding formats, using the `IdSet` virtual table instead of `InVirtualSet`.
  
  Consumers that provide their own `LimitingECSqlQueryExecutor` or `imodelAccess` may now receive named bindings (`Record<string, ECSqlBinding>`) through the public `createQueryReader` path.
  
  To migrate, update custom query reader / executor implementations to handle both positional bindings (`ECSqlBinding[]`) and named bindings (`Record<string, ECSqlBinding>`), or use the default implementation provided by the `@itwin/presentation-core-interop` package, `createECSqlQueryExecutor` function.
- 3acdaa490b071032f4b18c3f47fc99aa491b5820: Use type-safe full class names.
  
  The full class names used in this package were defined as `string`, although we always expect them to be in specific format - either `Schema:Class` or `Schema.Class`. In many cases we rely on this format when parsing the name for compare or other purposes, so type safety for the format is highly beneficial. This change makes full class names type-safe(ier) through [TypeScript's template literal types](https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html), so that we can be sure that they are always in correct format.
  
  ## Breaking changes
  
  - `ClassGroupingNodeKey.className` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `PropertyOtherValuesGroupingNodeKey.properties[number].className` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `PropertyValueGroupingNodeKey.propertyClassName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `PropertyValueRangeGroupingNodeKey.propertyClassName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - A hierarchy node's `processingParams.grouping.byBaseClasses.fullClassNames` is now of type `EC.FullClassNameDotNotation[]` instead of `string[]`.
  - A hierarchy node's `processingParams.grouping.byProperties.propertiesClassName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `NodesQueryClauseFactory.createSelectClause` prop `grouping.byBaseClasses.fullClassNames` is now of type `EC.FullClassNameDotNotation[]` instead of `string[]`.
  - `NodesQueryClauseFactory.createSelectClause` prop `grouping.byProperties.propertiesClassName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `NodesQueryClauseFactory.createFilterClauses` prop `contentClass.fullName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `HierarchyNodesDefinition.fullClassName` is now of type `EC.FullClassNameDotNotation` instead of `string`.
  - `createPredicateBasedHierarchyDefinition` prop `hierarchies.childNodes[number].parentInstancesNodePredicate` now accepts `EC.FullClassNameDotNotation` instead of `string`.
  - `DefineInstanceNodeChildHierarchyLevelProps.parentNodeClassName` (provided to `HierarchyDefinition.defineHierarchyLevel`) is now of type `EC.FullClassNameDotNotation` instead of `string`.
  
  In many cases migration will be seamless, as long as the input string matches the expected format. In some cases (e.g. when assigning a string variable to one of the affected properties), you may need to use `normalizeFullClassName` from `@itwin/presentation-shared` to ensure the value is of the correct type:
  
  ```ts
  const myClassName: string = "MySchema.MyClass";
  
  // before
  const myClassGroupingNodeKey: ClassGroupingNodeKey = {
    type: "class-grouping",
    className: myClassName,
  };
  
  // after
  const myClassGroupingNodeKey: ClassGroupingNodeKey = {
    type: "class-grouping",
    // assigning `MySchema.MyClass` directly wouldn't require using `normalizeFullClassName` as the type would be correctly inferred, but if the class name is stored in a variable of type `string`, you need to use `normalizeFullClassName` to ensure it's of the correct type
    className: normalizeFullClassName(myClassName),
  };
  ```
- 3e0aa76008c3da102dd9ffdc46982eb1f2da9faa: Rename full‑hierarchy "filtering" to "search" across the package.
  
  Properties and APIs were renamed accordingly to clarify the distinction and avoid confusion between hierarchy‑wide search and per-hierarchy‑level filtering.
  
  **Breaking changes:**
  
  - Removed deprecated `extractFilteringProps`.
  - Removed deprecated `HierarchyNodeFilteringProps.create`.
  - Renamed `createHierarchyFilteringHelper` to `createHierarchySearchHelper`. It's return type was also adjusted for the rename:
    - `hasFilter` renamed to `hasSearch`,
    - `hasFilterTargetAncestor` renamed to `hasSearchTargetAncestor`,
    - `getChildNodeFilteringIdentifiers` renamed to `getChildNodeSearchIdentifiers`.
  - Renamed `HierarchyChangedEventArgs.filterChange` to `searchChange`.
  - Renamed `HierarchyProvider.setHierarchyFilter` to `setHierarchySearch`.
  - Renamed `createMergedIModelHierarchyProvider` prop `filtering` to `search`.
  - Renamed `HierarchyFilteringPath` to `HierarchySearchPath`.
  - Renamed `HierarchyFilteringPathOptions` to `HierarchySearchPathOptions`.
  - Renamed `NonGroupingHierarchyNode.filtering` to `search`. It's type was also adjusted for the rename:
    - `hasFilterTargetAncestor` renamed to `hasSearchTargetAncestor`,
    - `filteredChildrenIdentifierPaths` renamed to `childrenTargetPaths`,
    - `isFilterTarget` renamed to `isSearchTarget`,
    - `filterTargetOptions` renamed to `searchTargetOptions`.
- e77e4b44652b6a372c7c43f48709d19746e23c63: `HierarchySearchTree`: Accept deeply readonly paths and trees when building search trees. `HierarchySearchPath.normalize` also accepts readonly paths and now returns a deeply readonly result.
  
  Accepting additional paths does not mutate options on previously accepted trees, including frozen inputs.
- e9ef80880c776522ce3b2632c8c3c461e62d6444: The hierarchy provider returned by `mergeProviders` doesn't have the deprecated `dispose` method anymore. Use `[Symbol.dispose]` instead.
- 6ddae6ab5720e8900662497300256d520e543dfc: Full class and property names are now compared case-sensitively. Provide names using the casing defined by their EC schemas.
- fa1011be5a0a061505e8ba4aebb06e71395bc061: `ECSchemaProvider`: Added a `classDerivesFrom` method for checking whether one ECClass is the same as, or derives from, another. `createECSchemaProvider` (in `@itwin/presentation-core-interop`) implements it using the class hierarchy information it already loads, so the answer is returned synchronously once the hierarchy has been loaded and no additional round-trips to the iModel are needed.
  
  Also, `ECClassHierarchyInspector` and `createCachingECClassHierarchyInspector` have been deprecated. Because `ECSchemaProvider` now exposes `classDerivesFrom` directly, a separate class hierarchy inspector is no longer needed when setting up iModel access:
  
  ```ts
  // Before:
  import { createCachingECClassHierarchyInspector } from "@itwin/presentation-shared";
  import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
  
  const schemaProvider = createECSchemaProvider(imodel);
  const imodelAccess = {
    ...schemaProvider,
    ...createCachingECClassHierarchyInspector({ schemaProvider }),
    ...createECSqlQueryExecutor(imodel),
  };
  
  // After:
  import { createECSchemaProvider, createECSqlQueryExecutor } from "@itwin/presentation-core-interop";
  
  const imodelAccess = {
    ...createECSchemaProvider(imodel), // now also provides `classDerivesFrom`
    ...createECSqlQueryExecutor(imodel),
  };
  ```
  
  **Breaking changes:**
  
  - `ECSchemaProvider` now requires a `classDerivesFrom` method. Objects created via `createECSchemaProvider` get it automatically, so most consumers don't need to change anything. Only custom, hand-written `ECSchemaProvider` implementations need to add the method.
  
  - Renamed the `classHierarchyInspector` prop to `imodelAccess` on `createClassBasedInstanceLabelSelectClauseFactory`, `createBisInstanceLabelSelectClauseFactory` (both in `@itwin/presentation-shared`) and `createPredicateBasedHierarchyDefinition` (in `@itwin/presentation-hierarchies`). The prop's type is unchanged, so the value passed to it doesn't need to change - only the prop name:
  
      ```ts
      // Before:
      const classHierarchyInspector = createCachingECClassHierarchyInspector({ schemaProvider: createECSchemaProvider(imodel) });
      createPredicateBasedHierarchyDefinition({ classHierarchyInspector, hierarchy });
  
      // After:
      const imodelAccess = createECSchemaProvider(imodel);
      createPredicateBasedHierarchyDefinition({ imodelAccess, hierarchy });
      ```
- 5d2ee746b6514c50d88062db064367b3339fcd56: `EC` namespace interfaces in `@itwin/presentation-shared` no longer use `Promise` wrappers — once a schema is loaded via the still-async `ECSchemaProvider.getSchema`, all further navigation (`baseClass`, `is()`, `getProperty()`, `getProperties()`, `kindOfQuantity`, `relationshipClass`, `enumeration`, `abstractConstraint`) is synchronous.
  
  Additional changes:
  
  - Added an `EC.Class.getOwnProperties()` method that returns only the properties defined on the class itself, without inherited properties.
  - Added an `EC.EntityClass.getMixins()` method that returns all mixins applied to the entity class.
  - Added an `isHidden: boolean` property to `EC.Schema`, `EC.Class` (optional) and `EC.Property`. The property represents the `HiddenSchema`, `HiddenClass` and `HiddenProperty` custom attributes.
  - Added an optional `EC.Property.category` attribute.
  - Added a required `EC.RelationshipConstraint.constraintClasses` attribute.
  - Added missing optional `description` attributes to `EC.Schema` and `EC.Property`.
- 1577715f1501b20139c0e28c656f642ca73d3100: Add additional `baseClass` and `getDerivedClassNames` members to the `EC.Class` objects, returned by `ECSchemaProvider`.
  
  - `baseClass: EC.Class | undefined`
  - `getDerivedClassNames(props?: { onlyDirect?: boolean }): string[]`
- a3d12518b05b062c9bc08203100d13388a21cc91: Start using tree structure for defining hierarchy search paths.
  
  **Additions:**
  
  - `HierarchySearchTree` type that represents a tree structure of hierarchy search paths and is now used for hierarchy search implementation in `HierarchyProvider`.
  
    In addition to the type, there's also a namespace with the same name, providing utility functions for working with the tree structure:
    - `HierarchySearchTree.createBuilder` function to create a builder for hierarchy search trees, which can be used to create a tree from individual paths or to merge multiple trees together:
  
      ```ts
      const builder = HierarchySearchTree.createBuilder();
      builder.accept({ path: searchPath1 });
      builder.accept({ path: searchPath2 });
      builder.accept({ tree: partialSearchTree });
      const tree: HierarchySearchTree = builder.getTree();
      ```
  
      This is the preferred way to create a `HierarchySearchTree`, as it allows to create a tree without having to create an array first, as opposed to `HierarchySearchTree.createFromPathsList` function described below.
  
    - `HierarchySearchTree.createFromPathsList` function to create a hierarchy search tree from a list of hierarchy search paths. This is a quick & easy way to migrate from the old `HierarchySearchPath[]` structure to `HierarchySearchTree[]`, but it's' less efficient than using the builder if you need to create a tree from a large number of paths, as it needs to create an intermediate array.
  
      The recommended way to handle multiple search paths is to use the builder and call `accept` for each path, as it allows to create a tree without having to create an array first:
  
      ```ts
      // Instead of doing this:
      const searchPaths: HierarchySearchPath[] = [];
      for (const item of items) {
        searchPaths.push(createSearchPathForItem(item));
      }
      const tree: HierarchySearchTree = HierarchySearchTree.createFromPathsList(searchPaths);
  
      // Do this:
      const builder = HierarchySearchTree.createBuilder();
      for (const item of items) {
        builder.accept({ path: createSearchPathForItem(item) });
      }
      const tree: HierarchySearchTree = builder.getTree();
      ```
  
    - `HierarchySearchTree.mergeOptions` function to merge options of two hierarchy search trees. Used internally to merge options of the same nodes when creating a tree from a list of paths.
  
  - `HierarchyNode.getGroupingNodeLevel` utility function to get the level of a grouping node in the hierarchy. Convenient for specifying the `groupingLevel` prop in `HierarchySearchPath.options.reveal` and `HierarchySearchTree.options.autoExpand`.
  
  - `HierarchyNodeIdentifier.compare` static function to compare two `HierarchyNodeIdentifier` objects. Useful when using `HierarchyNodeIdentifier` as a key in a dictionary sorted set.
  
  **Breaking changes:**
  
  - `HierarchySearchPathOptions.reveal` type `{ depthInHierarchy: number }` was replaced with `{ groupingLevel: number }`.
  
    The `depthInHierarchy` option was only useful when revealing grouping nodes, the rename makes the intent more explicit. In addition, the `groupingLevel` option is only handled in the scope of one specific `InstancesNode` node that the options are supplied for, so handling this option is more efficient - we only need to handle it for grouping nodes, and look only as deep as the next grouped `InstancesNode` node.
  
    Migration:
  
    ```ts
    const groupingNode = getMyGroupingNode();
    const searchPath: HierarchySearchPath = {
      // ...
      options: {
        // before
        reveal: { depthInHierarchy: groupingNode.parentKeys.length },
  
        // after
        reveal: { groupingLevel: HierarchyNode.getGroupingNodeLevel(groupingNode) },
      },
    };
    ```
  
  - `HierarchyProvider.setHierarchySearch` now takes `{ paths: HierarchySearchTree[] }` instead of `{ paths: HierarchySearchPath[] }`.
  
    Migration:
  
    ```ts
    const provider: HierarchyProvider = getMyHierarchyProvider();
    const searchPaths: HierarchySearchPath[] = getMySearchPaths();
    provider.setHierarchySearch({
      // before
      paths: searchPaths,
  
      // after
      // - see `HierarchySearchTree.createFromPathsList` description above for more efficient way to do this
      // - quick migration:
      paths: await HierarchySearchTree.createFromPathsList(searchPaths),
    });
    ```
  
  - `createIModelHierarchyProvider` and `createMergedIModelHierarchyProvider` functions' `search` prop now takes `{ paths: HierarchySearchTree[] }` instead of `{ paths: HierarchySearchPath[] }`. Use `HierarchySearchTree.createFromPathsList` to do the conversion.
  
    Migration:
  
    ```ts
    const searchPaths: HierarchySearchPath[] = getMySearchPaths();
    const provider = createIModelHierarchyProvider({
      // ...
      search: {
        // before
        paths: searchPaths,
  
        // after
        // - see `HierarchySearchTree.createFromPathsList` description above for more efficient way to do this
        // - quick migration:
        paths: await HierarchySearchTree.createFromPathsList(searchPaths),
      },
    });
    ```
  
  - `HierarchyNode.search` changes:
    - Type of `childrenTargetPaths` has been changed from `HierarchySearchPath[]` to `HierarchySearchTree[]`.
    - `searchTargetOptions` was replaced with `options`, which is available not only for nodes with `isSearchTarget: true`, but all of them.
  
    The changes of this attribute are taken care of by the `createHierarchySearchHelper` changes described below.
  
  - `createHierarchySearchHelper` changes:
    - The first argument is now `HierarchySearchTree[]` instead of `HierarchySearchPath[]`.
    - The `createChildNodeProps` function of returned result no longer requires the `parentKeys` prop, but instead always requires the `nodeKey` prop.
  
    Migration:
  
    ```ts
    // Somewhere in `HierarchyProvider.getNodes` implementation...
  
    // Type of the first argument has changed, but it also changed on `HierarchyProvider`, so likely no changes are needed here. If the
    // type of `rootSearch.paths` is still `HierarchySearchPath[]` - use `HierarchySearchTree.createFromPathsList` to do the conversion.
    const helper = createHierarchySearchHelper(rootSearch?.paths, parentNode);
    for (const book of books) {
      const nodeKey: GenericNodeKey = { type: "generic", id: `book:${book.key}` };
      yield {
        key: nodeKey,
        label: book.title,
        children: false,
        parentKeys: [...parentNode.parentKeys, parentNode.key],
        // before
        ...searchHelper?.createChildNodeProps({ nodeKey, parentKeys }),
        // after
        ...searchHelper?.createChildNodeProps({ nodeKey }),
      };
    }
    ```
- d6174e069f47e5c98a88336631c63d2d9fbc7cc9: Change `NodePreProcessor` and `NodePostProcessor` function types to take a props object instead of a node.
  
  In addition, the props object now contains the `parentNode` property, which provides access to the parent node of the current node being processed. This allows for more context-aware processing of nodes within the hierarchy.
  
  The change breaks consumers that have `HierarchyDefinition` implementations with `preProcessNode` or `postProcessNode` functions defined. Reacting to the change is straightforward:
  
  ```ts
  const myHierarchyDefinition: HierarchyDefinition = {
    // Before:
    preProcessNode: async (node) => {
      // process node
    },
    postProcessNode: async (node) => {
      // process node
    },
  
    // After:
    preProcessNode: async ({ node, parentNode }) => {
      // process node with access to parentNode
    },
    postProcessNode: async ({ node, parentNode }) => {
      // process node with access to parentNode
    },
  
    // ... the rest of implementation
  };
  ```

### Minor Changes

- e9e42c3a513cb7d594351ee2244c7efe67cc4385: Added `HierarchyFilteringPathOptions.autoExpand` option to enable auto-expanding of filter target nodes.
- 60a1fb42a209cd6816c8d78e48573b0183294a1b: Add `createHierarchyProvider` utility function.
  
  This function simplifies the creation of custom hierarchy providers by allowing developers to define only the necessary methods, while providing default implementations for the rest. This enhancement improves developer experience and reduces boilerplate code when working with custom hierarchy providers in the `@itwin/presentation-hierarchies` package.
  
  **Before:**
  
  ```ts
  const beforeAsPlainObject: HierarchyProvider = {
    hierarchyChanged: new BeEvent(),
    async *getNodes({ parentNode }) {
      // yield nodes...
    },
    async *getNodeInstanceKeys() {},
    setFormatter() {},
    setHierarchySearch() {},
  };
  
  const beforeAsClassObject = new (class implements HierarchyProvider {
    public hierarchyChanged: new BeEvent(),
    public async *getNodes({ parentNode }) {
      // yield nodes...
    },
    public async *getNodeInstanceKeys() {},
    public setFormatter(formatter: IPrimitiveValueFormatter | undefined) {
      // set formatter...
      hierarchyChanged.raiseEvent({ formatterChange: { newFormatter: formatter } });
    },
    public setHierarchySearch() {},
  })();
  ```
  
  **After:**
  
  ```ts
  const afterAsPlainObject = createHierarchyProvider(() => ({
    async *getNodes({ parentNode }) {
      // yield nodes...
    },
  }));
  
  // or, provide implementation as a class instance:
  const afterAsClassObject = createHierarchyProvider(
    ({ hierarchyChanged }) =>
      new (class implements Pick<HierarchyProvider, "getNodes" | "setFormatter"> {
        public async *getNodes({ parentNode }): ReturnType<HierarchyProvider["getNodes"]> {
          // yield nodes...
        }
        public setFormatter(formatter: IPrimitiveValueFormatter | undefined) {
          // set formatter...
          hierarchyChanged.raiseEvent({ formatterChange: { newFormatter: formatter } });
        }
      })(),
  );
  ```
- e9ef80880c776522ce3b2632c8c3c461e62d6444: Add `createMergedIModelHierarchyProvider` for creating a hierarchy from multiple versions of the same iModel.
- bd68316f86bcec9cc5fb7af668e3c302adb5d172: Enhance `HierarchySearchTree.createBuilder()` by allowing it to process resulting hierarchy.
  
  Example:
  
  ```ts
  const builder = HierarchySearchTree.createBuilder<{ heat?: number }>();
  builder.accept({
    tree: subTree,
    handler: {
      onEntryHandled: ({ treeEntry, parentEntries }) => {
        // Assign some extra information to the entry and its ancestors. This will allow us to test
        // that we can use that information in `getTree` method to filter out entries.
        [...parentEntries, treeEntry].forEach((entry) => {
          entry.extras.heat ? entry.extras.heat++ : (entry.extras.heat = 1);
        });
      },
    },
  });
  const tree = builder.getTree({
    // Only include branches with heat > 5
    processEntry: ({ treeEntry }) => ((treeEntry.extras.heat ?? 0) > 5 ? treeEntry : undefined),
  });
  ```

### Patch Changes

- 76dc2ad8294433dd10023f1d04fe267369b30bc0: Fix nested property grouping for inherited properties by consistently using their declaring class.
- 9fae43cda09fc8a46ffb8848aa4426461e7b9b2f: Removed deprecated `FilterTargetGroupingNodeInfo` interface.
- 3fe271f35285bb8e620ed25919621246b727ebeb: Improved hierarchy load performance by memoizing the hidden-classes tree per selected class, avoiding repeated traversal of large derived-class hierarchies (notably improving the models tree).
  
  The memoization persists for the lifetime of the hierarchy provider's query factories. When iModel schemas may have changed, `createIModelHierarchyProvider` now re-creates its per-iModel factories in response to the `imodelChanged` event.
- 50e5c75b3ade510b08a58d4e69937b86decb1e65: Bump iTwin.js Core dependencies to `5.14.2`.
- fd2d3e6310d0cba43685310d439975a1142a33ee: Fixed a performance regression that made property grouping of large hierarchies dramatically slower.
  
  `createECSchemaProvider` now caches resolved schemas and the `EC.Class` objects built from them, so repeated `getSchema`/`getClass` calls and `EC.Property.class` accesses no longer trigger a new native schema view request or rebuild the class each time. Cached schemas are reused until the underlying schema view becomes outdated, at which point they are refreshed on next access. In addition, property grouping now resolves each properties class once instead of once per grouped node.
- e9ef80880c776522ce3b2632c8c3c461e62d6444: Fix `HierarchyNodeKey` methods `equals` and `compare` not handling different schema-class separators and casing.
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0

## 2.0.0-alpha.22

### Major Changes

- [#1660](https://github.com/iTwin/presentation/pull/1660): `createMergedIModelHierarchyProvider`: The `getHierarchyDefinition` prop now receives a props object `{ imodelAccess }` instead of a positional `imodelAccess` argument, so more props can be added later.

  Migration:

  ```ts
  const provider = createMergedIModelHierarchyProvider({
    imodels,
    // before
    getHierarchyDefinition: (imodelAccess) => createMyHierarchyDefinition({ imodelAccess }),
    // after
    getHierarchyDefinition: ({ imodelAccess }) => createMyHierarchyDefinition({ imodelAccess }),
  });
  ```

## 2.0.0-alpha.21

### Major Changes

- [#1627](https://github.com/iTwin/presentation/pull/1627): Adjust `HierarchyDefinition` and `createMergedIModelHierarchyProvider` APIs for better usability with hierarchy definitions that require iModel access outside of their `defineHierarchyLevel` method.

  - `createMergedIModelHierarchyProvider`: Replaced `hierarchyDefinition` with `getHierarchyDefinition(imodelAccess)`, which creates a hierarchy definition for each iModel version. The latest version's definition handles pre-processing and post-processing of merged nodes.
  - Removed `imodelAccess` from `DefineHierarchyLevelProps`. Definitions that need iModel access must capture it when they are created instead of reading it from `defineHierarchyLevel` props.

  Before:

  ```ts
  createMergedIModelHierarchyProvider({
  	imodels,
  	hierarchyDefinition: {
  		async defineHierarchyLevel({ imodelAccess, parentNode }) {
  			return parentNode ? [] : [{ node: { key: "imodel", label: imodelAccess.imodelKey } }];
  		},
  	},
  });
  ```

  After:

  ```ts
  createMergedIModelHierarchyProvider({
  	imodels,
  	getHierarchyDefinition: (imodelAccess) => ({
  		async defineHierarchyLevel({ parentNode }) {
  			return parentNode ? [] : [{ node: { key: "imodel", label: imodelAccess.imodelKey } }];
  		},
  	}),
  });
  ```
- [#1654](https://github.com/iTwin/presentation/pull/1654): `HierarchySearchTree`: Accept deeply readonly paths and trees when building search trees. `HierarchySearchPath.normalize` also accepts readonly paths and now returns a deeply readonly result.

  Accepting additional paths does not mutate options on previously accepted trees, including frozen inputs.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.16

## 2.0.0-alpha.20

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.15

## 2.0.0-alpha.19

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.14

## 2.0.0-alpha.18

### Major Changes

- [#1503](https://github.com/iTwin/presentation/pull/1503): Full class and property names are now compared case-sensitively. Provide names using the casing defined by their EC schemas.
- [#1491](https://github.com/iTwin/presentation/pull/1491): `ECSchemaProvider`: Added a `classDerivesFrom` method for checking whether one ECClass is the same as, or derives from, another. `createECSchemaProvider` (in `@itwin/presentation-core-interop`) implements it using the class hierarchy information it already loads, so the answer is returned synchronously once the hierarchy has been loaded and no additional round-trips to the iModel are needed.

  Also, `ECClassHierarchyInspector` and `createCachingECClassHierarchyInspector` have been deprecated. Because `ECSchemaProvider` now exposes `classDerivesFrom` directly, a separate class hierarchy inspector is no longer needed when setting up iModel access:

  ```ts
  // Before:
  import { createCachingECClassHierarchyInspector } from "@itwin/presentation-shared";
  import {
    createECSchemaProvider,
    createECSqlQueryExecutor,
  } from "@itwin/presentation-core-interop";

  const schemaProvider = createECSchemaProvider(imodel);
  const imodelAccess = {
    ...schemaProvider,
    ...createCachingECClassHierarchyInspector({ schemaProvider }),
    ...createECSqlQueryExecutor(imodel),
  };

  // After:
  import {
    createECSchemaProvider,
    createECSqlQueryExecutor,
  } from "@itwin/presentation-core-interop";

  const imodelAccess = {
    ...createECSchemaProvider(imodel), // now also provides `classDerivesFrom`
    ...createECSqlQueryExecutor(imodel),
  };
  ```

  **Breaking changes:**

  - `ECSchemaProvider` now requires a `classDerivesFrom` method. Objects created via `createECSchemaProvider` get it automatically, so most consumers don't need to change anything. Only custom, hand-written `ECSchemaProvider` implementations need to add the method.

  - Renamed the `classHierarchyInspector` prop to `imodelAccess` on `createClassBasedInstanceLabelSelectClauseFactory`, `createBisInstanceLabelSelectClauseFactory` (both in `@itwin/presentation-shared`) and `createPredicateBasedHierarchyDefinition` (in `@itwin/presentation-hierarchies`). The prop's type is unchanged, so the value passed to it doesn't need to change - only the prop name:

    ```ts
    // Before:
    const classHierarchyInspector = createCachingECClassHierarchyInspector({
      schemaProvider: createECSchemaProvider(imodel),
    });
    createPredicateBasedHierarchyDefinition({
      classHierarchyInspector,
      hierarchy,
    });

    // After:
    const imodelAccess = createECSchemaProvider(imodel);
    createPredicateBasedHierarchyDefinition({ imodelAccess, hierarchy });
    ```

- [#1394](https://github.com/iTwin/presentation/pull/1394): `EC` namespace interfaces in `@itwin/presentation-shared` no longer use `Promise` wrappers — once a schema is loaded via the still-async `ECSchemaProvider.getSchema`, all further navigation (`baseClass`, `is()`, `getProperty()`, `getProperties()`, `kindOfQuantity`, `relationshipClass`, `enumeration`, `abstractConstraint`) is synchronous.

  Additional changes:

  - The `EC.Class.getDerivedClasses()` method was replaced with `getDerivedClassNames(props?: { onlyDirect?: boolean })`. `ECSchemaProvider` can be used to load the derived classes by name, if needed.
  - The `getCustomAttributes()` method has been removed from `EC.Schema`, `EC.Class`, and `EC.Property` and replaced with an `isHidden: boolean` property. `EC.CustomAttributeSet` and `EC.CustomAttribute` types have been removed.
  - Added an `EC.Class.getOwnProperties()` method that returns only the properties defined on the class itself, without inherited properties.
  - Added an `EC.EntityClass.getMixins()` method that returns all mixins applied to the entity class.
  - Added an optional `EC.Property.category` attribute.
  - Added a required `EC.RelationshipConstraint.constraintClasses` attribute.
  - Added missing optional `description` attributes to `EC.Schema` and `EC.Property`.

### Patch Changes

- [#1495](https://github.com/iTwin/presentation/pull/1495): Fix nested property grouping for inherited properties by consistently using their declaring class.
- [#1518](https://github.com/iTwin/presentation/pull/1518): Improved hierarchy load performance by memoizing the hidden-classes tree per selected class, avoiding repeated traversal of large derived-class hierarchies (notably improving the models tree).

  The memoization persists for the lifetime of the hierarchy provider's query factories. When iModel schemas may have changed, `createIModelHierarchyProvider` now re-creates its per-iModel factories in response to the `imodelChanged` event.

- [#1511](https://github.com/iTwin/presentation/pull/1511): Fixed a performance regression that made property grouping of large hierarchies dramatically slower.

  `createECSchemaProvider` now caches resolved schemas and the `EC.Class` objects built from them, so repeated `getSchema`/`getClass` calls and `EC.Property.class` accesses no longer trigger a new native schema view request or rebuild the class each time. Cached schemas are reused until the underlying schema view becomes outdated, at which point they are refreshed on next access. In addition, property grouping now resolves each properties class once instead of once per grouped node.

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.13

## 2.0.0-alpha.17

### Major Changes

- [#1454](https://github.com/iTwin/presentation/pull/1454): Dropped CommonJS support. These packages are now published as ES modules (ESM) only.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.12

## 2.0.0-alpha.16

### Major Changes

- [#1350](https://github.com/iTwin/presentation/pull/1350): **Breaking:** `createInstanceKeysFilteredQuery` now correctly appends `IdSet` bindings in both positional and named binding formats, using the `IdSet` virtual table instead of `InVirtualSet`.

  Consumers that provide their own `LimitingECSqlQueryExecutor` or `imodelAccess` may now receive named bindings (`Record<string, ECSqlBinding>`) through the public `createQueryReader` path.

  To migrate, update custom query reader / executor implementations to handle both positional bindings (`ECSqlBinding[]`) and named bindings (`Record<string, ECSqlBinding>`), or use the default implementation provided by the `@itwin/presentation-core-interop` package, `createECSqlQueryExecutor` function.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.11

## 2.0.0-alpha.15

### Major Changes

- [#1307](https://github.com/iTwin/presentation/pull/1307): `HierarchyDefinition.defineHierarchyLevel` props (`DefineHierarchyLevelProps`) now includes two new properties: `instanceLabelSelectClauseFactory` and `nodeSelectClauseFactory`.

  These factories are automatically created and cached per-iModel by `createIModelHierarchyProvider` and passed to `HierarchyDefinition.defineHierarchyLevel` calls. Consumers may use these factories from props instead of creating their own, unless some custom behavior is required - consumers who need custom behavior can ignore the provided factories and create their own inside `defineHierarchyLevel`.

  While this change can be considered **breaking** as it adds two new required parameters to `defineHierarchyLevel`, it would only affect anyone calling `defineHierarchyLevel` directly, which is not a common scenario as this method is usually called by the presentation hierarchies framework. For typical consumers who are implementing `HierarchyDefinition` and defining `defineHierarchyLevel`, it should not cause any compile-time errors, as the new parameters are passed as a single object and can be easily ignored by using rest/spread operator.

  Before:

  ```ts
  const labelSelectClauseFactory = createIModelInstanceLabelSelectClauseFactory(
    { imodelAccess }
  );
  const nodeSelectClauseFactory = createNodesQueryClauseFactory({
    imodelAccess,
    instanceLabelSelectClauseFactory: labelSelectClauseFactory,
  });
  const hierarchyDefinition: HierarchyDefinition = {
    async defineHierarchyLevel() {
      return [
        {
          fullClassName: "SomeClass",
          query: {
            // use `labelSelectClauseFactory` and `nodeSelectClauseFactory` from the outer scope
            ecsql: `
              SELECT ${await nodeSelectClauseFactory.createSelectClause({
                ecClassId: { selector: "this.ECClassId" },
                ecInstanceId: { selector: "this.ECInstanceId" },
                nodeLabel: {
                  selector: await labelSelectClauseFactory.createSelectClause({
                    classAlias: "this",
                    className: "SomeClass",
                  }),
                },
              })}
              FROM SomeClass this
            `,
          },
        },
      ];
    },
  };
  ```

  After:

  ```ts
  const hierarchyDefinition: HierarchyDefinition = {
    async defineHierarchyLevel({
      instanceLabelSelectClauseFactory,
      nodeSelectClauseFactory,
    }) {
      return [
        {
          fullClassName: "SomeClass",
          query: {
            // use `instanceLabelSelectClauseFactory` and `nodeSelectClauseFactory` from props
            ecsql: `
              SELECT ${await nodeSelectClauseFactory.createSelectClause({
                ecClassId: { selector: "this.ECClassId" },
                ecInstanceId: { selector: "this.ECInstanceId" },
                nodeLabel: {
                  selector:
                    await instanceLabelSelectClauseFactory.createSelectClause({
                      classAlias: "this",
                      className: "SomeClass",
                    }),
                },
              })}
              FROM SomeClass this
            `,
          },
        },
      ];
    },
  };
  ```

### Patch Changes

- [#1308](https://github.com/iTwin/presentation/pull/1308): Adjust provider created by `createMergedIModelHierarchyProvider` to be more performant when dealing with a single iModel.
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.10

## 2.0.0-alpha.14

### Minor Changes

- [#1264](https://github.com/iTwin/presentation/pull/1264): Enhance `HierarchySearchTree.createBuilder()` by allowing it to process resulting hierarchy.

  Example:

  ```ts
  const builder = HierarchySearchTree.createBuilder<{ heat?: number }>();
  builder.accept({
    tree: subTree,
    handler: {
      onEntryHandled: ({ treeEntry, parentEntries }) => {
        // Assign some extra information to the entry and its ancestors. This will allow us to test
        // that we can use that information in `getTree` method to filter out entries.
        [...parentEntries, treeEntry].forEach((entry) => {
          entry.extras.heat ? entry.extras.heat++ : (entry.extras.heat = 1);
        });
      },
    },
  });
  const tree = builder.getTree({
    // Only include branches with heat > 5
    processEntry: ({ treeEntry }) =>
      (treeEntry.extras.heat ?? 0) > 5 ? treeEntry : undefined,
  });
  ```

### Patch Changes

- [#1256](https://github.com/iTwin/presentation/pull/1256): Fix `alpha` dependencies being specified with a range (`^`), allowing package manager to use higher versions, possibly with breaking changes.

## 2.0.0-alpha.13

### Major Changes

- [#1250](https://github.com/iTwin/presentation/pull/1250): Use type-safe full class names.

  The full class names used in this package were defined as `string`, although we always expect them to be in specific format - either `Schema:Class` or `Schema.Class`. In many cases we rely on this format when parsing the name for compare or other purposes, so type safety for the format is highly beneficial. This change makes full class names type-safe(ier) through [TypeScript's template literal types](https://www.typescriptlang.org/docs/handbook/2/template-literal-types.html), so that we can be sure that they are always in correct format.

  ## Breaking changes

  - `ClassGroupingNodeKey.className` is now of type `EC.FullClassName` instead of `string`.
  - `NodesQueryClauseFactory.createSelectClause` prop `grouping.byBaseClasses.fullClassNames` is now of type `EC.FullClassName[]` instead of `string[]`.
  - `NodesQueryClauseFactory.createSelectClause` prop `grouping.byProperties.propertiesClassName` is now of type `EC.FullClassName` instead of `string`.
  - `HierarchyNodesDefinition.fullClassName` is now of type `EC.FullClassName` instead of `string`.
  - `createPredicateBasedHierarchyDefinition` prop `hierarchies.childNodes[number].parentInstancesNodePredicate` now accepts `EC.FullClassName` instead of `string`.
  - `NodesQueryClauseFactory.createFilterClauses` prop `contentClass.fullName` is now of type `EC.FullClassName` instead of `string`.
  - `PropertyOtherValuesGroupingNodeKey.properties[number].className` is now of type `EC.FullClassName` instead of `string`.
  - `PropertyValueGroupingNodeKey.propertyClassName` is now of type `EC.FullClassName` instead of `string`.
  - `PropertyValueRangeGroupingNodeKey.propertyClassName` is now of type `EC.FullClassName` instead of `string`.

  In many cases migration will be seamless, as long as the input string matches the expected format. In some cases (e.g. when assigning a string variable to one of the affected properties), you may need to use `normalizeFullClassName` from `@itwin/presentation-shared` to ensure the value is of the correct type:

  ```ts
  const myClassName: string = "MySchema.MyClass";

  // before
  const myClassGroupingNodeKey: ClassGroupingNodeKey = {
    type: "class-grouping",
    className: myClassName,
  };

  // after
  const myClassGroupingNodeKey: ClassGroupingNodeKey = {
    type: "class-grouping",
    // assigning `MySchema.MyClass` directly wouldn't require using `normalizeFullClassName` as the type would be correctly inferred, but if the class name is stored in a variable of type `string`, you need to use `normalizeFullClassName` to ensure it's of the correct type
    className: normalizeFullClassName(myClassName),
  };
  ```

- [#1236](https://github.com/iTwin/presentation/pull/1236): Start using tree structure for defining hierarchy search paths.

  **Additions:**

  - `HierarchySearchTree` type that represents a tree structure of hierarchy search paths and is now used for hierarchy search implementation in `HierarchyProvider`.

    In addition to the type, there's also a namespace with the same name, providing utility functions for working with the tree structure:

    - `HierarchySearchTree.createBuilder` function to create a builder for hierarchy search trees, which can be used to create a tree from individual paths or to merge multiple trees together:

      ```ts
      const builder = HierarchySearchTree.createBuilder();
      builder.accept({ path: searchPath1 });
      builder.accept({ path: searchPath2 });
      builder.accept({ tree: partialSearchTree });
      const tree: HierarchySearchTree[] = builder.getTree();
      ```

      This is the preferred way to create a `HierarchySearchTree`, as it allows to create a tree without having to create an array first, as opposed to `HierarchySearchTree.createFromPathsList` function described below.

    - `HierarchySearchTree.createFromPathsList` function to create a hierarchy search tree from a list of hierarchy search paths. This is a quick & easy way to migrate from the old `HierarchySearchPath[]` structure to `HierarchySearchTree[]`, but it's' less efficient than using the builder if you need to create a tree from a large number of paths, as it needs to create an intermediate array.

      The recommended way to handle multiple search paths is to use the builder and call `accept` for each path, as it allows to create a tree without having to create an array first:

      ```ts
      // Instead of doing this:
      const searchPaths: HierarchySearchPath[] = [];
      for (const item of items) {
        searchPaths.push(createSearchPathForItem(item));
      }
      const tree: HierarchySearchTree[] =
        await HierarchySearchTree.createFromPathsList(searchPaths);

      // Do this:
      const builder = HierarchySearchTree.createBuilder();
      for (const item of items) {
        builder.accept({ path: createSearchPathForItem(item) });
      }
      const tree: HierarchySearchTree[] = builder.getTree();
      ```

    - `HierarchySearchTree.mergeOptions` function to merge options of two hierarchy search trees. Used internally to merge options of the same nodes when creating a tree from a list of paths.

  - `HierarchyNode.getGroupingNodeLevel` utility function to get the level of a grouping node in the hierarchy. Convenient for specifying the `groupingLevel` prop in `HierarchySearchPath.options.reveal` and `HierarchySearchTree.options.autoExpand`.

  - `HierarchyNodeIdentifier.compare` static function to compare two `HierarchyNodeIdentifier` objects. Useful when using `HierarchyNodeIdentifier` as a key in a dictionary sorted set.

  **Breaking changes:**

  - `HierarchySearchPathOptions.reveal` type `{ depthInHierarchy: number }` was replaced with `{ groupingLevel: number }`.

    The `depthInHierarchy` option was only useful when revealing grouping nodes, the rename makes the intent more explicit. In addition, the `groupingLevel` option is only handled in the scope of one specific `InstancesNode` node that the options are supplied for, so handling this option is more efficient - we only need to handle it for grouping nodes, and look only as deep as the next grouped `InstancesNode` node.

    Migration:

    ```ts
    const groupingNode = getMyGroupingNode();
    const searchPath: HierarchySearchPath = {
      // ...
      options: {
        // before
        reveal: { depthInHierarchy: groupingNode.parentKeys.length },

        // after
        reveal: {
          groupingLevel: HierarchyNode.getGroupingNodeLevel(groupingNode),
        },
      },
    };
    ```

  - `HierarchyProvider.setHierarchySearch` now takes `{ paths: HierarchySearchTree[] }` instead of `{ paths: HierarchySearchPath[] }`.

    Migration:

    ```ts
    const provider: HierarchyProvider = getMyHierarchyProvider();
    const searchPaths: HierarchySearchPath[] = getMySearchPaths();
    provider.setHierarchySearch({
      // before
      paths: searchPaths,

      // after
      // - see `HierarchySearchTree.createFromPathsList` description above for more efficient way to do this
      // - quick migration:
      paths: await HierarchySearchTree.createFromPathsList(searchPaths),
    });
    ```

  - `createIModelHierarchyProvider` and `createMergedIModelHierarchyProvider` functions' `search` prop now takes `{ paths: HierarchySearchTree[] }` instead of `{ paths: HierarchySearchPath[] }`. Use `HierarchySearchTree.createFromPathsList` to do the conversion.

    Migration:

    ```ts
    const searchPaths: HierarchySearchPath[] = getMySearchPaths();
    const provider = createIModelHierarchyProvider({
      // ...
      search: {
        // before
        paths: searchPaths,

        // after
        // - see `HierarchySearchTree.createFromPathsList` description above for more efficient way to do this
        // - quick migration:
        paths: await HierarchySearchTree.createFromPathsList(searchPaths),
      },
    });
    ```

  - `HierarchyNode.search` changes:

    - Type of `childrenTargetPaths` has been changed from `HierarchySearchPath[]` to `HierarchySearchTree[]`.
    - `searchTargetOptions` was replaced with `options`, which is available not only for nodes with `isSearchTarget: true`, but all of them.

    The changes of this attribute are taken care of by the `createHierarchySearchHelper` changes described below.

  - `createHierarchySearchHelper` changes:

    - The first argument is now `HierarchySearchTree[]` instead of `HierarchySearchPath[]`.
    - The `createChildNodeProps` function of returned result no longer requires the `parentKeys` prop, but instead always requires the `nodeKey` prop.

    Migration:

    ```ts
    // Somewhere in `HierarchyProvider.getNodes` implementation...

    // Type of the first argument has changed, but it also changed on `HierarchyProvider`, so likely no changes are needed here. If the
    // type of `rootSearch.paths` is still `HierarchySearchPath[]` - use `HierarchySearchTree.createFromPathsList` to do the conversion.
    const helper = createHierarchySearchHelper(rootSearch?.paths, parentNode);
    for (const book of books) {
      const nodeKey: GenericNodeKey = { type: "generic", id: `book:${book.key}` };
      yield {
        key: nodeKey,
        label: book.title,
        children: false,
        parentKeys: [...parentNode.parentKeys, parentNode.key],
        // before
        ...searchHelper?.createChildNodeProps({ nodeKey, parentKeys }),
        // after
        ...searchHelper?.createChildNodeProps({ nodeKey }),
      };
    }
    ```

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.9

## 2.0.0-alpha.12

### Patch Changes

- [#1229](https://github.com/iTwin/presentation/pull/1229): Version bump
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.8

## 2.0.0-alpha.11

### Major Changes

- [#1198](https://github.com/iTwin/presentation/pull/1198): Change `HierarchyProvider.hierarchyChanged` argument to be required.

  This simplifies the API for users of `HierarchyProvider`, as they no longer need to check for `undefined` when handling hierarchy changes.

  For implementors of custom `HierarchyProvider`, this change means that they must always provide an even argument when raising the `hierarchyChanged` event. Since all members of the argument type are optional, it's okay to raise the even with an empty object, e.g.: `this.hierarchyChanged.raiseEvent({})`.

- [#1202](https://github.com/iTwin/presentation/pull/1202): Change `NodePreProcessor` and `NodePostProcessor` function types to take a props object instead of a node.

  In addition, the props object now contains the `parentNode` property, which provides access to the parent node of the current node being processed. This allows for more context-aware processing of nodes within the hierarchy.

  The change breaks consumers that have `HierarchyDefinition` implementations with `preProcessNode` or `postProcessNode` functions defined. Reacting to the change is straightforward:

  ```ts
  const myHierarchyDefinition: HierarchyDefinition = {
    // Before:
    preProcessNode: async (node) => {
      // process node
    },
    postProcessNode: async (node) => {
      // process node
    },

    // After:
    preProcessNode: async ({ node, parentNode }) => {
      // process node with access to parentNode
    },
    postProcessNode: async ({ node, parentNode }) => {
      // process node with access to parentNode
    },

    // ... the rest of implementation
  };
  ```

### Minor Changes

- [#1204](https://github.com/iTwin/presentation/pull/1204): Add `createHierarchyProvider` utility function.

  This function simplifies the creation of custom hierarchy providers by allowing developers to define only the necessary methods, while providing default implementations for the rest. This enhancement improves developer experience and reduces boilerplate code when working with custom hierarchy providers in the `@itwin/presentation-hierarchies` package.

  **Before:**

  ```ts
  const beforeAsPlainObject: HierarchyProvider = {
    hierarchyChanged: new BeEvent(),
    async *getNodes({ parentNode }) {
      // yield nodes...
    },
    async *getNodeInstanceKeys() {},
    setFormatter() {},
    setHierarchySearch() {},
  };

  const beforeAsClassObject = new (class implements HierarchyProvider {
    public hierarchyChanged: new BeEvent(),
    public async *getNodes({ parentNode }) {
      // yield nodes...
    },
    public async *getNodeInstanceKeys() {},
    public setFormatter(formatter: IPrimitiveValueFormatter | undefined) {
      // set formatter...
      hierarchyChanged.raiseEvent({ formatterChange: { newFormatter: formatter } });
    },
    public setHierarchySearch() {},
  })();
  ```

  **After:**

  ```ts
  const afterAsPlainObject = createHierarchyProvider(() => ({
    async *getNodes({ parentNode }) {
      // yield nodes...
    },
  }));

  // or, provide implementation as a class instance:
  const afterAsClassObject = createHierarchyProvider(
    ({ hierarchyChanged }) =>
      new (class
        implements Pick<HierarchyProvider, "getNodes" | "setFormatter">
      {
        public async *getNodes({
          parentNode,
        }): ReturnType<HierarchyProvider["getNodes"]> {
          // yield nodes...
        }
        public setFormatter(formatter: IPrimitiveValueFormatter | undefined) {
          // set formatter...
          hierarchyChanged.raiseEvent({
            formatterChange: { newFormatter: formatter },
          });
        }
      })()
  );
  ```

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.7

## 2.0.0-alpha.10

### Patch Changes

- [#1180](https://github.com/iTwin/presentation/pull/1180): Version bump
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.6

## 2.0.0-alpha.9

### Major Changes

- [#1150](https://github.com/iTwin/presentation/pull/1150): Support creating ECSQL query definitions based on instance filters, containing schema items that don't exist in the _current_ iModel.

  To support that, the `NodesQueryClauseFactory` created by `createNodesQueryClauseFactory` returns a query-disabling result when it encounters such schema items. To ensure that's possible,
  the `createNodesQueryClauseFactory` function should be called with `imodelAccess` that is passed to `HierarchyDefinition.defineHierarchyLevel`.

  **Breaking changes:**

  - `DefineHierarchyLevelProps.imodelKey` was replaced with `imodelAccess`. If needed, the key can be accessed using `imodelAccess.imodelKey`. This affects the following APIs:
    - `HierarchyDefinition.defineHierarchyLevel` (function that uses these props),
    - `DefineRootHierarchyLevelProps` (extends the props type),
    - `DefineInstanceNodeChildHierarchyLevelProps` (extends the props type).

## 2.0.0-alpha.8

### Minor Changes

- [#1137](https://github.com/iTwin/presentation/pull/1137): Fix hierarchy search only handling a single (latest) iModel results when searching multi-iModel hierarchies.

  Notable API changes:

  - **BREAKING:** `NodeParser` (type of `HierarchyDefinition.parseNode` function) now gets a single props argument instead of multiple arguments. In addition, the props object now also contains an imodel key argument.

    ```ts
    // old:
    function myParser(row: [columnName: string]: any, parentNode?: HierarchyDefinitionParentNode) {
      // implementation...
    }
    // new:
    function myParser(props: { row: [columnName: string]: any; parentNode?: HierarchyDefinitionParentNode; imodelKey: string; }) {
      // implementation...
    }
    ```

  - Exposed `IModelInstanceKey` type, which extends `InstanceKey` with an optional `imodelKey` prop. This type is used in iModel-based instance nodes and is useful outside of this package, too.
  - Props for `HierarchyDefinition.defineHierarchyLevel` now include an `imodelKey` prop, identifying the iModel for which the hierarchy level is being requested. This change extends into `createPredicateBasedHierarchyDefinition` - it's props for defining root and child nodes also get the new prop.

### Patch Changes

- [#1137](https://github.com/iTwin/presentation/pull/1137): Add and use a more robust way to check full class names for equality - `compareFullClassNames` function.

  The function compares full class names in case-insensitive way, ignoring different supported schema-class name separators (`:` or `.`).

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.5

## 2.0.0-alpha.7

### Minor Changes

- [#1011](https://github.com/iTwin/presentation/pull/1011): Rename full‑hierarchy "filtering" to "search" across the package.

  Properties and APIs were renamed accordingly to clarify the distinction and avoid confusion between hierarchy‑wide search and per-hierarchy‑level filtering.

  **Breaking changes:**

  - Removed deprecated `extractFilteringProps`.
  - Removed deprecated `HierarchyNodeFilteringProps.create`.
  - Renamed `createHierarchyFilteringHelper` to `createHierarchySearchHelper`. It's return type was also adjusted for the rename:
    - `hasFilter` renamed to `hasSearch`,
    - `hasFilterTargetAncestor` renamed to `hasSearchTargetAncestor`,
    - `getChildNodeFilteringIdentifiers` renamed to `getChildNodeSearchIdentifiers`.
  - Renamed `HierarchyChangedEventArgs.filterChange` to `searchChange`.
  - Renamed `HierarchyProvider.setHierarchyFilter` to `setHierarchySearch`.
  - Renamed `createMergedIModelHierarchyProvider` prop `filtering` to `search.
  - Renamed `HierarchyFilteringPath` to `HierarchySearchPath`.
  - Renamed `HierarchyFilteringPathOptions` to `HierarchySearchPathOptions`.
  - Renamed `NonGroupingHierarchyNode.filtering` to `search`. It's type was also adjusted for the rename:
    - `hasFilterTargetAncestor` renamed to `hasSearchTargetAncestor`,
    - `filteredChildrenIdentifierPaths` renamed to `childrenTargetPaths`,
    - `isFilterTarget` renamed to `isSearchTarget`,
    - `filterTargetOptions` renamed to `searchTargetOptions`.

## 2.0.0-alpha.6

### Major Changes

- 6a00754233e6d1b8956a5fc7680829562156d659: Fixed a bug causing `HierarchyNode.autoExpand` flag to be set on non-grouping nodes, when `HierarchyFilteringPathOptions.autoExpand.depthInHierarchy` points to a grouping node whose child non-grouping node is not a filter target.

  **Breaking changes:**

  - `GroupingHierarchyNode` no longer contains `filtering` attribute. This was always the case, but now the types have been updated to match it.
  - Changed return type of `createHierarchyFilteringHelper`:
    - Removed `createChildNodePropsAsync` - it became an overload of `createChildNodeProps`, whose path matching is done through `asyncPathMatcher` callback.
    - `createChildNodeProps` now has multiple overloads and returns different types based on provided props. `autoExpand` flag is only returned when `parentKeys` are provided.
  - Renamed `HierarchyFilteringPathOptions.autoExpand` -> `HierarchyFilteringPathOptions.reveal` to match intent.
  - Changed `HierarchyFilteringPathOptions.reveal.depthInHierarchy` and `depthInPath` to use 0-based indexing instead of 1-based indexing.
  - Changed `HierarchyFilteringPathOptions.reveal.depthInHierarchy` to not set `autoExpand` flag on the node that is at the `depthInHierarchy` position.

- e9ef80880c776522ce3b2632c8c3c461e62d6444: The hierarchy provider returned by `mergeProviders` doesn't have the deprecated `dispose` method anymore. Use `[Symbol.dispose]` instead.

### Minor Changes

- e9e42c3a513cb7d594351ee2244c7efe67cc4385: Added `HierarchyFilteringPathOptions.autoExpand` option to enable auto-expanding of filter target nodes.
- e9ef80880c776522ce3b2632c8c3c461e62d6444: Add an experimental (`@alpha`) function `createMergedIModelHierarchyProvider` for creating a hierarchy from multiple versions of the same iModel.

### Patch Changes

- e9ef80880c776522ce3b2632c8c3c461e62d6444: Fix `HierarchyNodeKey` methods `equals` and `compare` not handling different schema-class separators and casing.
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.4

## 2.0.0-alpha.5

### Patch Changes

- [#1112](https://github.com/iTwin/presentation/pull/1112): Version bump
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.3

## 2.0.0-alpha.4

### Patch Changes

- [#1042](https://github.com/iTwin/presentation/pull/1042): Version bump
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.2

## 2.0.0-alpha.3

### Patch Changes

- [#1031](https://github.com/iTwin/presentation/pull/1031): Version bump

## 2.0.0-alpha.2

### Patch Changes

- [#1005](https://github.com/iTwin/presentation/pull/1005): Removed deprecated `FilterTargetGroupingNodeInfo` interface.

## 2.0.0-alpha.1

### Patch Changes

- [#985](https://github.com/iTwin/presentation/pull/985): Add support for `itwinjs-core@5`
- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.1

## 2.0.0-alpha.0

### Major Changes

- [#954](https://github.com/iTwin/presentation/pull/954): Add additional requirements for types in `EC` metadata namespace, whose objects are returned by `ECSchemaProvider`.

  - `EC.Schema`, `EC.Class` and `EC.Property` now all have an async `getCustomAttributes()` method that returns an `EC.CustomAttributeSet`, allowing consumers to access custom attributes of these schema items.
  - `EC.Class` now additionally has these members:
    - `baseClass: Promise<Class | undefined>`
    - `getDerivedClasses(): Promise<Class[]>`

  While this is an addition, it's considered a breaking change, because objects of the updated types are expected to be supplied to us by consumers.

  In reality, consumers will likely use `@itwin/presentation-core-interop` package for creating them, and the package has been updated to handle the change, so reacting to the breaking change is as simple as bumping the version of `@itwin/presentation-core-interop` package in the consumer's `package.json`.

### Patch Changes

- [#954](https://github.com/iTwin/presentation/pull/954): Fix `HiddenSchema` and `HiddenClass` custom attributes not being taken into account when creating ECSQL query for hierarchies.

  This is achieved through a `createFilterClauses` function change in `NodesQueryClauseFactory` implementation, created by `createNodesQueryClauseFactory` factory. Now the implementation checks the custom attributes of content class' derived classes and includes appropriate filters in the returned `where` clause.

- Updated dependencies:
  - @itwin/presentation-shared@2.0.0-alpha.0

## 1.7.23

### Patch Changes

- [#1650](https://github.com/iTwin/presentation/pull/1650): Update iTwin.js Core dependencies to `5.14.3`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.24

## 1.7.22

### Patch Changes

- [#1580](https://github.com/iTwin/presentation/pull/1580): Update iTwin.js Core dependencies to `5.14.2`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.23

## 1.7.21

### Patch Changes

- [#1543](https://github.com/iTwin/presentation/pull/1543): Update iTwin.js core dependencies to `^5.13.1` and refresh related tooling/test dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.22

## 1.7.20

### Patch Changes

- [#1500](https://github.com/iTwin/presentation/pull/1500): Update iTwin.js core dependencies to ^5.12.4 and refresh related tooling/test dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.20

## 1.7.19

### Patch Changes

- [#1473](https://github.com/iTwin/presentation/pull/1473): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.19

## 1.7.18

### Patch Changes

- [#1430](https://github.com/iTwin/presentation/pull/1430): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.18

## 1.7.17

### Patch Changes

- [#1400](https://github.com/iTwin/presentation/pull/1400): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.17

## 1.7.16

### Patch Changes

- [#1390](https://github.com/iTwin/presentation/pull/1390): Update `@itwin/core-*` dependencies to `^5.10.0`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.16

## 1.7.15

### Patch Changes

- [#1358](https://github.com/iTwin/presentation/pull/1358): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.14

## 1.7.14

### Patch Changes

- [#1338](https://github.com/iTwin/presentation/pull/1338): Bump iTwin.js core dependencies to `^5.9.1`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.13

## 1.7.13

### Patch Changes

- [#1313](https://github.com/iTwin/presentation/pull/1313): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.12

## 1.7.12

### Patch Changes

- [#1286](https://github.com/iTwin/presentation/pull/1286): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.11

## 1.7.11

### Patch Changes

- [#1242](https://github.com/iTwin/presentation/pull/1242): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.10

## 1.7.10

### Patch Changes

- [#1215](https://github.com/iTwin/presentation/pull/1215): Update dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.9

## 1.7.9

### Patch Changes

- [#1208](https://github.com/iTwin/presentation/pull/1208): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.8

## 1.7.8

### Patch Changes

- [#1168](https://github.com/iTwin/presentation/pull/1168): Bump dependencies.
- [#1161](https://github.com/iTwin/presentation/pull/1161): Bump iTwin.js dependencies to `^5.5.0`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.7

## 1.7.7

### Patch Changes

- [#1152](https://github.com/iTwin/presentation/pull/1152): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.6

## 1.7.6

### Patch Changes

- [#1139](https://github.com/iTwin/presentation/pull/1139): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.5

## 1.7.5

### Patch Changes

- [#1124](https://github.com/iTwin/presentation/pull/1124): Bump dependencies.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.4

## 1.7.4

### Patch Changes

- [#1088](https://github.com/iTwin/presentation/pull/1088): Fix restart tokens not being unique when they need to, causing queries to be cancelled.

## 1.7.3

### Patch Changes

- [#1083](https://github.com/iTwin/presentation/pull/1083): Add unique guid to existing restart tokens, and add restart tokens to executed queries.

## 1.7.2

### Patch Changes

- [#1039](https://github.com/iTwin/presentation/pull/1039): Bump iTwin.js core dependencies to `^5.1.1`.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.3

## 1.7.1

### Patch Changes

- [#1024](https://github.com/iTwin/presentation/pull/1024): Update `depthInPath` documentation. Clarified that it does not set auto-expand for node that is at `depthInPath` position.

## 1.7.0

### Minor Changes

- 8f7d200926b93e862276e1f978f6c891691e0dae: Refactored specifying the depth / level to which filtering path should be auto-expanded.

  - Deprecated `FilteringPathAutoExpandOption` and `FilterTargetGroupingNodeInfo`.
  - Added `FilteringPathAutoExpandDepthInPath` and `FilteringPathAutoExpandDepthInHierarchy` which should be used instead.

  Migration:

  ```ts
  const pathExpandedToInstanceInPath: HierarchyFilteringPath = {
    path: [instanceKey1, instanceKey2, instanceKey3],
    options: {
      // deprecated:
      autoExpand: { depth: 1 },
      // do this instead:
      autoExpand: { depthInPath: 1 },
    },
  };

  const pathExpandedToGroupingNode: HierarchyFilteringPath = {
    path: [instanceKey1, instanceKey2, instanceKey3],
    options: {
      // deprecated:
      autoExpand: { depth: 1, key: groupingNodeKey },
      // also deprecated:
      autoExpand: { depth: 1, includeGroupingNodes: true },
      // do this instead:
      autoExpand: { depthInHierarchy: 1 },
    },
  };
  ```

## 1.6.1

### Patch Changes

- [#1010](https://github.com/iTwin/presentation/pull/1010): Fixed `HierarchyFilteringPathOptions.autoExpand` depth option not working properly with grouping nodes. Added `includeGroupingNodes` attribute to `FilteringPathAutoExpandOption`, which allows auto-expanding only desired gouping nodes, when set together with `depth` value.

## 1.6.0

### Minor Changes

- 69a2db67917f84e99d532e8e9aabbc02ec262d91: `HierarchyFilteringPathOptions.autoExpand` is now of type:

  ```ts
  autoExpand?: { depth: number } | boolean;
  ```

  When `depth` is set, only nodes up to specified `depth` in `HierarchyFilteringPath` will have `autoExpand` option set.

## 1.5.1

### Patch Changes

- [#982](https://github.com/iTwin/presentation/pull/982): Update itwinjs-core dependencies to v5.0.0
- Updated dependencies:
  - @itwin/presentation-shared@1.2.2

## 1.5.0

### Minor Changes

- [#962](https://github.com/iTwin/presentation/pull/962): `createChildNodePropsAsync` function, returned by `createHierarchyFilteringHelper`, may now return either a Promise, or the value synchronously. Either way, the result may be awaited, but for cases when the `createChildNodePropsAsync` function is called many times, not having to await on it provides performance improvement.

  **Before:**

  ```ts
  const childNodeProps = await createHierarchyFilteringHelper(
    undefined,
    undefined
  ).createChildNodePropsAsync({
    pathMatcher: (identifier): boolean | Promise<boolean> => {
      return false;
    },
  });
  ```

  **After:**

  - **Option A:** check if it's a Promise before awaiting:

    Use this when you want to get slightly better performance by avoiding unnecessary `await`.

    ```ts
    const childNodePropsPossiblyPromise = createHierarchyFilteringHelper(undefined, undefined).createChildNodePropsAsync({
      pathMatcher: (identifier): boolean | Promise<boolean> => {
        return false;
      },
    });
    const childNodeProps = childNodePropsPossiblyPromise instanceOf Promise ? await childNodePropsPossiblyPromise : childNodePropsPossiblyPromise;
    ```

  - **Option B:** always await

    Use this if pathMatcher always returns a Promise or you prefer a simpler pattern.

    ```ts
    const childNodeProps = await createHierarchyFilteringHelper(
      undefined,
      undefined
    ).createChildNodePropsAsync({
      pathMatcher: async (identifier): Promise<boolean> => {
        return false;
      },
    });
    ```

## 1.4.2

### Patch Changes

- [#909](https://github.com/iTwin/presentation/pull/909): Do not use `dev` versions of `@itwin/*` packages.
- Updated dependencies:
  - @itwin/presentation-shared@1.2.1

## 1.4.1

### Patch Changes

- [#828](https://github.com/iTwin/presentation/pull/828): Polyfill `Symbol.dispose` and `Symbol.asyncDispose` to make sure that code using the upcoming JS recource management API works in all environments.

## 1.4.0

### Minor Changes

- [#802](https://github.com/iTwin/presentation/pull/802): Prefer `Symbol.dispose` over `dispose` for disposable objects.

  The package contained a number of types for disposable objects, that had a requirement of `dispose` method being called on them after they are no longer needed. In conjunction with the `using` utility from `@itwin/core-bentley`, usage of such objects looked like this:

  ```ts
  class MyDisposable() {
    dispose() {
      // do some cleanup
    }
  }
  using(new MyDisposable(), (obj) => {
    // do something with obj, it'll get disposed when the callback returns
  });
  ```

  In version `5.2`, TypeScript [introduced](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html#using-declarations-and-explicit-resource-management) `Disposable` type and `using` declarations (from the upcoming [Explicit Resource Management](https://github.com/tc39/proposal-explicit-resource-management) feature in ECMAScript). Now we're making use of those new utilities in this package (while still supporting the old `dispose` method), which allows using `MyDisposable` from the above snippet like this:

  ```ts
  using obj = new MyDisposable();
  // do something with obj, it'll get disposed when it goes out of scope
  ```

## 1.3.0

### Minor Changes

- [#783](https://github.com/iTwin/presentation/pull/783): Extended `createPredicateBasedHierarchyDefinition` props to accept `HierarchyDefinition` functions: `parseNode`, `preProcessNode` and `postProcessNode`.

  The change allows creating a fully capable `HierarchyDefinition` with all the custom behaviors provided by those functions.

- [#791](https://github.com/iTwin/presentation/pull/791): Unify hierarchy updates' handling.

  Previously, we'd only raise the `HierarchyProvider.hierarchyChanged` event on data source changes. The tree state hooks would listen to this event and trigger a hierarchy update. However, there are a few other reasons for the hierarchy to change - changing formatter or active hierarchy filter. In those situations the event was not raised, but tree state hooks still had to trigger hierarchy update. So we ended up with a mix of event-driven and manual hierarchy updates.

  With this change we're clearly stating that a hierarchy provider should trigger its `hierarchyChanged` event whenever something happens that causes the hierarchy to change. That means, the event will be raised when formatter or hierarchy filter is set, and tree state hooks can initiate hierarchy reload from a single place - the `hierarchyChanged` event listener.

  To let event listeners know what caused the hierarchy change, the event now has event arguments, which should be set by the hierarchy provider when raising the event. This allows listeners to customize hierarchy reload logic - for example, our tree state hooks always keep existing tree state except when a new hierarchy filter is set, in which case the existing state is discarded.

- [#783](https://github.com/iTwin/presentation/pull/783): Added hierarchy filtering helper to make hierarchy filtering easier to implement.

  The helper can be created using the `createHierarchyFilteringHelper` function and supplying it the root level filtering paths and parent node. From there, filtering information for specific hierarchy level is determined and an object with the following attributes is returned:

  - `hasFilter` tells if the hierarchy level has a filter applied.
  - `hasFilterTargetAncestor` tells if there's a filter target ancestor node up in the hierarchy.
  - `getChildNodeFilteringIdentifiers()` returns an array of hierarchy node identifiers that apply specifically for this hierarchy level.
  - `createChildNodeProps()` and `createChildNodePropsAsync()` return attributes that should be applied to nodes in filtered hierarchy levels, after applying the filter.

  See the [Implementing hierarchy filtering support](./learning/CustomHierarchyProviders.md#implementing-hierarchy-filtering-support) learning page for a usage example.

  In addition, deprecated a few APIs that are replaced by filtering helper:

  - `extractFilteringProps` function,
  - `HierarchyNodeFilteringProps.create` function.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@1.2.0

## 1.2.1

### Patch Changes

- [#760](https://github.com/iTwin/presentation/pull/760): Added missing `package.json` file under `cjs` folder. It is needed for package to work as commonjs module.

## 1.2.0

### Minor Changes

- [#740](https://github.com/iTwin/presentation/pull/740): Define `type` and `exports` attributes in `package.json`.

  The change moves this package a step closer towards dropping CommonJS support - it's now transpiled from ESM to CommonJS instead of the opposite.

  In addition, the `exports` attribute has been added to `package.json` to prohibit access to APIs that are not intended to be used by external consumers.

### Patch Changes

- [#743](https://github.com/iTwin/presentation/pull/743): Fixed hierarchy filtering having a limit of 500 filtered nodes under a single parent.
- [#758](https://github.com/iTwin/presentation/pull/758): Promote `@beta` APIs to `@public`.
- Updated dependencies:
  - @itwin/presentation-shared@1.1.0

## 1.1.0

### Minor Changes

- [#711](https://github.com/iTwin/presentation/pull/711): Increased the speed of hierarchy filtering with large number of filtered paths.

  | Amount of paths | Before the change | After the change |
  | --------------- | ----------------- | ---------------- |
  | 500             | 960.18 ms         | 233.65 ms        |
  | 1k              | 2.29 s            | 336.81 ms        |
  | 10k             | 232.55 s          | 2.17 s           |
  | 50k             | not tested        | 13.45 s          |

  In addition, changed `NodeParser` (return type of `HierarchyDefinition.parseNode`):

  - It now can return a promise, so instead of just `SourceInstanceHierarchyNode` it can now also return `Promise<SourceInstanceHierarchyNode>`.
  - Additionally, it now accepts an optional `parentNode` argument of `HierarchyDefinitionParentNode` type.

## 1.0.0

### Major Changes

- [#727](https://github.com/iTwin/presentation/pull/727): 1.0 release.

  The APIs are now considered stable and ready for production use.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@1.0.0

## 0.7.1

### Patch Changes

- [#720](https://github.com/iTwin/presentation/pull/720): Fixed iModel hierarchy provider returning unfiltered nodes after setting the hierarchy filter in certain scenarios.

  The situation could happen when a new hierarchy filter is set during an ongoing nodes request. Then, requesting nodes immediately after setting the filter could return nodes from the previous request.

  The change also slightly changes what happens with ongoing requests when hierarchy provider's internal state is reset: provider is disposed, the `imodelChanged` event is raised or hierarchy filter is set. Previously, it would continue handling all ongoing requests and return a valid result. Now, it will stop ASAP and return an empty list.

## 0.7.0

### Minor Changes

- [#708](https://github.com/iTwin/presentation/pull/708): **BREAKING:** Added support for creating hierarchies from multiple data sources.

  - `InstancesNodeKey.instanceKeys` array items now have an optional `imodelKey` attribute to allow for the identification of the iModel that the instance belongs to. This is useful when working with sets of instance keys representing instances from different iModels. In addition, the same `imodelKey` attribute is also available on `HierarchyNodeIdentifier` to allow for filtering nodes based on the iModel they belong to.
  - `HierarchyNode` terminology and related changes:
    - "Standard" nodes were renamed to "IModel" nodes to signify the fact that they're based on iModel data:
      - `StandardHierarchyNodeKey` renamed to `IModelHierarchyNodeKey`.
      - `HierarchyNodeKey.isStandard` renamed to `HierarchyNodeKey.isIModelNodeKey`.
      - `HierarchyNode.isStandard` renamed to `HierarchyNode.isIModelNode`.
    - "Custom" nodes were renamed to "generic":
      - `key` of custom nodes was a `string`. Now, `HierarchyProvider` returns these nodes with key of type `GenericNodeKey` (`HierarchyDefinition` still returns the `key` as `string` like before). This affects how generic nodes are identified through `HierarchyNodeIdentifier` when specifying hierarchy filter paths (was a `string`, now `GenericNodeKey`).
      - `DefineCustomNodeChildHierarchyLevelProps` renamed to `DefineGenericNodeChildHierarchyLevelProps`.
      - `HierarchyNodeKey.isCustom` renamed to `HierarchyNodeKey.isGeneric`.
      - `HierarchyNode.isCustom` renamed to `HierarchyNode.isGeneric`.
      - `HierarchyNodeIdentifier.isCustomNodeIdentifier` renamed to `HierarchyNodeIdentifier.isGenericNodeIdentifier`.
      - `HierarchyNodesDefinition.isCustomNode` renamed to `HierarchyNodesDefinition.isGenericNode`.
    - `ParsedHierarchyNode` was renamed to `SourceHierarchyNode`.
    - Type guards in `HierarchyNode` namespace no longer narrow the type of the input node to `ProcessedHierarchyNode` subtypes. Instead, a `ProcessedHierarchyNode` namespace was added with a number of type guards to do that.
  - Changes to `HierarchyProvider` interface:
    - Removed `notifyDataSourceChanged` method. Each provider implementation should decide how it gets notified about data source changes.
    - Added `setHierarchyFilter` method to allow setting or removing the filter without creating a new provider.
  - Renamed `createHierarchyProvider` to `createIModelHierarchyProvider` to signify that the created provider creates nodes based on specific iModel. In addition, the function received the following changes:
    - The `imodelAccess` object now requires an additional `imodelKey` attribute. See README for how to create the `imodelAccess` object.
    - All nodes returned by the provider are now associated with the iModel this provider is using:
      - Instances-based hierarchy nodes' instance keys have an `imodelKey` attribute.
      - Generic nodes' keys have a `source` attribute set to imodel access' `imodelKey`.
    - Added an optional `imodelChanged` prop of `Event` type. The created provider listens to this event and updates the hierarchy when the event is raised (previously this was done by calling `notifyDataSourceChanged` method on the provider).
    - The returned provider now has a `dispose` method to clean up resources - make sure to call it when the provider is no longer needed.
  - Added `mergeProviders` function, which, given a number of hierarchy providers, creates a new provider that merges the hierarchies of the input providers. The returned provider has a `dispose` method that needs to be called when the provider is no longer needed.
  - Renamed `createClassBasedHierarchyDefinition` to `createPredicateBasedHierarchyDefinition` to signify its props changes:

    - When specifying `childNodes` definition for instances parent node, the `parentNodeClassName` attribute was changed to `parentInstancesNodePredicate`. In addition to accepting a full class name, identifying the class of parent instances to return children for, it now also accepts an async function predicate.
    - When specifying `childNodes` definition for generic parent node, the `customParentNodeKey` attribute was changed to `parentGenericNodePredicate`. The type changed from `string`, identifying the key of the parent node, to an async function predicate.

    Migration:

    ```ts
    // before
    const definition = createClassBasedHierarchyDefinition({
      classHierarchyInspector,
      hierarchy: {
        rootNodes: async () => [...],
        childNodes: [
          {
            parentNodeClassName: "MySchema.MyClass",
            definitions: async () => [...],
          },
          {
            customParentNodeKey: "my-custom-node",
            definitions: async () => [...],
          },
        ],
      },
    });

    // after
    const definition = createPredicateBasedHierarchyDefinition({
      classHierarchyInspector,
      hierarchy: {
        rootNodes: async () => [...],
        childNodes: [
          {
            parentInstancesNodePredicate: "MySchema.MyClass",
            /* alternative:
            parentInstancesNodePredicate: async (parentKey) =>
              Promise.all(
                parentKey.instanceKeys.map(async (instanceKey) =>
                  classHierarchyInspector.classDerivesFrom(instanceKey.className, "MySchema.MyClass"),
                ),
              ),
            */
            definitions: async () => [...],
          },
          {
            parentGenericNodePredicate: async (parentKey) => parentKey.id === "my-custom-node",
            definitions: async () => [...],
          },
        ],
      },
    });
    ```

- [#708](https://github.com/iTwin/presentation/pull/708): Added utilities for custom hierarchy filtering handling:

  - `extractFilteringProps` function, given root level hierarchy filtering paths and a parent node, returns props required to filter particular hierarchy level.
  - `HierarchyFilteringPath` interface is now public and there's also a similarly-named namespace with the following utilities:
    - `mergeOptions` merges filtering options of two paths. This is useful for cases when there are multiple paths targeting the same node, but with different options.
    - `normalize` takes `HierarchyFilteringPath`, which may be either a pure path or an object with a path and options, and returns normalized version of it - an object with `path` and `options` attributes.

- [#717](https://github.com/iTwin/presentation/pull/717): **BREAKING:** Added a required `HierarchyProvider.hierarchyChanged` attribute.

  The attribute is of type `Event` and should be raised by the provider whenever the underlying data source changes in a way that affects the resulting hierarchy. This moves the responsibility of data source change tracking from the consumers using the provider to the provider itself. All provider implementations delivered by this package have been updated to raise this event when necessary.

## 0.6.0

### Minor Changes

- [#707](https://github.com/iTwin/presentation/pull/707): **BREAKING:** Added mandatory `instanceLabelSelectClauseFactory` parameter to `createNodesQueryClauseFactory`, this enables grouping by navigation property.

  Migration example:

  _Before:_

  ```ts
  const selectQueryFactory = createNodesQueryClauseFactory({ imodelAccess });
  ```

  _After:_

  ```ts
  const selectQueryFactory = createNodesQueryClauseFactory({
    imodelAccess,
    instanceLabelSelectClauseFactory: createBisInstanceLabelSelectClauseFactory(
      { classHierarchyInspector: imodelAccess }
    ),
  });
  ```

- Updated dependencies:
  - @itwin/presentation-shared@0.5.0

## 0.5.0

### Minor Changes

- [#688](https://github.com/iTwin/presentation/pull/688): Add ability to prevent auto-expanding of a grouping node when filtering hierarchies:

  ```ts
  const hierarchyProvider = createHierarchyProvider({
    imodelAccess,
    hierarchyDefinition,
    filtering: {
      paths: [
        {
          // Path to the element "C"
          path: [elementKeys.a, elementKeys.b, elementKeys.c],
          // Supply grouping node attributes with the path to the "C" element.
          options: {
            autoExpand: {
              key: groupingNode.key,
              depth: groupingNode.parentKeys.length,
            },
          },
        },
      ],
    },
  });
  ```

- [#688](https://github.com/iTwin/presentation/pull/688): Add hierarchy node key types to the barrel exports.

### Patch Changes

- [#695](https://github.com/iTwin/presentation/pull/695): Bump `iTwin.js` core package dependency versions to `4.8.0`
- Updated dependencies:
  - @itwin/presentation-shared@0.4.1

## 0.4.0

### Minor Changes

- [#676](https://github.com/iTwin/presentation/pull/676): `createHierarchyProvider`: Added ability to specify whether hierarchy should be expanded to filtering path target, when specifying the `filtering.paths` prop.

  With this change, hierarchy is no longer expanded to filter targets by default. To achieve the same behavior, paths with `autoExpand` option should be provided:

  _Before:_

  ```tsx
  const hierarchyProvider = createHierarchyProvider({
    imodelAccess,
    hierarchyDefinition: createHierarchyDefinition(imodelAccess),
    filtering: { paths: filterPaths },
  });
  ```

  _Now:_

  ```tsx
  const hierarchyProvider = createHierarchyProvider({
    imodelAccess,
    hierarchyDefinition: createHierarchyDefinition(imodelAccess),
    filtering: {
      paths: filterPaths.map((path) => ({
        path,
        options: { autoExpand: true },
      })),
    },
  });
  ```

- [#672](https://github.com/iTwin/presentation/pull/672): Fix `autoExpand` prop of grouping specification for `NodesQueryClauseFactory.createSelectClause` being wrongly defined as `string`. Define it as a string union of `"always" | "single-child"`.

### Patch Changes

- [#675](https://github.com/iTwin/presentation/pull/675): Fix nodes being erroneously set as filter targets when they had filter target siblings.
- [#672](https://github.com/iTwin/presentation/pull/672): Fix grouped nodes not being returned for "Not specified" property grouping node when grouping by value ranges.
- [#672](https://github.com/iTwin/presentation/pull/672): Fix hierarchy provider not returning all nodes in situations when internal cache is full and a prior request of grouped children was made.
- Updated dependencies:
  - @itwin/presentation-shared@0.4.0

## 0.3.0

### Minor Changes

- [#665](https://github.com/iTwin/presentation/pull/665): Remove the option to specify `ecClassId` and `ecInstanceId` in `NodesQueryClauseFactory.createSelectClause` as `Id64String`. Now they can only be specified as a selector object, e.g. `{ selector: "this.ECClassId" }`. In case a static string is needed, the selector can return one.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@0.3.2

## 0.2.0

### Minor Changes

- [#642](https://github.com/iTwin/presentation/pull/642): Added `onlyIfNotHandled` flag to hierarchy level definitions that are passed to `createClassBasedHierarchyDefinition`.
  This flag allows to skip instance node hierarchy level definitions if previous ones have defined hierarchy levels for a more specific class.
  This can help to reduce repetition having to check if class doesn't match those of the more specific definitions.

  Before:

  ```ts
  createClassBasedHierarchyDefinition({
    classHierarchyInspector: inspector,
    hierarchy: {
      childNodes: [
        {
          parentNodeClassName: "BisCore.PhysicalElement",
          definitions: async ({ parentNode }) =>
            getPhysicalElementChildren(parentNode),
        },
        {
          parentNodeClassName: "BisCore.SpatialElement",
          definitions: async ({ parentNode, parentNodeClassName }) => {
            if (
              await inspector.classDerivesFrom(
                parentNodeClassName,
                "BisCore.PhysicalElement"
              )
            ) {
              return [];
            }

            return getSpatialElementChildren(parentNode);
          },
        },
        {
          parentNodeClassName: "BisCore.GeometricElement3d",
          definitions: async ({ parentNode, parentNodeClassName }) => {
            if (
              await inspector.classDerivesFrom(
                parentNodeClassName,
                "BisCore.PhysicalElement"
              )
            ) {
              return [];
            }

            if (
              await inspector.classDerivesFrom(
                parentNodeClassName,
                "BisCore.SpatialElement"
              )
            ) {
              return [];
            }

            return getGeometricElement3dChildren(parentNode);
          },
        },
      ],
    },
  });
  ```

  After:

  ```ts
  createClassBasedHierarchyDefinition({
    classHierarchyInspector,
    hierarchy: {
      childNodes: [
        {
          parentNodeClassName: "BisCore.PhysicalElement",
          definitions: async ({ parentNode }) =>
            getPhysicalElementChildren(parentNode),
        },
        {
          parentNodeClassName: "BisCore.SpatialElement",
          onlyIfNotHandled: true,
          definitions: async ({ parentNode }) =>
            getSpatialElementChildren(parentNode),
        },
        {
          parentNodeClassName: "BisCore.GeometricElement3d",
          onlyIfNotHandled: true,
          definitions: async ({ parentNode }) =>
            getGeometricElement3dChildren(parentNode),
        },
      ],
    },
  });
  ```

## 0.1.6

### Patch Changes

- [#634](https://github.com/iTwin/presentation/pull/634): `NodeSelectQueryFactory.createWhereClause`: Fixed `like` operator not matching substrings.

## 0.1.5

### Patch Changes

- [#632](https://github.com/iTwin/presentation/pull/632): Fixed hierarchy filtering when multiple paths uses same instance with diffrent class name.
- Updated dependencies:
  - @itwin/presentation-shared@0.3.1

## 0.1.4

### Patch Changes

- [#625](https://github.com/iTwin/presentation/pull/625): Fixed `preProcessNode` and `postProcessNode` losing `this` context in `HierarchyProvider`.
- Updated dependencies:
  - @itwin/presentation-shared@0.3.0

## 0.1.3

### Patch Changes

- [#620](https://github.com/iTwin/presentation/pull/620): Expose filtering information to the type of a fully processed node.

## 0.1.2

### Patch Changes

- [#618](https://github.com/iTwin/presentation/pull/618): Remove `@internal` tags from public APIs that aren't exported through the barrel. They were added to explicitly say that not adding to barrel was intentional, but that makes the `@itwin/no-internal` linter rule angry.

## 0.1.1

### Patch Changes

- [#603](https://github.com/iTwin/presentation/pull/603): Fix filtered node shown as having no children if it has a single hidden child node that also matches filter.

## 0.1.0

### Minor Changes

- [#584](https://github.com/iTwin/presentation/pull/584): Initial release.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@0.2.0
