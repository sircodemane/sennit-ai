# Browse for the project folder: design

Ticket: `docs/tickets/2026-12-07-browse-for-project-folder.md`. Small change; approved by the user 2026-12-09.

## Intent

Add project only takes a typed path. People want to pick the folder with the OS's own folder dialog. A web page can't get a real path from a browser dialog, but Sennit's server runs on the same machine, so the server opens the dialog itself.

## Goals / non-goals

- Goal: a Browse… button next to the path box opens the OS folder dialog; the chosen path fills the box.
- Goal: no new dependency; typing a path keeps working; Add still validates (git repo check unchanged).
- Non-goal: an in-page folder browser (rejected in favour of the OS dialog, 2026-12-07).
- Anti-goal: a dialog hidden behind the browser, or several stacked dialogs.

## Approaches

1. **Server runs the platform's own tool (chosen).** PowerShell FolderBrowserDialog / `osascript` / `zenity`-`kdialog`. No dependency, small code.
2. Native add-on package: a build step on every OS for the same result.
3. Wrapper package: runs the same tools, adds a dependency we'd still have to check per OS.

## Design

- **Route** `POST /api/pick-folder`, token-protected like the others, body `{ start?: string }`, returns `{ path }` or `{ cancelled: true }`. No short timeout: the request waits while the dialog is open.
- **Availability** `GET /api/pick-folder` returns `{ available: boolean }`. False only on Linux with neither zenity nor kdialog; the page hides the button then.
- **One at a time:** a second request while a dialog is open gets 409.
- **Per platform:**
  - Windows: `powershell -NoProfile -STA`, `[Console]::OutputEncoding = UTF-8`, `FolderBrowserDialog` shown with a topmost owner form so it comes to the front.
  - macOS: `osascript -e 'POSIX path of (choose folder …)'`; error -128 = cancelled.
  - Linux: `zenity --file-selection --directory`, else `kdialog --getexistingdirectory`.
- **Start folder:** the typed path if it exists as a directory, else the home folder.
- **Output parsing:** trim the trailing newline; empty or cancel exit = cancelled.
- **Page:** Browse… button beside the box; picking fills the box; cancel leaves it as it was; you still press Add. Errors show in the form's existing alert.

## Tests

Unit tests for the command built per platform (with start folder) and for parsing: a path, a cancel, a missing Linux tool, a non-ASCII Windows path. Route tests with the runner stubbed (result, cancel, 409). Component test for the button. The dialogs themselves get a manual check per OS in `docs/manual-checks.md`.

## Left to the builder

Module layout (likely `server/pick-folder.ts`), exact PowerShell script text, button styling.
