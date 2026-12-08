---
title: Real-CLI check of the PreSkillShellCommand gate hook (R16)
type: check
status: done
found: 2026-12-06, still open when part 1 merged
closed: 2026-12-07, run recorded in docs/manual-runs/2026-12-07-windows.md
---

## What happens

Run the "Skill shell commands (R16)" section of `docs/manual-checks.md` against the real Claude.

## Want

Sessions start with the hook registered, and block, ask and allow rules behave as the section says.

## Evidence

All four passed on Windows, 2026-12-07.
