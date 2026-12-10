---
title: Run the clone tests that skip on Windows, on macOS and Linux
type: check
status: open
found: 2026-12-08, final review of the clone-per-feature branch (moved here from 2026-12-08-clone-per-feature-follow-ups.md)
---

## Now

`server/workflow/git.test.ts` has two tests that skip on Windows, and nobody has run the suite on macOS or Linux since the clone-per-feature work:

- the symlinked-include test, which skips on Windows without symlink rights;
- the check that removing a clone leaves the checkout's object file modes unchanged (`git clone --local` hardlinks objects, so a mode change in the clone is a mode change in the person's checkout).

## Want

`npm test` run once on macOS and once on Linux, with both tests passing there (not skipped). Note the machine and the result here.
