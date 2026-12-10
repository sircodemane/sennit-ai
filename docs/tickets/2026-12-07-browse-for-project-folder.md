---
title: Add project has no way to browse for the folder
type: qol
status: closed
found: 2026-12-07, raised by the user
---

## Now

Add project shows only a text box for the folder path (`web/src/components/AddProject.tsx:42`); the path is sent as typed (`:31`) and the server checks it is a git repository (`server/store/projects.ts:23`). There is no way to pick the folder with the OS's folder dialog.

## Why

A web page can't get a folder's path from a dialog: browsers hide it on purpose. `<input webkitdirectory>` and `showDirectoryPicker()` (Chromium only) give the page the folder's contents or a handle, never a path like `D:\projects\foo`, and Sennit needs the path to start Claude in it. Node has no dialog API either (Electron's `dialog.showOpenDialog` is Electron's, not Node's). But Sennit's server runs on the same machine as the browser, so it can open the OS dialog itself.

## Want

A "Browse…" button next to the path box opens the OS's own folder dialog (decided with the user, 2026-12-07, over an in-page folder browser). The chosen folder's path fills the box; you still press Add, and the server still checks it is a git repository. Cancelling the dialog leaves the box as it was. Typing a path keeps working.

## Notes

- Likely approach: a token-protected route (for example `POST /api/pick-folder`, returning the path, or that the dialog was cancelled) that runs the platform's tool, with no new dependency:
  - Windows: `powershell -NoProfile -STA` with `System.Windows.Forms.FolderBrowserDialog`. Set `[Console]::OutputEncoding` to UTF-8, or paths with non-ASCII characters come back garbled. On Windows PowerShell 5.1 this is the older tree-style dialog.
  - macOS: `osascript -e 'POSIX path of (choose folder)'`; cancelling exits non-zero with error -128.
  - Linux: `zenity --file-selection --directory`, else `kdialog --getexistingdirectory`. With neither installed, hide the button or say what to install.
- Start the dialog in the folder already typed, if it exists, else the home folder.
- The dialog can open behind the browser window. On Windows, give it a topmost owner window; check on each OS whether it comes to the front.
- One dialog at a time: a second Browse while one is open should not open another.
- The request waits as long as the dialog is open, so it needs no short timeout.
- Packages exist for this, but they are either native add-ons (a build step on every OS) or wrappers that run the same tools; decide before adding one.

## Test first

The per-platform command and the parsing of its output: a path (trim the trailing newline), a cancel, a missing tool on Linux, and a non-ASCII path on Windows. The dialog itself needs a manual check on each OS; add it to `docs/manual-checks.md`.

## Done

2026-12-09, on branch `qol-browse-and-subagent-panel` (design `docs/superpowers/specs/2026-12-09-browse-for-project-folder-design.md`). `server/pick-folder.ts` runs the platform's own dialog (PowerShell FolderBrowserDialog with a topmost owner, `osascript`, `zenity`/`kdialog`), one at a time; `GET`/`POST /api/pick-folder` expose it; Add project shows Browse… when a dialog is available. The dialogs themselves are in `docs/manual-checks.md` for each OS.
