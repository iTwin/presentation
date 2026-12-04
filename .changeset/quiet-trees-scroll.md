---
"@itwin/presentation-hierarchies-react": patch
---

`StrataKitTreeRenderer`: Reduced re-renders while scrolling, which could leave blank space when scrolling fast through a tree with many errors. The `errorRenderer` callback is now only called when its props change, instead of on every scroll step.
