---
status: active
decided-by: user
summary: Stopping a session closes its input first and then kills its whole process tree, so nothing Claude Code started is left running.
terms: Process tree, Job object, Connection
---

# No process outlives its session

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Architecture, "The Claude adapter", Stopping) and the overview spec (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Carried into part 2, which says orphaned `claude` processes would pile up). The code is `server/claude/kill-tree.ts` and `server/claude/job-object.ts`. The per-platform handling follows the product-wide decision `docs/domain/decisions/2026-12-06-cross-platform-from-the-start.md`.

Decision: stopping a connection first closes Claude Code's input, which makes it exit by itself. If it has not exited after a short grace period, Sennit kills the whole process tree, not just the main process. If Sennit itself dies, Claude Code sees its input close and exits. On Windows a job object makes sure the tree ends even after its parent has gone.

Why: many sessions run across many working folders, so a stray process per session would pile up unseen (the overview's reason for settling this). Ending the whole tree is more work than signalling one process, and needs a different mechanism on each operating system.
