---
name: verification
description: Use when you finish a change to code or tests and are about to report it done or open a pull request, or when you review a pull request, including for signs the author skipped these steps.
---

# Verification

This is what to run before you report a change done or open a pull request, and what to look for when you review one.

## Where it applies

-   Any change to code or tests in this repo, before you report it done.
-   Any pull request you open for this repo.
-   Any pull request you review for this repo.
-   Not changes to documentation alone. A change to Markdown files only needs no test run.

## Terms

| Term                   | Meaning                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI change              | A change to anything under `web/` that affects what a page looks like or how it is laid out: components, CSS, tokens, the page shell.                           |
| Browser check          | Building the web app and looking at it in a real browser, with screenshots, because the web tests run in jsdom, which does no layout.                           |
| Scratch home           | An empty folder used as `SENNIT_HOME` for one test or experiment, so nothing touches real sessions. See the `local-environment` charter.                         |
| Fake Claude            | The stand-in for the Claude CLI in `test/fake-claude/`. It replays a scenario instead of calling a model.                                                       |
| Protocol change        | A change to how Sennit talks to the real Claude CLI: what it sends, how it reads the stream, how it starts or stops the process. Mostly `server/claude/`.         |
| Manual checks          | The checklist in `docs/manual-checks.md`, run by a person against a real, logged-in Claude CLI. The automated tests use the fake Claude and cannot catch a change in the real CLI. |
| Timing-dependent test  | A test whose pass or fail depends on how long something takes, such as waiting a fixed time for something to happen.                                            |
| Suite budget           | A time limit declared on a whole `describe` block, such as `describe('…', { timeout: 30_000 }, …)`, for tests that do a lot of real work.                        |
| Smell                  | A sign in a pull request that the author may have skipped a step. No single command proves a step was run, so a reviewer looks for these.                       |

## Rules

1. Before you report a change to code or tests done, run `npm run typecheck` and `npm test` and confirm both pass.
2. Before you open a pull request, also run `npm run build` and confirm it passes.
3. On Windows, run a single test file with the shell's current folder on an upper-case drive letter (`cd D:\…`, not `cd d:\…`). With a lower-case drive letter, vitest loads itself twice and every file reports "no tests". That result means this, not a broken test. The whole suite (`npm test`) is not affected. This rule is Windows only.
4. A timing-dependent test is a design flaw. Fix the design, for example by waiting on a signal or injecting the timer. Never make it pass by waiting longer or raising its timeout.
5. A test that always gives the same result but does a lot of real work, such as running many real git processes, may declare a suite budget. Split it first so each test checks one thing, and say in the pull request why the budget is needed.
6. A UI change needs a browser check before you report it done. Build the web app into a temporary folder, never into `dist/`. Serve it from a small launcher script that calls `createSennit` from `server/app.ts` with `staticDir` set to that folder, `home` set to a scratch home, a spare `port`, any `token`, and `claudeCommand` and `resolveClaude` that never run the real Claude (for live cards, a `claudeCommand` that runs `node test/fake-claude/fake-claude.mjs` with `FAKE_CLAUDE_SCENARIO` set, as `test/helpers.ts` does). Look at it in a headless browser and take screenshots. Never use `npm run dev:web` for this: it sends API calls to the live port. Follow the `local-environment` charter for what you must not touch.
7. A protocol change lists, in its pull request, the rows of `docs/manual-checks.md` it affects, so a person can run them against the real Claude CLI.
8. The Claude Agent SDK's type definitions are the protocol contract. A gap of a patch version between them and the Claude CLI needs no extra checking. A minor-version gap is a low risk: note it. A major-version gap needs real testing against that CLI.

## Not allowed

-   Reporting a change to code or tests done without a passing `npm run typecheck` and `npm test` (rule 1).
-   Opening a pull request without a passing `npm run build` (rule 2).
-   Raising a timeout or adding a wait to make a timing-dependent test pass (rule 4).
-   Raising a timeout with no reason given in the pull request (rule 5).
-   Reporting a UI change done on the strength of jsdom tests alone (rule 6).
-   Building into `dist/`, or using `npm run dev:web`, for a browser check (rule 6).

## Commands

Run each command from the repo root.

| Command                    | What it does                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `npm run typecheck`        | Type-checks the server, shared code, scripts, tests and the web app.                  |
| `npm test`                 | Runs every test once with vitest.                                                    |
| `npm run build`            | Builds the server and the web app into `dist/`. Only for rule 2, never for rule 6.   |
| `npx vitest run <file>`    | Runs one test file. On Windows, see rule 3.                                          |
| `npx vite build --outDir <temp folder>/web --emptyOutDir` | Builds the web app into a temporary folder for a browser check (rule 6). |
| `node <launcher script>`   | Starts the browser-check server (rule 6). The launcher is yours to write, outside the repo; no committed one exists yet. |

## Steps

Doing the work:

1. Run `npm run typecheck` and `npm test` (rule 1). Fix failures.
2. If a test failed only because of time, find out first whether it is a race (rule 4) or slow, repeatable work (rule 5).
3. If the change is a UI change, do the browser check (rule 6).
4. If the change is a protocol change, list the affected manual checks for the pull request (rule 7).
5. Before you open a pull request, run `npm run build` (rule 2).
6. In your report, say what you ran and what it printed.
7. When information is missing, ask (a subagent returns the question). Never guess.

Reviewing a pull request:

1. Look for the smells below. Each one points to a step the author may have skipped.
    - A UI change with no mention of a browser check (rule 6).
    - A raised timeout or a new wait in a test, with no reason (rules 4 and 5).
    - A protocol change with no list of manual checks (rule 7).
2. Ask the author about each smell you find.
3. When information is missing, ask (a subagent returns the question). Never guess.

## Check

CI (`.github/workflows/ci.yml`) runs `npm run typecheck`, `npm test` and `npm run build` on Linux, macOS and Windows with Node 24, and all three must pass before a pull request merges. That covers rules 1 and 2. Rules 3 to 8 have no automated check: check the change against them before reporting done.
