# Tickets

Work on Sennit itself: bugs, quality-of-life changes, features, and checks still to run. One Markdown file per ticket, committed, so everyone working on Sennit sees the same list.

This is how we track our own work. It is not how Sennit treats the artifacts it makes in other people's projects, which stay local and uncommitted by default (see the overview spec).

## See what's open

```sh
npm run tickets          # open and doing
npm run tickets -- --all # every ticket, closed ones too
```

The script reads each ticket's header. A ticket whose header can't be read is listed with a ⚠ line and the script exits 1, so fix it rather than ignore it.

## Add a ticket

1. Copy `_template.md` to `YYYY-MM-DD-<topic>.md`: today's date and a short kebab-case topic, for example `2026-12-07-interrupt-and-send.md`. No numbers: two branches would both pick the same next one.
2. Fill in the header and the sections. **What happens** (or **Now**), **Why** and **Want** are the core; **Evidence**, **Test first** and **Notes** are optional. Delete the optional ones you don't use.
3. Commit it with the work that found it, or on its own.

Refer to a ticket by its file name. The file never moves or gets renamed, so links keep working.

## Header

| Key | Values |
|-----|--------|
| `title` | One line. |
| `type` | `bug`, `qol` (quality of life), `feature`, or `check` (a check still to run). |
| `status` | `open`, `doing`, `done`, or `dropped`. |
| `found` | The date, and how it was found. |
| `closed` | The date and the commit, added when the status becomes `done` or `dropped`. |

## Change status and close

- Starting work: set `status: doing`.
- Finished: set `status: done` and add `closed: YYYY-MM-DD, <commit>`, naming the commit that fixed it. A commit can't name its own hash, so close the ticket in the next commit, or in the fix commit with its subject line instead of a hash.
- Decided against: set `status: dropped`, add `closed:`, and say why under **Notes**.

Closed tickets stay in the folder; `git log` on the file is its history.
