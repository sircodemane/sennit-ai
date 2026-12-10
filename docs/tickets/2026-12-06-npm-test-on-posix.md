---
title: Run npm test on macOS or Linux
type: check
status: done
found: 2026-12-06, after part 1 merged
closed: 2026-12-10, run on Linux at 009c588 (Evidence below)
---

## What happens

The suite has only run on Windows, where 4 tests skip as POSIX-only.

## Want

`npm test` passes on macOS or Linux, including those 4 tests.

## Evidence

Run 2026-12-10 on Linux (Ubuntu 26.04.1, kernel 7.3.3) at 009c588: Node 26.15.0, npm 11.21.3, git 2.53.0. `npm test` passed: 1667 passed, 2 skipped (the two Windows-only tests in `server/claude/job-object.test.ts`). `npm run typecheck` passed too. The 4 tests that skip on Windows all ran and passed:

- `server/claude/binary.test.ts`: runs a configured executable for its version
- `server/instance.test.ts`: creates the home folder 0700 (M5)
- `server/instance.test.ts`: writes server.json readable only by the user
- `server/store/session-log.test.ts`: creates the home and its folders 0700 and the log files 0600

macOS isn't run by hand yet. CI's macOS job fails on other tests; see `2026-12-09-clone-tests-on-macos-linux.md`.
