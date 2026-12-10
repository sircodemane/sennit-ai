---
title: A feature's clone fails when the project and ~/.sennit are on different drives
type: bug
status: done
found: 2026-12-10, the user's first New feature run, moving from planning to running
closed: 2026-12-10, fix(workflow): clone across drives
---

## What happens

The feature stops with "Needs you: setup failed":

```
git clone --local --no-checkout -- D:\projects\sennit C:\Users\Cody\.sennit\clones\<project>\task-tray-papercuts failed:
fatal: failed to create link '...\.git/objects/00/06830f...': Improper link
```

## Why

`createClone` (`server/workflow/git.ts`) ran `git clone --local`. Hardlinks can't cross volumes, and "Improper link" is Windows' text for `EXDEV`. git's docs call `--local` a no-op for a plain path, but naming it explicitly makes a failed hardlink fatal; without it, git falls back to copying. Confirmed with git 2.42 on Windows: `D:` → `C:` fails with `--local` and succeeds without it; same-drive clones still hardlink (link count 2) either way.

The tests never caught it because `git.test.ts` made the repo and the clone both under `os.tmpdir()`, on one volume. The design spec (`docs/superpowers/specs/2026-12-08-clone-per-feature-design.md`) already expected "across drives git copies `.git` in full"; the flag broke that.

## Want

A clone onto another drive works, copying the objects; a clone on the same drive still hardlinks them.

## Test first

`git.test.ts`: "clones onto another drive, where object files cannot be hardlinked". It clones from `os.tmpdir()` into the project's `node_modules/`, and skips when both are on one volume (as on most CI runners), so it only runs on a machine like the user's.
