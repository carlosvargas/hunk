---
"hunkdiff": minor
---

Experimental STML notes can now carry diagrams that Hunk lays out itself: `<diagram>` with `<node>` and `<edge>` for flows, `<group>` and `<lane>` for software maps and swimlanes, `<entity>` with `<field>` for tables and their keys, `<sequence>` with `<actor>` and `<msg>` for message order, and `<callstack>` with nested `<frame>`s marked added, removed, or changed. The agent names boxes and arrows and never gives positions; the terminal draws box art and the browser review draws SVG from the same placement, built without markup strings, scripts, or outside resources.
