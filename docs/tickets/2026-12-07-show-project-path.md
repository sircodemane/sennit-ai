---
title: Show each project's full path, not only its folder name
type: qol
status: done
found: 2026-12-07, raised by the user
closed: 2026-12-07, 1322d07
---

## Now

A project's name is the last part of the folder you added (`path.basename`, `server/store/projects.ts:59`), which can be vague: several projects might be called `app` or `web`. The full path is on the page (`ProjectInfo.path`, `shared/types.ts:48`) but shown only as a hover tooltip on the sidebar heading (`web/src/components/ProjectGroup.tsx:12`). The name alone also appears in:

- the project picker under Settings → Per-project overrides (`web/src/components/SettingsPage.tsx:161-163`), where two projects with the same folder name can't be told apart;
- the header of a decision card (`web/src/components/DecisionCard.tsx:151`);
- "Rules for {name}" in Settings (`SettingsPage.tsx:169`).

## Want

The full path is shown near the project name (the user, 2026-12-07: next to it or below it).

Proposed by Claude:

- Sidebar: the path below the name, in smaller muted text, since the sidebar is narrow. The home folder is shortened to `~`. A path too long to fit is cut at the start (`…\clients\acme\app`), keeping the end, which is usually what tells projects apart; the full path stays on hover.
- Settings project picker: the path in each option, after the name.
- Decision card header: keep the name, add the full path as a hover tooltip.

## Notes

- Cutting at the start: CSS `text-overflow: ellipsis` cuts at the end. The `direction: rtl` trick cuts at the start but misplaces leading punctuation in paths, so shortening in code (by characters, with the full path in `title`) may be simpler and more predictable.
- `~` needs the server's home folder, which the page doesn't have yet; the server could send a display path with the project, or send the home folder once in the snapshot.
- Windows paths use `\`; show them as the OS writes them.

## Test first

In `web/src/components/ProjectGroup.test.tsx` (or the StreamList tests): a project's path is shown under its name, with the home folder as `~`, and a long path is shortened from the start with the full path in its `title`. In the Settings tests: two projects with the same name show different paths in the picker.
