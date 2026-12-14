# Live plugins: re-asking a command after its files change

Date: 2026-12-13. Status: approved by the person, 2026-12-13. Extends `docs/superpowers/specs/2026-12-13-live-plugins-design.md` and plan 2 (`docs/superpowers/plans/2026-12-13-live-plugins-2-writes-and-commands.md`), on the same branch, before it merges.

## Intent

A command is approved by its words (`node tool.js`, `./gradlew build`, `make`). A plugin that can also write files can change what those words do without asking again: rewrite `tool.js`, replace `gradlew`, edit the `Makefile`. It can also add a git hook outside `.git` (Husky, `core.hooksPath`) that runs the next time the person commits. Per-command approval should both **show the person overreach** and **stop a hostile plugin** (for example an agent steered by prompt injection), even when the person isn't watching closely (the person, 2026-12-13).

Stopping a hostile plugin needs an ask that shows something the person can judge. An ask whose words haven't changed would be clicked through. So the re-ask names the files the plugin changed.

## Goals

1. Before an approved command runs, if the plugin has written or deleted a script, build file or hook file since the person last allowed that command, Sennit asks again and lists those files.
2. A plugin's write to a git hook, or to a file that configures hooks, always asks, whatever the files.write gate says.
3. Ordinary source and data edits don't re-ask, so a plugin like the diff viewer (resolve a conflict, then refresh with `git diff`) stays smooth.

## Non-goals

- What the person runs themselves later (`npm test` in a terminal, an editor task). A plugin editing `package.json` is like any agent edit; Sennit can't police the person's own runs. Hooks are the exception, because they run without the person choosing to run them.
- Sandboxing commands at the OS level.
- A complete list of every build system. The list is meant to be extended.

## Anti-goals

The feature has failed, even if it works, if:

- A plugin rewrites a script or build file an approved command uses and runs it with no ask.
- A plugin writes a hook that runs on the person's next commit without the person seeing an ask for that file.
- The diff viewer asks on every refresh after an ordinary source edit.
- A restart of Sennit forgets what a plugin changed (a hostile plugin could wait it out).

## Approaches

- **A. A named list (picked, 2026-12-13).** Re-ask after the plugin changed a file on a list of build and config names and script extensions, or a file the command's own words name. Smooth for ordinary edits; an unlisted build system slips through until it's added.
- **B. Fail closed.** Re-ask after any change except plain data (`.md`, `.txt`, images). Catches unknown build systems, but source edits count, so the diff viewer asks on every refresh. Rejected for that.
- Hooks get a separate rule (asked at write time) under either approach, because they run when the person commits, not when the plugin runs a command.

## Design

