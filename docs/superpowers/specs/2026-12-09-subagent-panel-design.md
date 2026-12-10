# Subagent panel and folded tool calls: design

Ticket: `docs/tickets/2026-12-08-subagent-work-floods-the-chat.md`. Shaped with the user on 2026-12-09, using mockups (`.superpowers/brainstorm/62840-1796867635/content/`, not committed).

## Intent

When Claude works with subagents, or makes long runs of tool calls, the conversation fills up with rows. What Claude says to you gets lost. The conversation should read as Claude's replies, decisions and outcomes first. The detail of how it got there should be one click away.

On a wide (16:9) screen there is plenty of unused space beside the chat column. The user wants that space used for subagent work, so it leaves the conversation without being hidden.

## Goals

- A session's subagents show in a **side panel** to the right of the chat on wide screens. The conversation keeps **one line per subagent**.
- The main session's **back-to-back tool calls fold** into one summary row ("Read 4 files, searched 2 times") that opens on click.
- **No jumping.** Agents starting, running and finishing must not move the chat column, reorder lists, or resize rows. (User: "careful about too much DOM shuffling when agents are spawning and despawning.")
- Anything that needs you stays visible: approval cards and failed calls are never folded away.

## Non-goals

- The feature screen gets no panel. Its right column is the Tasks panel; there, agent rows open in place (user's pick, 2026-12-09). Revisit when part 2's workflow view decides how much of each role's work shows.
- No server or event-format changes beyond one: `Decision` gains an optional `toolUseId` (see "Things that must stay visible"). Everything else is derived from the timeline the page already builds.
- The background-task badge ticket (`2026-12-08-see-background-tasks.md`) is separate. The panel may host it later.

## Anti-goals

- The chat column shifting when the first subagent starts, or when the last one finishes.
- A list entry moving because another one started or finished.
- An approval card raised inside a subagent ending up only in the panel.

## Approaches considered

The chat's scroll area spans the whole middle column today, with its scrollbar at the far right, where a panel would sit.

1. **Reserve a right-hand track on wide screens (chosen).** The session view becomes a grid: the chat (header, timeline, composer), then a fixed panel track of about 300px. On wide screens the track is always reserved; it is empty until a subagent exists. The column's position depends only on window width.
2. Lay the panel over the empty space and leave the chat alone. The column stays centred, but the panel covers the scrollbar and the scroll area's edge.
3. A new app-level column between the chat and the inbox. This changes the shell for every screen to serve one.

The user picked 1, and likes the chat sitting a little to the left. They would also like it a little wider.

## Design

### Layout (session view, wide)

- At widths with room for it, the session view (the `Conversation` used from `App.tsx`) is a two-track grid: `chat | panel`. The panel track is a fixed width, about 300px; tune it in the browser.
- The track is always reserved at those widths. **Before any subagent exists, the track shows nothing** (no "No subagents" placeholder). This is my call, from the mockup the user approved; the column doesn't move either way.
- The chat's header, timeline and composer stay aligned to one column inside the chat track. In wide mode that column may be wider than today's `--column-max: 660px`, at the user's request. My call is about 760px, to be tuned in the browser check. This applies to the session view's wide mode only.
- The wide/narrow cutoff is measured on the session view's own width (a container query for the CSS, plus a size observer for the behaviour that depends on mode). It is about 1600px of window width at today's rail and inbox widths; the exact number comes from the browser check.

### What counts as a subagent

- An action named `Agent` (or the older `Task`) is a subagent. Its calls, thoughts and replies are the items `buildTimeline` already nests under it via `parentToolUseId`.
- A subagent's status comes from its result and any `task` events (running, done, failed), as `actionResultLabel` does today. (My calls, settled after the builder check:)
  - When `task` events exist for the agent, the task status wins over the tool result. A background agent (`run_in_background`) gets a result right away while it keeps working.
  - An agent with no result and no final task status counts as **stopped** once its turn ends (`turn.done`) or the session exits. The exception is an agent with live `task` events, which run across turns and end only on a final task status or when the session exits. A stopped agent dims like a done one. It never keeps a live dot, so it can't hold the panel's "follow the newest running agent" rule.
- A subagent can contain subagents. In the panel they show inside that agent's items, not as separate list entries.

### Agent row (in the conversation)

- **Fixed height, one line**, in every state: status dot (live) or dimmed (done), the description, then the latest call as "now: Read server/store/projects.ts" while running (or "done" / "failed"), then the call count. Text is clipped, never wrapped, so the row never changes height while the agent works.
- **Wide mode:** clicking the row selects that agent in the panel; the row shows it is selected. Nothing opens in the conversation.
- **Narrow mode and the feature screen:** clicking the row opens the agent's items below it, in place (today's nesting, but closed by default). Its own tool calls inside are folded into runs too.
- The task's summary (`item.task.summary`), shown today under the action, becomes part of what the panel or the opened row shows. It no longer sits permanently in the conversation.

