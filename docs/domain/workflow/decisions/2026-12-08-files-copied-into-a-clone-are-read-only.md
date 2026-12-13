---
status: active
decided-by: user
summary: Ignored files copied into a clone from the include file are made read-only when matched one by one, while directories matched whole are copied writable.
terms: Include file, Clone, Setup command
---

# Files copied into a clone are read-only

Context: the clone-per-feature spec (`docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`, § Design, "Making the clone", step 5). The read-only rule is "the user's choice, from the colleague's tool"; the exception for whole directories is marked "my call, after the builder check": the spec author's choice, approved with the spec. The code is `copyIncludes` in `server/workflow/git.ts`.

Decision: each file the include file matches on its own (such as an environment file or a local settings file) is copied with its write permission cleared, so agents cannot change it in the clone. A directory matched whole (such as installed dependencies) is copied writable, files and all.

Why: the spec states the read-only rule as the user's choice and gives no reason beyond it coming from the colleague's tool; it is the goal that such files are present in the clone and cannot be changed there. The directory exception is given: the setup command and builds write into exactly those directories. Not a stated reason: read-only copies mean an agent that needs a different value has to ask rather than edit.
