# Browse for the Project Folder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Browse… button in Add project opens the OS's own folder dialog (run by Sennit's server) and fills the path box with the chosen folder.

**Architecture:** A new server module builds the per-platform dialog command, runs it, and parses its output. It allows one dialog at a time. A token-protected route (`GET`/`POST /api/pick-folder`) exposes it through a new `App.pickFolder` dependency. `AddProject` gets a Browse… button that calls the route.

**Tech Stack:** Node `child_process.execFile` (no new dependency), TypeScript, React, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-09-browse-for-project-folder-design.md` (ticket `docs/tickets/2026-12-07-browse-for-project-folder.md`)

## Global Constraints

- No new npm dependency.
- The chosen path only fills the box; Add still posts to `/api/projects`, which still runs the git-repo check.
- Never interpolate the start folder into a script string. Pass it as an argument (macOS, Linux) or an environment variable (Windows).
- Windows: `powershell -NoProfile -STA`, `[Console]::OutputEncoding = [Text.Encoding]::UTF8`, dialog owned by a topmost form.
- No short timeout on the dialog request.
- Run single test files from `D:/projects/sennit` (capital D): `cd D:/projects/sennit && npx vitest run <file>`.

## Review Focus

- A start path containing quotes, `$`, or `;` must reach the dialog unchanged and never run as code. Task 1 test: `pickCommand` keeps it out of the script text.
- A typed path that doesn't exist (or is a file) must start the dialog in the home folder, not fail. Task 1 test.
- A second Browse while one dialog is open must get 409, and once the first closes, the next works. Task 1 and Task 2 tests.
- The dialog tool crashing (non-zero exit that isn't a cancel) must show an error in the form and leave the box unchanged. Task 1 and Task 3 tests.
- With Add project closed and reopened, a cancelled pick must leave the typed text exactly as it was. Task 3 test.

---

### Task 1: The folder picker module

**Files:**
- Create: `server/pick-folder.ts`
- Test: `server/pick-folder.test.ts`

**Interfaces:**
- Produces:
  - `export type PickOutcome = { path: string } | { cancelled: true }`
  - `export type PickCommand = { file: string; args: string[]; env?: Record<string, string> }`
  - `export type RunResult = { code: number | null; stdout: string; stderr: string }`
  - `export type LinuxTool = 'zenity' | 'kdialog'`
  - `export function pickCommand(platform: NodeJS.Platform, start: string, linuxTool?: LinuxTool): PickCommand`
  - `export function parsePick(platform: NodeJS.Platform, r: RunResult): PickOutcome`: throws `Error` with stderr (trimmed, else `Folder dialog failed (exit N)`) on a real failure.
  - `export class PickerBusy extends Error {}`
  - `export class PickerUnavailable extends Error {}`: message `Install zenity or kdialog to browse for folders.`
  - `export type FolderPicker = { available(): Promise<boolean>; pick(start?: string): Promise<PickOutcome> }`
  - `export function createFolderPicker(deps: { platform: NodeJS.Platform; homeDir: string; run(cmd: PickCommand): Promise<RunResult>; findLinuxTool(): Promise<LinuxTool | undefined>; isDir(p: string): Promise<boolean> }): FolderPicker`
  - `export function defaultFolderPicker(): FolderPicker`: real deps. `run` = `execFile` with `encoding: 'utf8'`, `windowsHide: false`, and no timeout; a non-zero exit resolves (it doesn't reject). `findLinuxTool` checks `zenity`, then `kdialog`, with `which`. `isDir` uses `fs.stat`.

- [ ] **Step 1: Write the failing tests** in `server/pick-folder.test.ts`:
  - `pickCommand('win32', 'D:\\a b')`: `file === 'powershell'`; args start with `['-NoProfile', '-STA', '-Command']`; `env.SENNIT_PICK_START === 'D:\\a b'`; the script text contains `OutputEncoding`, `FolderBrowserDialog`, `TopMost` and `$env:SENNIT_PICK_START`.
  - `pickCommand('win32', "x'; rm -rf / #$(evil)")`: the script (the arg after `-Command`) does not contain `evil`; the env var holds the exact string.
  - `pickCommand('darwin', '/Users/a')`: `file === 'osascript'`; the args contain `on run argv` and `choose folder`, and the last arg is `'/Users/a'`.
  - `pickCommand('linux', '/home/a', 'zenity')` equals `{ file: 'zenity', args: ['--file-selection', '--directory', '--filename=/home/a/'] }`.
  - `pickCommand('linux', '/home/a', 'kdialog')` equals `{ file: 'kdialog', args: ['--getexistingdirectory', '/home/a'] }`.
  - `parsePick('win32', { code: 0, stdout: 'D:\\projects\\café\r\n', stderr: '' })` equals `{ path: 'D:\\projects\\café' }`.
  - `parsePick('win32', { code: 0, stdout: '', stderr: '' })` equals `{ cancelled: true }`.
  - `parsePick('darwin', { code: 0, stdout: '/Users/a/proj/\n', stderr: '' })` equals `{ path: '/Users/a/proj' }`: trailing slash removed, but not from `/` itself.
  - `parsePick('darwin', { code: 1, stdout: '', stderr: 'execution error: User canceled. (-128)' })` equals `{ cancelled: true }`.
  - `parsePick('linux', { code: 1, stdout: '', stderr: '' })` equals `{ cancelled: true }`.
  - `parsePick('linux', { code: 5, stdout: '', stderr: 'Gtk-WARNING cannot open display' })` throws `/cannot open display/`.
  - `createFolderPicker` with fake deps:
    - `pick('/nope')` where `isDir` returns false: `run` receives the command built from `homeDir`.
    - `pick()` with no start: uses `homeDir`.
    - Linux with `findLinuxTool` → undefined: `available()` is false and `pick()` rejects with `PickerUnavailable`.
    - Non-Linux: `available()` is true.
    - A second `pick()` while the first `run` promise is pending rejects with `PickerBusy`. After the first resolves, a third `pick()` runs.
    - When `run` rejects, the next `pick()` is not busy.

- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run server/pick-folder.test.ts`
Expected: FAIL, because the module isn't found.

