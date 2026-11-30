---
"@itwin/presentation-shared": patch
---

Instance label select clauses now read properties using ECSQL instance property access (`$->Prop?`), so labels can be selected through a base class or mixin alias, or with no `className` at all.
