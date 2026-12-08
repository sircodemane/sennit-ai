---
title: Rename and delete projects from the session list
type: feature
status: done
found: 2026-12-07, raised by the user after manual run 2026-12-07b
closed: 2026-12-08, feat: outlined sidebar buttons; rename and delete projects
---

## Now

A project, once added, stays in the session list for good. Its name is the folder's name, set when it is added (`server/store/projects.ts:65`), and the page offers no way to change it or to remove the project. Sessions have both, from their row's `⋯` menu (`web/src/components/SessionRow.tsx`).

The server half-supports removal: `POST /api/projects/:id/remove` (`server/http/routes.ts:297`) calls `ProjectStore.remove` (`server/store/projects.ts:74`), which only drops the project from `projects.json`. Nothing in the page calls it. Used as it is, it would leave behind:

- **The project's sessions.** They keep a `projectId` that no longer exists. Running ones keep running, and since the list draws sessions under their project, they vanish from view while still alive, possibly with open decisions in the inbox.
- **Its per-project gate rules** (`settings.gates.projects[id]`) and **its new-session defaults** (`settings.defaults[id]`, `server/sessions/manager.ts:156`).

Adding the same folder again gives a new id (`server/store/projects.ts:64`), so none of these come back with it.

There is no rename route.

## Want

- A `⋯` menu on each project's header in the session list, with **Rename** and **Delete**, shown the way the session row's is (on hover, on keyboard focus within the header). Rename and Delete look and behave like the session ones.
- **Rename** changes only the name Sennit shows. The folder and its path are untouched. An empty name is refused, as for sessions. A new route, `POST /api/projects/:id/rename` with `{ name }`, broadcasts `projects`.
- **Delete** asks first, and the confirmation says what goes with it: "Delete project <name>? Its N sessions will be deleted too. Files in the folder are not touched, and Claude's own conversation history stays." With no sessions, the sentence about them is left out.
- On delete, the server, in this order:
  1. Removes each of the project's sessions the way deleting a session does (`SessionManager.remove`, `server/sessions/manager.ts:243`): Claude stops, its open decisions are withdrawn, Sennit's log is deleted.
  2. Cleans up Sennit's `settings.json` so nothing refers to the project any more: today that is its gate rules (`gates.projects[id]`) and its new-session defaults (`defaults[id]`). Look for any other key holding a project id when building this.
  3. Removes the project and broadcasts `projects` (and `session.removed` for each session).
- If the deleted project or one of its sessions was selected, the page selects nothing and shows its empty state, as after deleting the selected session.

## Test first

- Server, `server/http/routes.test.ts`: rename changes the name and broadcasts `projects`; an empty name gives 400; an unknown id gives 404 (add it to the list at line 215).
- Server, manager or app test: deleting a project with a running session and an open decision stops the fake Claude, closes the decision, removes the session, and removes `gates.projects[id]` and `defaults[id]` from settings.
- Page, `web/src/components/StreamList.test.tsx` (or a new `ProjectGroup.test.tsx`): the project's `⋯` menu offers Rename and Delete; Rename posts the new name; Delete shows the count of sessions and posts only after confirming.

## Notes

- Decided by the user, 2026-12-07: deleting a project warns that its sessions will be deleted too, and confirming deletes the project, its sessions, and cleans up Sennit's `settings.json` so nothing still refers to the project. (Refusing to delete a project that still has sessions was the other option; not chosen.)
- Keep the existing `remove` route name, or rename it to `delete` to match sessions (`/api/sessions/:id/delete`). Matching is nicer, and nothing outside Sennit calls it.
- Depends on nothing, but touches the project header that `2026-12-07-sidebar-buttons-look-like-buttons.md` also restyles (New session sits under it). Doing them in one pass avoids conflicts.
