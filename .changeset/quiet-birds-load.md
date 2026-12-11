---
"@itwin/presentation-content": patch
---

`ExternalFieldsProvider` can request related instance labels and labeled instance references as inputs. `createIModelContentConfiguration` accepts an opt-in `compactRelatedElements` flag (default `false`) that stops expanding BisCore element links, groups, type definitions, and represented elements into nested fields. When enabled, URL links are exposed as a `Links` array of label/URL pairs, other links are navigation references, forward and reverse `ElementRefersToElements` relationships are combined into an array that retains each concrete relationship class and related element reference, and type definitions are shown as navigation properties.
