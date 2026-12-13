---
status: active
decided-by: user
summary: To pick a project's folder, Sennit's server opens the operating system's own folder dialog by running the platform's own tool, with no new dependency.
terms: Folder picker, Project
---

# The server opens the operating system's folder dialog

Context: the browse-for-project-folder spec (`docs/superpowers/specs/2026-12-09-browse-for-project-folder-design.md`, § Intent and § Approaches), approved by the user on 2026-12-09. It adds to part 1's rule that a project is added by typing or pasting its path. The code is `server/pick-folder.ts`.

Decision: a browser's folder dialog cannot give a web page a real path, but Sennit's server runs on the same machine, so the server opens the dialog itself, using the platform's own tool (PowerShell on Windows, `osascript` on macOS, `zenity` or `kdialog` on Linux). The chosen path fills the path box and the person still presses Add. Typing a path keeps working. Where no dialog tool exists (Linux with neither), the Browse button is hidden.

Why, as the spec gives it: it needs no new dependency and little code. Rejected: an in-page folder browser (rejected on 2026-12-07 in favour of the operating system's dialog), a native add-on package (a build step on every operating system for the same result), and a wrapper package (it runs the same tools and adds a dependency to check per operating system).
