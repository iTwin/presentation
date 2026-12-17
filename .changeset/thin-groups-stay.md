---
"@itwin/presentation-content": minor
---

`ContentItem`: Improve performance and reduce memory use for wide descriptors by storing only fields with values.

`ContentItem.getValue()` now accepts only non-related fields. For related fields, call `ContentItem.getRelatedInstances()` and read the value from each returned instance.
