---
title: A brief network change shows the browser's raw "NetworkError when attempting to fetch resource."
type: qol
status: open
found: 2026-12-10, the user turned off their VPN while sessions were working
---

## What happens

1. Sessions are working; the page is open in Firefox on Linux.
2. Turn the VPN off.
3. The page shows "NetworkError when attempting to fetch resource."

The Sennit server kept running (same pid before and after). The failure was between the page and the server, not in Sennit or Claude.

## Why

Partly known:

- "NetworkError when attempting to fetch resource." is Firefox's message for a `fetch()` that fails before any response (a `TypeError`). Chrome's is "Failed to fetch".
- `request()` (`web/src/api.ts:43-64`) lets that error through, and `errorMessage()` (`web/src/api.ts:67`) shows its text as is. About 20 places in `web/src` show errors that way, and none of them retry. Polls such as the task tray (`web/src/components/TaskTray.tsx`, every 3s) can hit it with no action from the user.
- The event stream already copes: `connectEvents()` (`web/src/api.ts:78-159`) catches the failure, reports `lost`, and reconnects with backoff.

Not confirmed: why turning off a VPN breaks a request to `127.0.0.1`. Likely the browser drops its open connections when the network changes, or the VPN had set a proxy for the browser.

## Want

- A request that never reached Sennit says so in plain words, for example "Couldn't reach Sennit. Check that it's still running.", not the browser's text. A server's error answer (an `ApiError`) keeps its message.
- A poll that fails once doesn't show an error at all; it shows one only if the next poll fails too, and it clears once a poll succeeds.
- Decide whether a failed action (send, answer a card, Clear) retries by itself. Retrying a POST can do the action twice, so the likely answer is no: say it failed and leave the button ready to press again.

## Evidence

Firefox on Linux (Ubuntu 26.04.1), 2026-12-10 around 12:50 MST, Sennit at 61f7c6e. Not yet known: which part of the page showed the message (a session's footer, the task tray, the subagent panel, a card), or whether it went away by itself.

## Test first

In `web/src/api.test.ts`: a `fetch` that rejects with `TypeError('NetworkError when attempting to fetch resource.')` makes `request()` throw an error whose message is the plain-words text, not the browser's.
