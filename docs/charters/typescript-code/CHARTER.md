---
name: typescript-code
description: Use when you write or review TypeScript in this repo. Covers how the code is run, how imports are written, and where tests live.
---

# TypeScript code

This is how TypeScript is written in this repo, so it runs without a compile step and passes the type check.

## Where it applies

-   TypeScript (`.ts` and `.tsx`) that a task writes or changes in `server/`, `shared/`, `web/`, `scripts/` or `test/`, whether you are writing it or reviewing it.
-   Existing code the task does not touch is not rewritten to match this charter.

## Terms

| Term               | Meaning                                                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type stripping     | How Node runs the server's `.ts` files directly: it deletes the type annotations and runs what is left. Nothing is compiled. The web app is built by Vite instead. |
| Erasable syntax    | TypeScript that only adds types, so deleting the types leaves working JavaScript. `enum`, `namespace` and constructor parameter properties are not erasable.         |
| Type-only import   | An import used only for types, written `import type { … }` or with `type` before each name.                                                                       |
| Relative import    | An import of a file in this repo by path, such as `from './paths.ts'`.                                                                                             |

## Rules

1. A relative import names the file with its extension, such as `.ts`, `.tsx` or `.css`.
2. Use only erasable syntax: no `enum`, no `namespace`, no constructor parameter properties.
3. Import anything used only as a type with a type-only import.
4. Keep `strict` on in every `tsconfig`.
5. Put a test beside the file it tests, named `<name>.test.ts` (or `.test.tsx`). End-to-end tests, shared test helpers and the fake Claude live in `test/`.

## Not allowed

-   A relative import without its extension (rule 1).
-   `enum`, `namespace` or a constructor parameter property (rule 2).
-   Turning off `strict`, or an option that relaxes it (rule 4).

## Commands

Run each command from the repo root.

| Command             | What it does                                                                   |
| ------------------- | ------------------------------------------------------------------------------ |
| `npm run typecheck` | Type-checks the server, shared code, scripts and tests, then the web app.     |

## Steps

1. Write the code to the Rules.
2. Run `npm run typecheck` and fix what it reports.
3. When information is missing, ask (a subagent returns the question). Never guess.

## Check

`npm run typecheck`, which CI runs, catches rules 2 and 3 everywhere (`erasableSyntaxOnly`, `verbatimModuleSyntax`), and rule 1 outside `web/` (Node's module resolution requires the extension). The web app uses Vite's resolution, which accepts an import without one, so check rule 1 in `web/` by eye. Check rules 4 and 5 by eye.