**Sensitive files** (my call on the exact list; kept in one exported list in `shared/plugins.ts` so it's easy to extend):
- Build and config names (anywhere in the project, case-insensitive on Windows): `Makefile`, `makefile`, `GNUmakefile`, `*.mk`, `package.json`, `.npmrc`, `*.gradle`, `*.gradle.kts`, `gradlew`, `gradlew.bat`, `gradle/wrapper/*`, `pom.xml`, `mvnw`, `mvnw.cmd`, `Cargo.toml`, `build.rs`, `.cargo/config*`, `pyproject.toml`, `setup.py`, `setup.cfg`, `tox.ini`, `noxfile.py`, `conftest.py`, `CMakeLists.txt`, `*.cmake`, `meson.build`, `Justfile`, `justfile`, `Taskfile.yml`, `Rakefile`, `Gemfile`, `go.mod`, `*.csproj`, `*.sln`, `Directory.Build.*`, `.gitattributes`.
- Script extensions: `.sh`, `.bash`, `.zsh`, `.ps1`, `.psm1`, `.bat`, `.cmd`, `.exe`, `.dll`, `.so`, `.dylib`, and any file in a `bin/` or `scripts/` folder. General source extensions (`.js`, `.ts`, `.py`, `.rb`, …) are deliberately left off (see the open point below); a source file run directly is caught by the next rule.
- Files the command's own words name: the program when it's a path inside the project, and any argument that is a project-relative path the plugin changed.

**The re-ask.** Sennit records each sensitive file a plugin writes or deletes, per plugin and project, in the database (migration V5), with the time. An approved command at allow runs without asking only when no sensitive change was recorded since the person last allowed that command on that project. Otherwise it asks:

```
Diff viewer wants to run diff (git diff main)
It changed these since you last allowed it: tool.js, Makefile
[Allow once] [Always allow] [Deny]
```

Any allow marks those changes seen for that command. At the ask gate, and for a new command, the usual ask shows the same "It changed these…" line when there are changes. At most 10 files are listed, then "and N more" (my call).

**Hook writes.** A plugin write or delete under `.husky/`, `.githooks/`, the folder `git config --get core.hooksPath` names for the project (read when the project is a git repo, cached until the project's `.git/config` changes; my call), or to `.pre-commit-config.yaml`, `lefthook.yml`, `.lefthook.yml` or `lefthook-local.yml`, always asks, even at allow:

```
Diff viewer wants to write .husky/pre-commit
This file runs when you commit.
[Allow once] [Deny]
```

No Always allow on this card (my call): allowing it forever would quietly bring back the hole.

**Recording the decision.** After approval, the sme agent records it as a decision extending `docs/domain/gates/decisions/2026-12-13-a-new-plugin-command-asks-even-when-commands-are-allowed.md`.

**Future.** The open-ended abilities (write anything, run declared commands) have scary edges. The long-term answer is a narrower, purpose-built plugin API with these concerns designed in (the person, 2026-12-13). This re-ask is the interim safety net, not the end state.

## Left to the builder

- How the list matches (globs vs. a small matcher), as long as the tests pin each entry's behaviour.
- The storage shape for changes and "last allowed" times.
- Where the core.hooksPath cache lives.

**Commands that run project code** (the person, 2026-12-13: the middle option). For a command that runs the project's own code without naming it, *any* file the plugin changed since the person last allowed it re-asks, not only sensitive ones. A command counts as one by its program (base name, case-insensitive, `.exe`/`.cmd` stripped) and, for some programs, its first argument (my call on the exact list; kept beside the sensitive-file list):
- Any use of: `npm`, `npx`, `pnpm`, `yarn`, `bun`, `deno`, `tsx`, `ts-node`, `vitest`, `jest`, `mocha`, `pytest`, `tox`, `nox`, `make`, `gradle`, `gradlew`, `mvn`, `mvnw`, `rake`, `bundle`, `just`, `task`, `phpunit`, `rspec`.
- With a first argument: `cargo` `test`/`run`/`bench`/`build`; `go` `test`/`run`/`generate`/`build`; `dotnet` `test`/`run`/`build`; `python`/`python3`/`py` `-m`; `node` `--test`.
All other commands (`git diff`, a named script) re-ask only for sensitive files. The ask copy is the same.

## Open point for the person (settled: middle option, above)

`.ts`/`.js` are both source and scripts. Listing them means the diff viewer re-asks after resolving a conflict in a `.ts` file. Leaving them off means `node tool.js` can be rewritten silently, unless `tool.js` is named in the command's words, which the third rule already covers. My call: **leave general source extensions (`.ts`, `.js`, `.mjs`, `.cjs`, `.py`, `.rb`, …) off the list**, and rely on the "named in the command's words" rule for scripts run directly. Keep shell and binary extensions (`.sh`, `.ps1`, `.bat`, `.cmd`, `.exe`, …) on it.

The hole this leaves: a command that runs project code without naming it (`npm test`, `cargo test`, `pytest`) runs whatever source the plugin last wrote, with no re-ask. A hostile plugin with an approved `npm test` and files.write at allow can still run its own code. Closing that needs either approach B for such commands or the purpose-built API above.