- [ ] **Step 3: Implement `server/pick-folder.ts`**
  - Windows script, as one `-Command` string: set `[Console]::OutputEncoding` to UTF-8, `Add-Type -AssemblyName System.Windows.Forms`, build a `Form` with `TopMost = $true`, `ShowInTaskbar = $false`, a tiny size, shown off-screen and activated. Make a `FolderBrowserDialog` with `SelectedPath = $env:SENNIT_PICK_START`. If `ShowDialog($owner) -eq 'OK'`, call `[Console]::Out.Write($d.SelectedPath)`. Dispose both and exit 0.
  - macOS: `osascript -e 'on run argv' -e 'POSIX path of (choose folder default location (POSIX file (item 1 of argv)))' -e 'end run' <start>`.
  - Busy flag: set before `run`, cleared in `finally`.

- [ ] **Step 4: Run the tests and see them pass**
Run: `cd D:/projects/sennit && npx vitest run server/pick-folder.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add server/pick-folder.ts server/pick-folder.test.ts
git commit -m "feat(server): a folder picker that runs the OS's own dialog"
```

### Task 2: The route and the App wiring

**Files:**
- Modify: `server/http/routes.ts`: add `pickFolder: FolderPicker` to the `App` type; add the two routes beside `POST /api/projects`.
- Modify: `server/app.ts`: `pickFolder: defaultFolderPicker()` in the `app` object.
- Modify: `test/http-harness.ts`: a `pickerStub` on the harness `app`, returned from `startTestServer` as `picker`.
- Test: `server/http/routes.test.ts`

**Interfaces:**
- Consumes: `FolderPicker`, `PickerBusy`, `PickerUnavailable` from Task 1.
- Produces: `GET /api/pick-folder` → `{ available: boolean }`. `POST /api/pick-folder` with body `{ start?: string }` (body optional) → `{ path: string }` or `{ cancelled: true }`. `PickerBusy` → 409 `{ error: 'A folder dialog is already open.' }`. `PickerUnavailable` → 501 with its message.
- Harness: `picker: { availableResult: boolean; next: () => Promise<PickOutcome>; calls: Array<string | undefined> }`. The stub's `pick(start)` pushes `start` and returns `next()`. Default `next` resolves `{ cancelled: true }`.

