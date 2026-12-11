---
title: A network blip leaves the browser's raw "NetworkError when attempting to fetch resource." under the message box, with no way to clear it
type: bug
status: done
found: 2026-12-10, the user turned off their VPN while sessions were working
closed: 2026-12-11, request() says "Couldn't reach Sennit" for a fetch that never arrived; error lines under the session have a × and clear themselves; the task output poll shows an error only after two failures in a row; failed actions still don't retry
---

## What happens

1. Sessions are working; the page is open in Firefox on Linux.
2. Turn the VPN off.
3. The bottom of the session shows "NetworkError when attempting to fetch resource."
4. It stays there after the network is back, with nothing to dismiss it.

The Sennit server kept running (same pid before and after). The failure was between the page and the server, not in Sennit or Claude.

## Why

Partly known:

- "NetworkError when attempting to fetch resource." is Firefox's message for a `fetch()` that fails before any response (a `TypeError`). Chrome's is "Failed to fetch".
- `request()` (`web/src/api.ts:43-64`) lets that error through, and `errorMessage()` (`web/src/api.ts:67`) shows its text as is. About 20 places in `web/src` show errors that way, and none of them retry. Polls such as the task tray (`web/src/components/TaskTray.tsx`, every 3s) can hit it with no action from the user.
- The event stream already copes: `connectEvents()` (`web/src/api.ts:78-159`) catches the failure, reports `lost`, and reconnects with backoff.

The error that stays: the bottom of a session has two error lines, and each is cleared only by repeating the action that failed. Nothing says so.

- Under the message box (`web/src/components/Composer.tsx:184-188`): set when **Send** (`:94`) or **Stop** (`:104`) fails, cleared only when the next Send or Stop starts (`:86`, `:100`). It is kept per session outside the component (`:25-33`), so switching sessions and back doesn't clear it either. A failed Send keeps the typed text, so pressing Send again would both retry and clear it.
- Under "Up next" (`web/src/components/TurnFooter.tsx:83-87`): set when **Cancel** on a queued message fails (`:60`), cleared only by the next Cancel (`:55`).

Not confirmed: which of the two the user saw (most likely the message box's, from a Send or Stop during the blip), and why turning off a VPN breaks a request to `127.0.0.1`. Likely the browser drops its open connections when the network changes, or the VPN had set a proxy for the browser.

## Want

- Every error line can be dismissed (a × button), and clears by itself once it no longer applies: when the action is retried and succeeds, or when the queued message it was about is gone.
- A request that never reached Sennit says so in plain words, for example "Couldn't reach Sennit. Check that it's still running.", not the browser's text. A server's error answer (an `ApiError`) keeps its message.
- A poll that fails once doesn't show an error at all; it shows one only if the next poll fails too, and it clears once a poll succeeds.
- Decide whether a failed action (send, answer a card, Clear) retries by itself. Retrying a POST can do the action twice, so the likely answer is no: say it failed and leave the button ready to press again.

## Evidence

Firefox on Linux (Ubuntu 26.04.1), 2026-12-10 around 12:50 MST, Sennit at 61f7c6e. The user: it appeared "in the footer", and there was no way to clear it. Not yet known: whether they had pressed Send, Stop or Cancel at the time, and whether the action went through.

## Test first

- In `web/src/components/Composer.test.tsx`: after a Send that fails, the error shows a dismiss button, and pressing it removes the error and keeps the typed text.
- In `web/src/api.test.ts`: a `fetch` that rejects with `TypeError('NetworkError when attempting to fetch resource.')` makes `request()` throw an error whose message is the plain-words text, not the browser's.
