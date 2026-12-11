---
title: Cancel on the Add project form leaves the Browse… folder dialog open
type: bug
status: done
found: 2026-12-10, the user on Linux
closed: 2026-12-11, POST /api/pick-folder/close; the form calls it on Cancel or Add, the pick ends as a cancel (verified on Windows; Linux and macOS not yet)
---

## What happens

1. In the sidebar, click **+ Add project**, then **Browse…**. The OS folder dialog opens.
2. Without answering the dialog, click the form's own **Cancel** in Sennit.
3. The form closes, but the folder dialog stays open with nothing behind it. Choosing a folder in it does nothing.

Probably also (from the code, not tried): reopening the form and clicking **Browse…** again while that dialog is still up fails with "A folder dialog is already open.", until you close the leftover dialog yourself. Typing a path and clicking **Add** while the dialog is open leaves it open the same way.

## Why

- The form's `close()` (`web/src/components/AddProject.tsx:36-41`) hides the form and bumps `opening`, so a pick that comes back later is ignored (`:66-68`). It never tells the server, and the server is the one that opened the dialog.
- The server waits on the dialog with no timeout (`POST /api/pick-folder`, `server/http/routes.ts:320-328`; `runCommand`, `server/pick-folder.ts:114-121`). The picker can end an open dialog (`close()`, `server/pick-folder.ts:110`), but only Sennit's shutdown calls it (`server/app.ts:113`). Nothing stops the browser's request either, and the server doesn't watch for it going away.
- While that dialog is open the picker stays `busy`, so the next pick throws `PickerBusy`, which the route turns into a 409 (`routes.ts:324`).

## Want

Closing the Add project form while its folder dialog is open (Cancel, or Add) closes the dialog too, on every platform, and **Browse…** works again straight away.

## Test first

- `web/src/components/AddProject.test.tsx`: with a pick in flight, clicking Cancel asks the server to close the dialog (the close request is sent, or the pick request's signal is aborted).
- `server/http/routes.test.ts`: closing the dialog ends a waiting `POST /api/pick-folder`, and a new pick then succeeds rather than returning 409.

## Notes

Two ways to tell the server, proposed by Claude:

- **A close route.** `POST /api/pick-folder/close` calls `app.pickFolder.close()`. The form calls it from `close()` when `picking` is true. It's explicit and easy to test, but anyone with the token could close someone else's dialog. That's the same person on this machine, so it's harmless.
- **Abort the request.** The form aborts its pick request with an `AbortController`, and the route watches for the request closing (`req.on('close')`) and aborts the dialog. This also covers a closed tab or a reload, but `request()` in `web/src/api.ts` takes no signal yet, and a proxy or keep-alive can hide the close.

The first is simpler. A closed tab could be handled later.

`close()` aborts the dialog's process (`execFile`'s `signal`): zenity or kdialog on Linux, osascript on macOS, PowerShell on Windows. Check on each platform that killing that process also closes the window. The Windows dialog runs inside the PowerShell process, so it should; osascript's `choose folder` may be shown by another process, so check macOS.

Fixed with the close route. The picker's `pick()` now resolves `{ cancelled: true }` as soon as `close()` is called (it doesn't wait for the tool to exit, and an abort error from the killed tool is a cancel too), and frees the picker at once, so **Browse…** works straight away. A close that lands before the dialog has started stops it opening. The form calls the route from `close()` when a pick is in flight, which covers Cancel and Add.

What was checked where (2026-12-11):

- **Windows 10, verified.** A throwaway script drove the real `defaultFolderPicker()` twice: opened a dialog, found its `powershell.exe` child (by parent PID) with a visible "Browse For Folder" window, called `close()`. Each time the pick resolved `{ cancelled: true }` within 1 ms, a second later the child process was gone and no dialog window was left, and the second round opened a new dialog with no `PickerBusy`.
- **Linux (zenity, kdialog), not checked.** Still to do: Browse…, then Cancel, and the dialog should go away. Killing zenity or kdialog should close its window, since each draws its own.
- **macOS, not checked.** Still to do, and the most likely to fail: `choose folder` may be shown by another process, not by osascript, so killing osascript might leave the window up.
