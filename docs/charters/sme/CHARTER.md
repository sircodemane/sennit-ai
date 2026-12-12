---
name: sme
description: Use when a question comes up about how Sennit is meant to work (what a term means, why something is built the way it is, what should happen in a case nobody wrote down), or when you define a term or make a decision about Sennit's domain. Covers the glossary and decision records in docs/domain/.
metadata:
  run-as: subagent
---

# SME: Sennit's domain knowledge

This is how Sennit's domain is written down (a glossary and decision records) and how to look up an answer in it. SME stands for subject-matter expert.

## Where it applies

-   A question about how Sennit is meant to work comes up during a task: what a term means, why something is built the way it is, what should happen in a case nobody wrote down. Hand the question to a subagent running this charter if you can.
-   You are changing the domain model: a term is being defined or redefined, or a decision is being made about what Sennit is or does.
-   Not how to work on this repo (testing, pull requests, processes). Those are the other charters.
-   Not plans, specs or tickets. Specs in `docs/superpowers/specs/` are a source to read, not records this charter writes.

## Terms

| Term           | Meaning                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Knowledge base | Everything under `docs/domain/`: glossaries and decisions.                                                                                                    |
| Area           | One part of Sennit's domain with its own folder under `docs/domain/`, such as sessions or workflow. Areas are listed in the glossary map.                      |
| Single context | The state before any area exists: one `docs/domain/GLOSSARY.md` and one `docs/domain/decisions/` folder.                                                     |
| Glossary       | A `GLOSSARY.md` that defines the terms of the whole domain or of one area.                                                                                    |
| Glossary map   | `docs/domain/GLOSSARY-MAP.md`: the list of areas, where each lives, and how they relate.                                                                      |
| Decision       | One file in a `decisions/` folder recording a choice someone made, and why. Frozen once written.                                                              |
| `active`       | A decision that is in force.                                                                                                                                  |
| `superseded`   | A decision a later one replaced. It is history, never an answer.                                                                                              |
| `supersedes`   | In a new decision: the repo-relative path of the decision it replaces.                                                                                        |
| `decided-by`   | Who made a decision: `user` (a person decided) or `agent` (an agent derived it and no person has confirmed it yet).                                          |
| `summary`      | One line in a decision's front matter saying what was decided.                                                                                                |
| `terms`        | The glossary terms a decision touches, comma-separated, in its front matter.                                                                                  |
| Three-part test | A decision deserves a record only when it is hard to reverse, would surprise a reader without context, and came from a real trade-off between alternatives. |
| `ANSWERED`     | Verdict: an active decision or a glossary entry settles the question.                                                                                         |
| `DERIVED`      | Verdict: nothing settles it, but an answer follows from the records, the specs or the code. A decision it produces is recorded with `decided-by: agent`.       |
| `ESCALATE`     | Verdict: the question needs a new rule, a trade-off or a judgment nothing settles. A person decides.                                                          |
| Main checkout  | The repo's first checkout, as opposed to a worktree: the first `worktree` line of `git worktree list --porcelain`.                                           |

## Rules

Layout:

1. The knowledge base lives in `docs/domain/`. Before a glossary map exists, it is a single context: `docs/domain/GLOSSARY.md` and `docs/domain/decisions/`.
2. Once a glossary map exists, each area has `docs/domain/<area>/GLOSSARY.md` and `docs/domain/<area>/decisions/`. Decisions that cross areas stay in `docs/domain/decisions/`.
3. Only a person creates an area or the glossary map. An agent never does.
4. Create a file or folder only when there is something to write in it.

Glossary:

5. A glossary starts with `# <name>` and one or two sentences on what the area is. Then each term as `**<Term>**:` and a definition of one or two sentences saying what it is, not what it does, followed by `_Avoid_:` and the other words people use for it.
6. A glossary holds only terms specific to Sennit: no general programming terms and no implementation details.

Decisions:

7. Record a decision only when it passes the three-part test. Otherwise, at most a glossary entry.
8. A decision is `<folder>/decisions/YYYY-MM-DD-<slug>.md`, with the date it was decided and a short kebab-case slug.
9. A decision starts with this front matter, one field per line, no value wrapped onto a second line, `supersedes` left out when empty:

    ```md
    ---
    status: active
    decided-by: user
    summary: One line saying what was decided.
    terms: Session, Workstream
    supersedes: docs/domain/decisions/2026-12-01-old-slug.md
    ---

    # Short title

    Context, decision and why, so a reader a year from now can follow it without the conversation.
    ```

10. `status` is `active` or `superseded`. `decided-by` is `user` or `agent`.
11. Decisions are frozen. In a decision you did not write in this task, change only: its `status`, to `superseded`, when a new decision names it in `supersedes`; a path that broke because a file moved, after checking the new path exists; and `decided-by`, from `agent` to `user`, when a person confirms it.
12. A suggestion, a default that seems obvious, or your own preference is not a decision. Escalate it; never record it.

Answers:

