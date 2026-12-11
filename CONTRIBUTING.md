# Contributing to Sennit

## Filing an issue

Go to [New issue](https://github.com/sircodemane/sennit-ai/issues/new/choose) and pick a form:

- **Bug**: something doesn't work the way it should.
- **Enhancement**: a new feature, or a change that makes Sennit nicer to use.
- **QA test**: a manual test someone still has to run, for something the automated tests can't cover (another platform, a real Claude CLI behaviour, a timing).

Each form asks what happens now and what you want instead. Say it in your own words; you don't need to know the cause.

## Labels

- `bug`, `enhancement`, `qa`: the kind of issue, set by the form.
- `triage`: nobody has looked at it yet. When Claude picks an issue up, it adds what it found (the likely cause, with file and line, and the test that should fail before the fix) as a comment and removes `triage`.
- `in progress`: someone is working on it.

Work we decide against is closed as "not planned", with the reason in a comment.

## How a change lands

1. Work happens on a branch.
2. The branch is opened as a pull request against `main`. A PR that fixes an issue says `Fixes #<number>` in its description, so merging it closes the issue.
3. CI runs typecheck, tests and build on Linux, macOS and Windows. All three must pass; `main` can't be pushed to directly.
4. The maintainer's own PRs merge once CI is green. PRs from anyone else wait for the maintainer's review.

To check your work locally before opening a PR:

```sh
npm ci
npm run typecheck
npm test
```

## Older tickets

Work before 2026-12-11 was tracked as files in [`docs/tickets/`](docs/tickets/README.md). That folder is now an archive.
