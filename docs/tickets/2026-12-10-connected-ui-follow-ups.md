---
title: Follow-ups from the connected-workstreams UI (plan 3) reviews
type: qol
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/8
found: 2026-12-10, final review and screenshot pass of the connected-plan3-ui branch (plan docs/superpowers/plans/2026-12-10-connected-plan3-ui.md)
---

## What happens

The UI for connected workstreams (spec `docs/superpowers/specs/2026-12-10-connected-workstreams-design.md`, section UI) shipped with these left over. None loses work.

Server-side, so the web can't fix them (both done in batch E, 2026-12-11, 2db0328: a feature still waiting on another stays unpaused at a restart; landing notes, escalation senders and declined requests carry feature ids and the web names them with `otherName`):

- **A restart pauses every feature that is only waiting on another one.** `onRestarted` in `server/workflow/machine.ts` pauses running features whose first open task is blocked. They then read "paused · task 2/3 · blocked" with the idle dot instead of the amber waiting line, until the person presses Resume. For someone who restarts Sennit daily, the waiting state mostly never shows. A blocked task has no agent work to resume, so it could stay unpaused.
- **Server-written text names other features by title, not by project.** The web names another feature by its project's name when it's in another project ("DAWGS"). But landing notes (`landingNotes` in `runner.ts`: "Land Add the query option first"), escalation senders (`EscalationAsk.senders`, so the card reads "Add the query option changed something this relies on") and the `request_declined` detail all use the feature's title. Either carry feature ids so the web can name them, or name by project on the server.

Web, small:

- Repeated "showFeature, then `panelOpen: true`" in five places (strip, wait link, AskCard open/edit, StartReadyCard); a helper in `featureActions.ts` would do.
- `byOrder` is defined in three files; `connections.ts` builds a fake `Task` to stand for a removed task.
- `StartReadyCard` subscribes to the minute clock without showing an age.
- Not seen in a browser: a "small, in scope" request card, a no-feature-in-project (`new_feature`) card, and plan 1's needs-you task buttons.

## Why

The amber waiting line and the project names are what the spec's UI section is for: seeing at a glance what waits on what.

## Want

Waiting features stay amber after a restart; every name of another feature follows one rule.
