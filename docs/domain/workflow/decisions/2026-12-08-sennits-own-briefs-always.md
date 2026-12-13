---
status: active
decided-by: user
summary: Workflow sessions always use Sennit's own role briefs, adapted from superpowers, and the briefs never change because a person updated superpowers.
terms: Brief, Role, Workflow session
---

# Sennit's own briefs, always

Context: the part 2 spec (`docs/superpowers/specs/2026-12-08-sennit-part2-workflow-slice-design.md`, § Prompts and their upkeep, "Sennit's own prompts, always", agreed with the user, and § Anti-goals). The briefs are the files in `server/workflow/prompts/`. The spike on role briefs found that without a brief an installed superpowers took over every run and twice committed a spec to the repo (§ Spikes, item 3).

Decision: every workflow role has a brief that is Sennit's own text, used even when superpowers is installed. The briefs are adapted from superpowers where that helps (its licence allows it, with its notice kept), each noting its source and version. Sennit's process never changes because a person installed or updated superpowers.

Why, as the spec gives it: colleagues get the same process whatever they have installed; output goes straight to the store with no redirects; and the prompts fit Sennit's stages. The overview had assumed rewording superpowers from scratch; checking its licence made copying and adapting possible, so that assumption was dropped.