### Panel

- Heading "Subagents". Below it, one entry per subagent in the session, **in the order they started; never reordered, never removed.** A finished agent dims where it is. Same fixed-height line rules as the agent row.
- Below the list: the selected agent's items (calls, thoughts, replies, summary), using the existing `Item` / `ActionRow` rendering, with the same folding as the conversation (my call, after the builder check): the agent's back-to-back calls fold into runs, and a nested subagent shows as a closed one-line agent row that opens in place. Otherwise a 40-call agent would move the flood into the panel. So `ActionRow` no longer always expands its children: an agent's children open on click, everywhere. New items are added at the bottom. If you are at the bottom, it follows; if you have scrolled up, it stays put. The panel scrolls on its own, separate from the chat.
- **Selection:** until you click an agent (in the panel or the conversation), the panel follows the newest running agent, falling back to the newest agent. Once you click, it stays on your pick until you click another. Switching sessions resets this.
- The panel covers the whole session, not just the current turn.

### Folding runs of main-session calls

- Back-to-back top-level actions with nothing between them (no reply, thought, user message, decision card or turn end) fold into one row: "Read 4 files, searched 2 times, ran 1 command". It is closed by default; clicking opens the individual rows in place.
- A run of one stays a normal row.
- **A failed call is never folded.** It ends the run and shows as its own row. (A run with a failure in the middle becomes run, failed row, run.)
- Agent rows are not folded into runs; they always show as their own line.
- While the run is the last item and a call in it is still running, the folded row shows the latest call ("now: …") on the same single line, so it doesn't change height.
- Folding is a pure step on the timeline, like the existing `foldThoughts`, so it is testable without a DOM.

### Things that must stay visible

- Approval and question cards: already placed at the top level by `buildTimeline` (they never nest). When raised by a subagent, the card says which one, e.g. "(Review task 3)".
  - How (user's pick, 2026-12-09): the server already has the asking call's `tool_use_id` when it opens a decision (`server/claude/connection.ts`, `openPermission`). It now passes it along as an optional `Decision.toolUseId`.
  - The page finds that tool call in the timeline and walks its parents to the nearest agent, so the label is exact, with no guessing from the tool name or input.
  - With no `toolUseId` (older decisions), or a call that isn't inside an agent, the card shows as today.
- Failed calls: their own row (above). A subagent that failed shows "failed" on its row and panel entry.

### Stability rules (the user's main worry)

- The chat column's position and width depend only on the view's width.
- Agent rows and folded rows are a fixed height, single line, in every state.
- Lists only grow at the bottom; entries are never reordered or removed.
- The panel never changes which agent it shows once you've picked one.
- The timeline is virtualised (`@tanstack/react-virtual`): rows opened in place change height, as today's expandable rows do. The virtualiser already measures this.

## Tests

- Unit: the run-folding function (runs, a single call, a failure splitting a run, agent rows not folded, run summary text), subagent listing (order, nesting, status), and the selection rule (follow newest running until picked).
- Component (jsdom): agent row in both modes, panel list and selection, run row open and close, failed call outside the fold, decision card still at top level.
- **Browser check** (headless Edge, scratch `SENNIT_HOME`; jsdom can't see layout): wide screenshot with two agents, wide with none (column in the same place), narrow fallback, the feature screen. Tune the panel width, column width and cutoff here.

## Left to the builder

- Component and file names. Whether the subagent list is computed in `timeline.ts` or a sibling module.
- Exact summary wording for run rows (verbs per tool), as long as it is short and plain.
- Styling within the existing tokens.
