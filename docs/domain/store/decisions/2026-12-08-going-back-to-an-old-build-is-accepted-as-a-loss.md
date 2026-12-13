---
status: active
decided-by: user
summary: Going back to a build from before the database is accepted as a loss: Sennit does not detect it and offers no export.
terms: Import, Database, Local store
---

# Going back to an old build is accepted as a loss

Context: the SQLite store spec (`docs/superpowers/specs/2026-12-08-sqlite-store-design.md`, § Safety while building, "Going back to an old build"), recorded there as the user's choice on 2026-12-08.

Decision: a build from before the database reads the old JSON files as they were when they were imported. Anything done in the newer build is not in them, and anything done in the old build is ignored at the next upgrade. Sennit does not detect this and offers no way to export back.

Why, as the spec gives it: the user is Sennit's only user today and accepts the risk. The spec adds that the cutover step warns about it. Rejected: detecting a return to an old build, and an export to the old layout.
