---
title: Gate pattern "git push" also matches "git stash push"
type: bug
status: done
found: 2026-12-08, probing the gate engine while looking into misleading gate cards
closed: 2026-12-09, fix(gates): a pattern's subcommand must be the command's subcommand
---

## What happens

With the starter rule `shell: git push` (ask), `git stash push -m tmp` raises a "git push" card. The command pushes nothing to a remote. Any pattern whose later words show up later in another subcommand's arguments has the same problem, for example `git reset --hard` against `git stash … reset … --hard`.

## Why

`server/gates/engine.ts:26-46` (`matchesPattern`): after the program word, each pattern word only has to appear somewhere later in the arguments, in order. So `push` matches as the second argument of `git stash push`. That was chosen so options can sit between the words (`git -C dir push`, `git push -f origin`), but it means a pattern's subcommand word isn't anchored to the subcommand slot.

## Want

The first non-option word after the program has to match the pattern's first non-option word: the subcommand is anchored. Options before it (`git -C dir`, `git --no-pager`) are still skipped, and later pattern words keep today's anywhere-in-order rule. `git stash push` then doesn't match `git push`; `git -C dir push origin` still does.

Check the effect on non-git patterns people write (`npm publish`, `docker rm -f`) and on options that take a value (`git -C <dir>`, `git -c k=v`). Those need to be known to skip their value, or the value gets taken for the subcommand.

## Test first

In `server/gates/engine.test.ts`:
- `git stash push -m tmp` doesn't match `git push`.
- `git -C dir push origin` and `git push -f` still match `git push`.
- `git -c user.name=x push` still matches `git push`.
