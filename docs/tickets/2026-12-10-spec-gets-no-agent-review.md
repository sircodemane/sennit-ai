---
title: A spec gets no agent review before it reaches you
type: feature
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/13
found: 2026-12-10, requirements session for task-tray-papercuts
---

## Now

The feature strip shows "Review: Agent, then you", which reads as if it covers the spec. It
doesn't: it is `gates.taskReview` (web/src/components/feature/TaskPanel.tsx:54), used only
after a build task's commit (`afterWork`, server/workflow/machine.ts:174). A saved spec goes
straight to the person; the only spec-stage gate is the plan review (Ask me / Go straight on).

## Want

An optional fresh-agent review of a saved spec, checked against the ticket and the code
without the requirements session's reasoning, with its findings brought back into that
conversation before the person approves. Its own gate (off / agent), like the task review.

## Notes

- Make it generic: it's for any project's specs, not shaped around how we build Sennit.
- The strip label should make clear which stage each review setting covers.
- A requirements session has no way to file a side idea; it can only describe it. This ticket came up in one and had to be filed by hand from outside the feature.
