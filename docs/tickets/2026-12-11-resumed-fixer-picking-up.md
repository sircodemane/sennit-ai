---
title: A resumed fixer isn't told what it did before it parked
type: qol
status: moved
issue: https://github.com/sircodemane/sennit-ai/issues/19
found: 2026-12-11, batch E: parked fixers now resume as fixers (message-stream follow-ups), but only an implementer's first message has a "Picking up" section
---

## What happens

A fixer that asks another feature for something (`request_task`) parks. When the request is accepted and linked, or declined and retried, a new fixer starts with the review issues (`messageInput` reads `latestReview`). Its first message has no "Picking up" section, so it isn't told its earlier summary, or the note of a declined request. A resumed implementer gets both.

## Want

A resumed fixer's first message carries the same "Picking up" section as a resumed implementer's, without changing the prompt of a fixer that didn't park.
