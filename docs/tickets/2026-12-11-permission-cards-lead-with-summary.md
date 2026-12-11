---
title: Permission and gate cards lead with Claude's description and keep the command short until you ask for it
type: qol
status: done
found: 2026-12-11, the user: in the needs-you inbox a single command can take up the whole height of the screen and more
closed: 2026-12-11, both layouts lead with "Claude says <description>", cut the command to two lines (one inline) behind one "Show full command" expander, and put Deny and "Add a note" on the button row
---

## Now

A permission or gate card for a shell command (`Body`, `web/src/components/DecisionCard.tsx:244-297`):

- **Never shows Claude's own description.** Claude's Bash tool sends a one-line `description` with most commands, in `decision.input`. The card shows it only inside **Show full input**, as part of the JSON.
- **In the inbox (stacked layout) shows the whole command.** `actionSummary` (`shared/tools.ts:80-88`) collapses the whitespace but doesn't shorten it, and the `.code` block wraps it over as many lines as it needs (`white-space: pre-wrap`, `DecisionCard.module.css`). A heredoc or a long pipeline fills the screen before you press anything, and **Show full input** then shows the same command a second time.
- **In the inbox, uses a row for each part:** the heading ("Ask before …" / "Allow …?"), the command, the reason, the gate line, Show full input, the buttons, and then the note field with Deny on its own row. That's at least six rows, 10px apart.
- **Inline (compact layout) is closer:** tool, command cut off with an ellipsis, buttons on one row. But it doesn't show the description either, and a long "Always allow (…)" label wraps the buttons onto a second row.

## Want

The same rules for both layouts:

- **Lead with the description.** When the input has a non-empty `description`, it's the card's headline, labelled as Claude's own words, since it's the asking agent describing its own command and not a check. When there isn't one, the card leads with the command, as now.
- **The command is always on the card, but short.** It's shown below the description, limited to about two lines (inline: one line, as now), with its full text a click away. Shortening it must never hide that there's more: the cut is visible (an ellipsis or fade, plus "Show full command" or the line count).
- **Showing the full command doesn't repeat it.** One expander shows the command verbatim, line breaks and all, and then any other input fields. No second copy.
- **Compact inbox card:** Deny and "Add a note" sit on the button row, as inline does, and the note field opens below on request. The heading is dropped where it only repeats the gate line.
- Unchanged: the reason, the gate line and the unclear-gate wording (`unclearGate`) still show; non-shell tools (Edit, Write, MCP) keep their path or first argument as the summary; question and plan cards are not touched.

## Test first

In `web/src/components/DecisionCard.test.tsx`:

- A Bash card whose input has `description: 'Run the web tests'` shows that text as its headline in both layouts, labelled as Claude's.
- A Bash card with a 40-line command shows at most two lines of it (one inline) until you press the expander; afterwards it shows the whole command exactly once.
- With no `description`, the command leads.
- The stacked card has Deny on the same row as Allow once, and no note field until "Add a note" is pressed.

Check in a browser (headless Edge, scratch `SENNIT_HOME`): an inbox with a long heredoc command and a short one, at 1280 and at a narrow width.

## Notes

- The independent summary from a separate Claude session stays in `2026-12-10-plain-words-command-summary-on-cards.md`. When that's built it sits next to this description, labelled separately; this ticket is the free part.
- `description` is text the agent wrote, so render it as plain text, not Markdown, and don't let it push the command off the card.
