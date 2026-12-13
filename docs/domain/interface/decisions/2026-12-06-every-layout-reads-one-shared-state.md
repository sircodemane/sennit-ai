---
status: active
decided-by: user
summary: Every region reads one shared state and takes no assumptions from the others, so layouts can rearrange the regions without rewriting them.
terms: Region, Shared state, Layout A, Change layout
---

# Every layout reads one shared state

Context: the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § UI: layout A first), the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § UI) and the visual redesign spec (`docs/superpowers/specs/2026-12-07-visual-redesign-design.md`, § Constraints). The code is `web/src/components/App.tsx`, where each region takes no props and reads the store itself.

Decision: the session list, the conversation and Needs you each read the one shared state and take no layout assumptions from each other. The shared state is fed only by the server's live updates. Layout A arranges them now; layouts B and C are to come behind "change layout" by rearranging the same regions.

Why, as the overview gives it: different colleagues will prefer different layouts, so the regions "must work from one shared state, and be rearranged without rewriting them". Part 1 adds that the regions "take no layout assumptions from each other". Derived, not stated: a region that took props from a parent layout would have to be rewritten for each new layout, and this is hard to undo once the regions are built around a parent; the cost is that regions cannot be wired directly to each other.