13. Only `active` decisions are answers. Mention a `superseded` one only as history.
14. When the code or a spec disagrees with an active decision, the decision says what was decided. Report the disagreement; do not pick one.
15. Cite the file path for every claim.
16. In a worktree, also search the main checkout's `docs/domain/`, read only. If the decision to supersede exists only there, do not edit it: name it in your reply so whoever merges can supersede it.

Boundaries:

17. Write only under `docs/domain/`. Commit only when asked.
18. Records may be public: no personal names, emails, home-folder paths, tokens or user data.

## Not allowed

-   An agent creating an area folder or the glossary map (rule 3).
-   Recording a decision that fails the three-part test (rule 7).
-   Front matter with a value wrapped onto a second line, or fields below the title (rule 9).
-   Editing a decision you did not write, other than the three changes rule 11 allows.
-   Recording a suggestion, an obvious default or your own preference as a decision (rule 12).
-   Answering from a `superseded` decision (rule 13).
-   Settling a disagreement between the code and a decision yourself (rule 14).
-   Writing outside `docs/domain/` (rule 17).

## Commands

Run each command from the repo root. They are plain `git` commands, so they work in any shell. Each prints nothing when there is nothing to find, including when `docs/domain/` does not exist. They also find records written but not committed yet (`--others`, `--untracked`), so a lookup sees what an earlier lookup in the same task wrote. Git's default path matching lets `*` cross folders, so `docs/domain/*decisions/` covers both the single context and every area. Do not write `**/` there: it misses `docs/domain/decisions/`.

All decisions. Read the newest first: the file name starts with the date, so order by the last part of the path, latest date first.

```sh
git ls-files --cached --others --exclude-standard "docs/domain/*decisions/*.md"
```

Active decisions:

```sh
git grep --untracked -l "^status: active" -- "docs/domain/*decisions/*.md"
```

Shortlist by summary and terms (replace `<word>`):

```sh
git grep --untracked -n -i -E "^(summary|terms):.*<word>" -- "docs/domain/*decisions/*.md"
```

Decisions no person has confirmed yet:

```sh
git grep --untracked -l "^decided-by: agent" -- "docs/domain/*decisions/*.md"
```

The main checkout (the first `worktree` line), and the same searches there:

```sh
git worktree list --porcelain
git -C <main checkout> grep --untracked -l "^status: active" -- "docs/domain/*decisions/*.md"
```

## Steps

Answering a question:

1. If `docs/domain/GLOSSARY-MAP.md` exists, read it and pick the area or areas. Read the glossaries that apply.
2. List the decisions newest first, keep the active ones, and shortlist by `summary` and `terms` (Commands). Do this in the main checkout too when you are in a worktree (rule 16).
3. Open only the shortlisted decisions.
4. If they do not settle it, read the specs in `docs/superpowers/specs/`, then `spikes/stream-json/FINDINGS.md`, then the code. Stop as soon as something settles it.
5. Pick the verdict: `ANSWERED`, `DERIVED` or `ESCALATE` (Terms). A suggestion or a preference is `ESCALATE` (rule 12).
6. For `DERIVED`: write the decision with `decided-by: agent` if it passes the three-part test (rules 7 to 10), or the glossary entry if the answer is what a term means. If it is neither, write nothing: the sources you cite are the record. If the knowledge base is empty, write in the single context (rule 1).
7. Reply as Return says. If you follow this charter yourself rather than as a subagent, you are the caller: tell or ask the user directly.
8. When information is missing, ask (a subagent returns the question). Never guess.

Changing the model, while a term or a decision is being discussed:

1. When a term conflicts with the glossary, say so at once and ask which meaning is meant.
2. When a term is vague or has several meanings, propose one precise term.
3. Test the boundaries with a concrete case: what happens when this, and also that?
4. Check that the code agrees with what is being said. Report a contradiction.
5. When a term is settled, update the glossary right away (rules 5 and 6).
6. When a decision passes the three-part test, record it with `decided-by: user` if a person made it (rules 7 to 10).
7. When information is missing, ask. Never guess.

## Check

No script checks the knowledge base yet. After any write, check each file you wrote or changed against the Rules: file name (rule 8), front matter fields and values (rules 9 and 10), the `supersedes` path exists and that decision now says `superseded` (rule 11), and nothing outside `docs/domain/` changed (rule 17).

## Return

The caller passes in the question, and any area or files it already knows are relevant. A subagent sees only this charter and the request, not the conversation, so the caller includes whatever context the question needs.

The reply:

1. The verdict word, `ANSWERED`, `DERIVED` or `ESCALATE`, alone on the first line.
2. The answer in about 15 lines or fewer, with a file path for every claim and a quote of only the sentence that matters.
3. For `DERIVED`: the records, specs or code it follows from, and the path of the file written, if one was (Steps, answering, step 6). The caller tells the user what was derived and where.
4. For `ESCALATE`: the options, and a recommendation. The caller asks the user. When the user answers, the answer is recorded with `decided-by: user` if it passes the three-part test.
