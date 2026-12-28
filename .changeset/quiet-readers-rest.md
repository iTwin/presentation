---
"@itwin/presentation-core-interop": patch
---

`createECSqlQueryExecutor`: Calling `return()` on a query reader that has already completed no longer attempts to cancel the query.
