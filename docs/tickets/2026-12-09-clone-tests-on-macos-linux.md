---
title: Run the clone tests that skip on Windows, on macOS and Linux
type: check
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/4
found: 2026-12-08, final review of the clone-per-feature branch (moved here from 2026-12-08-clone-per-feature-follow-ups.md)
---

## Now

`server/workflow/git.test.ts` has two tests that skip on Windows, and nobody has run the suite on macOS or Linux since the clone-per-feature work:

- the symlinked-include test, which skips on Windows without symlink rights;
- the check that removing a clone leaves the checkout's object file modes unchanged (`git clone --local` hardlinks objects, so a mode change in the clone is a mode change in the person's checkout).

## Want

`npm test` run once on macOS and once on Linux, with both tests passing there (not skipped). Note the machine and the result here.

## Evidence

- **Linux: passed.** Run 2026-12-10 on Ubuntu 26.04.1 (kernel 7.3.3) at 009c588, with Node 26.15.0 and git 2.53.0. Both tests ran and passed, neither skipped: "leaves a symlinked include writable at its source" and "removeClone leaves the checkout's shared object files as they were".
- **macOS: still to do.** CI's macOS job (run 48624936116, git from the runner) fails the second test with `ENOENT: stat '.git/objects/maintenance.lock'`. The file walk seems to pick up a lock file that git's background maintenance creates and removes, so it looks like a test race rather than a mode change. Not reproduced on a Mac.
