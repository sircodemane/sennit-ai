---
status: active
decided-by: user
summary: Sennit keeps its local store in one dot-folder in the home directory on every operating system, and the person can point it elsewhere.
terms: Local store, Sennit home
---

# The local store is one dot-folder everywhere

Context: the part 1 spec (`docs/superpowers/specs/2026-12-06-sennit-part1-foundation-design.md`, § Local store). The overview left the choice open between each system's own app-data convention and one dot-folder (`docs/superpowers/specs/2026-12-06-sennit-overview.md`, § Users and constraints). The spec marks this as its author's call, not discussed with the user, approved with the spec. The code is `sennitHome` in `server/paths.ts`.

Decision: Sennit home is a folder named `.sennit` in the person's home directory on every operating system. Setting the `SENNIT_HOME` environment variable moves it.

Why, as the spec gives it: a dot-folder is one easy absolute path that agents working elsewhere can be given, and it avoids the space in macOS's `Application Support`, which trips up shell commands. Rejected: each operating system's own app-data location. Consequence, not stated in the spec: the override is also what lets development and tests run against a scratch folder, away from a real person's store.
