---
title: Run npm test on macOS or Linux
type: check
status: open
found: 2026-12-06, after part 1 merged
---

## What happens

The suite has only run on Windows, where 4 tests skip as POSIX-only.

## Want

`npm test` passes on macOS or Linux, including those 4 tests.