- [ ] **Step 1: Write the failing route tests** in a new `describe('pick-folder')` block in `server/http/routes.test.ts`:
  - GET returns `{ available: true }`. With `picker.availableResult = false`, it returns `{ available: false }`.
  - POST `{ start: 'D:\\x' }` with `next` resolving `{ path: 'D:\\y' }` → 200 `{ path: 'D:\\y' }`, and `picker.calls` equals `['D:\\x']`.
  - POST with no body → 200 `{ cancelled: true }`, and `calls` equals `[undefined]`.
  - `next` rejecting `new PickerBusy()` → 409 with body.error `'A folder dialog is already open.'`.
  - Without the token → 401 or 403, whichever the other routes return (check an existing token test and match it).

- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run server/http/routes.test.ts -t pick-folder`
Expected: FAIL with 404s.

- [ ] **Step 3: Implement the routes** with `route(...)`, `optionalObject` and `optionalText`. Map the errors with the file's `HttpError`. Wire `defaultFolderPicker()` in `server/app.ts`, and the stub in the harness.

- [ ] **Step 4: Run the tests and the typecheck, and see them pass**
Run: `cd D:/projects/sennit && npx vitest run server/http/routes.test.ts -t pick-folder && npm run typecheck`
Expected: PASS, and no type errors.

- [ ] **Step 5: Commit**
```bash
git add server/http/routes.ts server/app.ts test/http-harness.ts server/http/routes.test.ts
git commit -m "feat(api): pick-folder route opens the OS folder dialog"
```

### Task 3: Browse… in Add project, manual checks, close the ticket

**Files:**
- Modify: `web/src/components/AddProject.tsx`
- Test: `web/src/components/AddProject.test.tsx` (also mock `get` from `../api.ts`)
- Modify: `docs/manual-checks.md`: one item each under `## macOS`, `## Linux`, `## Windows`
- Modify: `docs/tickets/2026-12-07-browse-for-project-folder.md`: `status: closed`, plus a `## Done` note naming the commits

**Interfaces:**
- Consumes: the two routes from Task 2, through `get` and `post` in `web/src/api.ts`.

- [ ] **Step 1: Write the failing component tests**
  - Opening Add project calls `get('/api/pick-folder')`. With `{ available: true }`, a button named `Browse…` shows. With `{ available: false }`, there's no such button.
  - The `get` call rejecting: no Browse button and no error alert.
  - Type `D:\\old`, click Browse…: `post` is called with `('/api/pick-folder', { start: 'D:\\old' })`. Resolving `{ path: 'D:\\new' }` sets the textbox to `D:\\new`, and `/api/projects` was **not** posted.
  - With an empty box, Browse… posts `('/api/pick-folder', {})`.
  - Resolving `{ cancelled: true }` leaves the textbox as typed (`D:\\old`).
  - A rejected pick (`new ApiError(409, 'A folder dialog is already open.')`) shows that text in the alert and leaves the box unchanged.
  - Browse… is disabled while its request is pending.

- [ ] **Step 2: Run them and see them fail**
Run: `cd D:/projects/sennit && npx vitest run web/src/components/AddProject.test.tsx`
Expected: FAIL, with no Browse… button.

- [ ] **Step 3: Implement.** A `Browse…` button (`type="button"`) sits in the row next to Add and Cancel. Availability is fetched once per opening of the form. A new `picking` state disables the button. Errors use the existing `error` alert.

- [ ] **Step 4: Run the tests and see them pass, then run the full suite**
Run: `cd D:/projects/sennit && npx vitest run web/src/components/AddProject.test.tsx && npm run typecheck && npm test`
Expected: all PASS.

- [ ] **Step 5: Add the manual checks** in the file's `- [ ] Name. Do: … / See: …` style:
  - Windows: "Browse for folder. Do: Add project → Browse…, pick a folder whose name has an accented letter, then Browse… again and cancel. / See: the dialog opens in front of the browser, the path fills in exactly, and cancel leaves it."
  - macOS: the same, with the dialog in front.
  - Linux: the same with zenity. Then, with zenity and kdialog both absent, there's no Browse… button.

- [ ] **Step 6: Close the ticket and commit**
```bash
git add web/src/components/AddProject.tsx web/src/components/AddProject.test.tsx docs/manual-checks.md docs/tickets/2026-12-07-browse-for-project-folder.md
git commit -m "feat(web): Browse… in Add project opens the folder dialog"
```
