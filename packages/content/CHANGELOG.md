# @itwin/presentation-content

## 0.2.0

### Minor Changes

- [#1806](https://github.com/iTwin/presentation/pull/1806): `ContentItem`: Improve performance and reduce memory use for wide descriptors by storing only fields with values.
  
  `ContentItem.getValue()` now accepts only non-related fields. For related fields, call `ContentItem.getRelatedInstances()` and read the value from each returned instance.

## 0.1.0

### Minor Changes

- [#1800](https://github.com/iTwin/presentation/pull/1800): Initial release of `@itwin/presentation-content` for loading iModel property content and `@itwin/presentation-content-react` for building React UIs that use it.

### Patch Changes

- Updated dependencies:
  - @itwin/presentation-shared@3.0.2
