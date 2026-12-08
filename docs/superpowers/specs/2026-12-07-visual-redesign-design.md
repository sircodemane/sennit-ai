# Visual redesign: design

Status: agreed with the user in the brainstorming session of 2026-12-07. The reference mockups are in `2026-12-07-visual-redesign/` next to this file: `accents-mockup.html` (the whole layout in the three accents, light and dark) and `conversation-mockup.html` (every conversation state below). They load their fonts from Google for convenience; the app itself must not.

## Intent

Sennit works, but it looks like a stock tool: GitHub's palette, the system font at 13px, tight spacing. Opening it feels cold and boring. Before part 2 adds the workflow screens, Sennit gets a visual identity and a small design system that those screens, and layouts B and C, will reuse.

The feeling the user wants is a **cozy, modern tech office**, and they defined cozy precisely: **spacious, not claustrophobic, and not assaulting the eyes with "activity"**. Their model is Gmail: it doesn't feel compact; important things (badges, subject lines) stand out; less important things (preview text) are muted.

Colleagues will use Sennit too, and they have strong opinions on light versus dark mode. **Both modes must be first-class.**

## Goals

- A recognisable look: calm, roomy, mostly grey, with weight and size carrying the hierarchy and colour used only as a signal.
- Light and dark both designed on purpose; neither is the other inverted.
- A user setting for theme (System / Light / Dark) and accent (Lagoon, Iris, Marigold; Lagoon by default).
- A token system and component styles that layouts B and C and the part 2 screens can reuse without rewriting.
- The UI tickets folded in (see "Folded-in tickets").

## Non-goals

- Layouts B and C themselves, and any part 2 screen.
- Custom colours beyond the three curated accents.
- A density setting (compact mode).
- Token counts in the activity line (the ticket listed them as optional; left out to keep the line calm).
- The tickets not listed under "Folded-in tickets", for example `2026-12-06-stop-shows-as-turn-failed.md` and `2026-12-07-skill-text-shown-as-notice.md`.

## Anti-goals

- A busy screen. Animation, colour and borders everywhere would defeat the point.
- A dark mode that is the light mode flipped, or a light mode that is an afterthought.
- A stock look: bootstrap blue, pill shapes on everything, a component kit's default theme.
- Loading fonts or anything else from the internet at runtime. Sennit is a local app and must work offline.
- Colour as the only carrier of meaning. Every status also has a shape or words.

## Constraints

- The stack stays React 19 + Vite + zustand. No native dependencies (see the overview spec).
- Cross-platform: the fonts are bundled, so the look is the same on Windows, macOS and Linux.
- The existing tests (742 passing at the start) keep passing. Tests that find elements by class name (`DecisionCard.test.tsx` uses `pre.raw-input`; `SettingsPage.test.tsx` uses `gate-pattern-hint`; `Conversation.test.tsx` uses the `hljs` classes) switch to roles, text or `data-` attributes where the class name changes.
- The regions keep reading shared state from the store and take no props (`App.tsx`), so layouts B and C can rearrange them later.
- The conversation stays virtualised (`Conversation.tsx`, `@tanstack/react-virtual`).

## Approaches

1. **Reorganised plain CSS.** A tokens file plus one global stylesheet per area, and a few shared React pieces. No new tools, but class names stay global, so areas can quietly override each other, and that risk grows once layouts B and C rearrange the same parts.
2. **The same tokens, with CSS Modules per component.** Everything in 1, but each component's styles are scoped to it. Vite supports CSS Modules with nothing to install. The cost is changing every `className`, which the redesign does anyway. **Picked by the user.**
3. **Tailwind, or a component kit (Radix Themes, shadcn).** Fast to write, and the kits bring accessible parts, but it's a new toolchain and the kits bring their own look that we'd spend effort removing. Dropped.

Three visual directions were mocked first: **A. Open plan** (bright, pill shapes, a colour per status), **B. Strands** (a colour per session, sage neutrals), and **C. Quiet ink** (near-monochrome). The user liked C best but found it "a little too gothic"; liked how A used weight and colour sparingly but not its pills or its "bootstrap default" blue; and found B too busy, with sage not to their taste. The chosen look is C, softened, with one accent used the way A used colour.

## The look

### Principles

1. **Calm by default.** Most of the screen is grey text on white or near-white (light) or blue-grey (dark). Areas are told apart by tone, not borders.
2. **Hierarchy through weight and size.** What needs you is bold; what is merely there is regular weight and muted.
3. **Colour is a signal.** The accent marks the main action, the selected session and chosen options. Pink-red means "needs you" and nothing else. Nothing is coloured for decoration.
4. **Room to breathe.** Generous padding, a readable conversation column, 14px body text.
5. **One thing moves.** The spinner on the activity line is the only animation, and it stops under `prefers-reduced-motion`.

### Colour

Base, shared by every accent:

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FFFFFF` | `#22262D` | conversation |
| `rail` | `#F5F6F8` | `#1C1F25` | session list, inbox, message box, tinted panels |
| `surface` | `#FFFFFF` | `#2A2E36` | cards on a `rail` background |
| `line` | `#E8EAEE` | `#30343C` | the few lines that remain (turn end rule, header) |
| `text` | `#22262E` | `#E8EAEE` | main text, titles |
| `text-2` | `#4B505B` | `#B5BAC4` | secondary text, tool names |
| `muted` | `#646A76` | `#A3A9B5` | previews, paths, times, tool arguments |
| `chip` | `#EEF0F3` | `#30353E` | chips, inline code, quiet buttons |
| `you` | `#F0F2F5` | `#2E333C` | your messages |
| `code` | `#F5F6F8` | `#1C1F25` | code blocks, tool output |
| `need` | `#CC2A63` | `#FF6B9A` | needs you: badges, dots, the bar on an open card, Denied |
| `on-need` | `#FFFFFF` | `#2A0714` | text on `need` |
| `ok` | `#2F7D4F` | `#7DCB98` | Allowed |
| `warn-bg` / `warn` | `#FBF3DF` / `#8A5A00` | `#3A3222` / `#F2C66B` | warning notices, the health strip |
| `idle` | `#7F8591` | `#848A97` | idle and asleep dots |

The mockups used a lighter `muted` (`#8A909C` light, `#868C98` dark). Those fail WCAG AA for small text (about 3.2:1 on white), so `muted` is darkened as above (Claude's call). The look barely changes.

Accents. `accent` fills the main button, the radio dot and one strand of the logo; `on-accent` is text on it; `accent-text` is the accent used as text (Answered, links), darker where the fill is too light to read as text; `sel` is the selected session's background.

| Accent | Mode | `accent` | `on-accent` | `accent-text` | `sel` |
|---|---|---|---|---|---|
| Lagoon (default) | light | `#0A7C9A` | `#FFFFFF` | `#07708C` | `#E0F1F6` |
| | dark | `#5CC6E0` | `#062730` | `#5CC6E0` | `#213F49` |
| Iris | light | `#5B5BD6` | `#FFFFFF` | `#5B5BD6` | `#ECECFB` |
| | dark | `#A5A6FF` | `#17173A` | `#A5A6FF` | `#363859` |
| Marigold | light | `#F0AE32` | `#2E1F00` | `#8A5A00` | `#FCF0D6` |
| | dark | `#F5C25E` | `#2E1F00` | `#F5C25E` | `#463A20` |

Every text/background pair in the app must reach WCAG AA (4.5:1 for normal text, 3:1 for large text and for dots and icons). Check each pair in both modes and all three accents, and adjust a value if it fails.

Contrast check (Task 14), run on tokens.css: 204 pairs (text, text-2, muted on bg, rail, surface, sel, you, code; accent-text on bg, rail, surface, sel; on-accent on accent; on-need on need; need on bg, rail, surface; ok on bg, rail; warn on warn-bg; need and idle dots on rail and sel at 3:1), in light and dark and all three accents. 35 failed; these values changed, keeping each role and feel:

| Token | Was (light / dark) | Now | Why |
|---|---|---|---|
| `muted` | `#6E7480` / `#9096A2` | `#646A76` / `#A3A9B5` | 4.3:1 on `rail` and 4.0:1 on `sel` in light; 3.8:1 on `sel` and 4.3:1 on `you` in dark. Now 4.5:1 or more on every background. |
| `accent-text` (Lagoon, light) | `#0A7C9A` | `#07708C` | 4.45:1 on `rail`, 4.1:1 on `sel`. `accent` (the fill) is unchanged. |
| `need` (light) | `#D6336C` | `#CC2A63` | 4.27:1 as text on `rail`. `on-need` still passes on it. |
| `idle` | `#C5C9D0` / `#4E535D` | `#7F8591` / `#848A97` | 1.4 to 2.1:1 as a dot on `rail` and `sel`; now at least 3:1. Idle dots are a mid grey in both modes. |

Focus ring (final review): the ring needs 3:1 against the background it sits on (WCAG 1.4.11). Marigold light's `accent` (`#F0AE32`) is 1.9:1 on `bg` and 1.8:1 on `rail`, so a `focus` token draws every ring: `accent`, except Marigold light, where it is `accent-text` (`#8A5A00`, 5.9:1 on `bg`, 5.5:1 on `rail`, 5.2:1 on `sel`). The other accents' rings pass on `bg` and `rail` (lowest: Lagoon light, 4.45:1 on `rail`).

A row's action error (rename or delete failed) shows on a `surface` chip: `need` on `sel` is 4.2:1 in the dark accents and 4.43:1 in Lagoon light; on `surface` it is 5.15:1 light and 5.07:1 dark.

Syntax highlighting gets its own muted palette per mode, derived from the tokens (keywords in `text` and bold, strings in `ok`, comments in `muted` italic, titles in `accent-text`). It must not reuse `need`: today keywords borrow the "needs you" red.

### Type

- **Hanken Grotesk** (400, 500, 600, 700) for everything, and **JetBrains Mono** (400, 600) for code, tool names, tool arguments and branch names. Both are OFL-licensed; bundle them from the `@fontsource/hanken-grotesk` and `@fontsource/jetbrains-mono` packages (Claude's call).
- Body 14px with line height 1.55. Conversation title 16.5px, 650 weight. Region headings ("Needs you") 15.5px, 650. Secondary lines 12.5px. Tool rows and code 12–12.5px mono.
- Sentence case everywhere. No all-caps labels (today's `.region-title` and `.notice-level` are uppercase; both go).

### Shape and space

- Corners: session rows 8px, buttons 8px, chips 6px, cards, message bubbles and the message box 12px. **No pills**, except the round number badges.
- No borders between the three regions; they differ by tone (`rail` against `bg`). The open-card bar (3px, `need`) is the one strong line.
- Widths at full size: session list 264px, inbox 316px, the conversation between them with its content in a centred column of at most 660px.
- Spacing on a 4px scale (4, 8, 12, 16, 20, 24, 28).

### Motion

Only the activity-line spinner animates (a 13px ring, `chip` with an `accent` arc, one turn a second). Under `prefers-reduced-motion: reduce` it becomes a static `accent` ring. Opening a tool row or a closed card may expand without animation or with a short height transition; nothing else moves on its own.

### Logo

Three strands braided: two curves crossing over a straight middle line (see the mockups' SVG). One curve in `accent`, the other two in `text-2` at reduced opacity. It sits beside the name "Sennit" at the top of the session list, and becomes the favicon (an SVG favicon in the default Lagoon light colours; it need not follow the setting).

## Theme mechanics

- `web/src/styles/tokens.css` defines the tokens as custom properties. The mode is chosen by `data-theme="light|dark"` on `<html>`; with no `data-theme` (System) a `prefers-color-scheme` media query picks it. The accent is chosen by `data-accent="lagoon|iris|marigold"`. Set `color-scheme` to match so form controls and scrollbars follow.
- `Settings` gains `appearance: { theme: 'system' | 'light' | 'dark'; accent: 'lagoon' | 'iris' | 'marigold' }`, defaulting to System and Lagoon. `validateSettings` fills the default when a stored settings file lacks it. Settings saves it through the existing `POST /api/settings`.
- The page also keeps the last appearance in `localStorage` and applies it in `main.tsx` before the first render, so a reload doesn't flash the wrong mode before the snapshot arrives. The snapshot's value wins when it arrives (Claude's call).
- Global CSS is limited to the tokens, the font faces, a small reset, and styles for markup we don't control (Markdown output and highlight.js classes). Everything else is a CSS Module next to its component.

## The regions

### Session list (left)

- **Top:** the logo and "Sennit".
- **Projects:** the project name in `text-2`, 600 weight, with its full path under it in `muted` at 11.5px (ticket `show-project-path`). The home folder shows as `~`, and a path too long to fit is cut at the start (`…\clients\acme\app`) so the end stays visible; the full path is in a tooltip.
- **Session rows**, Gmail-style, two lines:
  - First line: status dot, title, and a `need` count badge when the session has open decisions. The title is **bold `text`** when the session needs you or has finished unread; otherwise 500 weight in `text-2`.
  - Second line, `muted`, says what the session is doing:

    | State | Dot | Second line |
    |---|---|---|
    | `needs_you` | filled `need` | "Waiting for you: " + the first open decision's short form (e.g. `git push`, or "a question") |
    | `working` | `text-2` ring | "Running " + tool + short argument (e.g. "Running Bash: npm test"), or "Thinking…" between tools |
    | `starting` | `text-2` ring | "Starting…" |
    | `done_unread` | small filled `text` dot | "Finished " + relative time ("4 min ago") |
    | `idle` | filled `idle` | "Idle since " + time (or date if not today) |
    | `asleep` | dashed `idle` ring | "Asleep" |
    | `error` | filled `need` | the error, truncated (today's 60 characters) |

    "Interrupted when Sennit stopped" replaces the second line when `interruptedByShutdown` is set.
  - The selected row has the `sel` background.
  - The `⋯` menu (Rename, Delete) appears on hover, on keyboard focus within the row, and on the selected row, so the list stays quiet (Claude's call). Rename and delete confirmation keep today's behaviour, restyled.
- **New session:** stays per project, as today, as a quiet button under each project's sessions that opens `NewSessionForm`. The mockup showed one "New session" button at the top of the list; it was a placeholder, and a single button would need a project picker the form doesn't have (Claude's call).
- **Bottom:** Add project, Settings and Quit, quiet, in `muted`.

### Conversation (middle)

- **Header:** the title, then chips: the model's display name, the effort level, and the branch of the session's folder when known (ticket `show-effort-level`; the display-name rules in that ticket apply, including "default effort"). The page has no reliable branch today: `ProjectInfo.branch` is read once when the project is added, and a session in a worktree has a different folder. So `SessionSummary` gains `branch`, read with git from the session's own folder when the session starts and again after each turn ends; no chip when it can't be read (Claude's call). The background task count, when non-zero, is a chip too. A session error shows under the title in `need`.
- **Your messages:** right-aligned bubbles in `you`, 12px corners, at most 82% wide.
- **Claude's text:** Markdown, unboxed, in `text`. Single newlines are kept as line breaks (ticket `single-newlines-drawn-as-spaces`). Inline code in `chip` with 5px corners; code blocks in `code` with 8px corners.
- **Thinking:** a collapsed "Thinking" row in `muted`; open, the text in `muted`.
- **Tool rows:** consecutive top-level tool calls share a quiet left rule (2px, `chip`). Each row: a disclosure arrow, the tool name in mono 600 `text-2`, the short argument in mono `muted`, truncated, and on the right a short result in `muted` ("31 passed", "6 matches", "+14 −3", "done in 14s"), when one can be derived (the builder decides which tools get one; a missing result is fine). A failed result shows in `need`. An open row's name and argument turn `text`, and the output appears under it in a `code` block. An `Agent` row nests its subagent's rows under a second rule, with the subagent's summary after them in `text-2`.
- **Open decision, inline:** the same card as in the inbox, without the session header, on a `rail` panel with the 3px `need` bar on the left. It keeps every way of answering it has today (question options, multi-select, "Other", plans, the deny note); nothing is answerable only in the inbox (Claude's call). For a permission or gate request, the mockup's one-row layout applies: the command in bold, the buttons on the right, with the deny note opening below when needed. Questions and plans use the fuller stacked layout of the inbox card.
- **Closed decision** (ticket `closed-card-does-not-say-decision`): one line, "✓ Allowed" in `ok`, "✕ Denied" in `need`, "✓ Answered" in `accent-text`, or "Withdrawn" in `muted`, followed by the tool's short argument in mono, or the question and the chosen answer. "with your note" follows a denial that had one. The line opens to a `rail` panel with the tool and its arguments, your note in a quoted block, or every question with its answer. A decision logged before this change has no outcome and reads "Closed".
- **Notices:** a `warn-bg` panel with the level in bold sentence case ("Warning", "Info") and the text. Error notices use `need` for the level.
- **Turn end:** a thin `line` rule with "Finished in 2m 08s" centred in `muted` 12px. A failed turn reads "Turn failed: …" in `need` in the same place.
- **Cancelled message** (ticket `cancelled-message-looks-sent`): no fill, a 1px `line` outline, the text struck through in `muted`, and "Cancelled, never sent" under it. This applies only to a message that never reached `started`. A message that ran and was later marked cancelled by an interrupt (the catch in the ticket) looks like a normal sent message.
- **Activity line** (ticket `turn-activity-indicator`): while the session's Claude state is running or waiting, one line sits at the bottom of the conversation, after the last item. Spinner, then "Thinking…", "Running Bash `npm test`" (tool name, then the short argument in mono `muted`), or "Waiting for you" (no spinner) while a decision is open; then the turn's elapsed time (`0:42`, `1:12`, `1:02:03`) in tabular figures, updating each second. It is not shown when the session is idle, even with background tasks.
- **Up next** (ticket `queued-messages-not-distinct`): queued messages leave the timeline flow and wait below the activity line under a small "Up next" label, right-aligned, each with a dashed outline and a quiet Cancel button. When one starts, it moves into the timeline as a normal message. The queued chips above the message box (`QueuedChips` in `Composer.tsx`) go: Up next replaces them.
- **Message box:** pinned to the bottom of the conversation in every state, including loading and an empty session (ticket `message-box-starts-at-top`). A `rail`-filled box with 12px corners, no border, the placeholder "Message Claude", and the accent Send button with today's send-mode menu.
- **Jump to latest:** a quiet `surface` button with the accent text, bottom right of the timeline, as today.
- **Empty states:** no session selected: "Pick a session on the left, or start a new one." in the middle. A session with no messages: "Nothing here yet" in `text` and "Send a message to start this session." in `muted`, centred, with the message box at the bottom. Loading: "Loading…" centred, with the message box at the bottom.

### Inbox (right)

- Heading "Needs you" with a `need` count badge when there are any. Empty: "Nothing needs you right now." in `muted`.
- Each open decision is a `surface` card on the `rail` background, 12px corners, no border: the session's title in `text-2` 600 and the age on the right, both 12.5px; the kind as a bold line ("Ask before git push", the question, "Allow Bash?"); the command or input in a `code` block; then the buttons. The main action (Allow, Send answer) is the accent button; the others are quiet `chip` buttons. Every decision kind (permission with "always allow", gate, question with options, multi-select and "Other", plan, other) keeps its current behaviour, restyled. The deny note box is a normal text field.
- "Already answered elsewhere" and errors keep their current behaviour, in `muted` and `need`.

### Settings

- Same page as today, laid out as a single readable column (at most about 680px) with sentence-case section headings and the same spacing as the rest of the app. Inline styles and hard-coded colours (`#b45309`, `#8250df`, the px values in `.settings-page`) are replaced with tokens.
- A new **Appearance** section, first: Theme (System, Light, Dark) and Accent (Lagoon, Iris, Marigold, each with a colour swatch), as segmented choices that apply **and save** immediately, like a light switch, rather than waiting for the page's Save button (Claude's call). Today the page edits a local draft that Save sends whole to `POST /api/settings`, so appearance stays out of that draft: a choice sends its own update built from the server's current settings, never from the draft, so unsaved gate edits don't go with it. The page must not treat its own appearance change as a change made elsewhere: with unsaved edits open, it must not raise the "changed elsewhere" warning. The builder may add a narrower endpoint for appearance instead, if that is simpler.

### Other surfaces

- **Forms** (New session, Add project, rename): labels in `text-2` above fields; fields with a `surface` fill, a 1px `line` border and 8px corners; the submit button in the accent.
- **Health strip:** a `warn-bg` bar across the top, with the message and a quiet "Check again" button.
- **Reconnecting bar:** a slim `warn-bg` bar.
- **Page messages** ("Sennit has stopped.", "Sennit restarted…", "Open Sennit from the link…"): centred on `bg`, with the logo above, in `text`.
- **Focus:** every interactive element shows a 2px `focus` outline (the accent; `accent-text` in Marigold light, see Colour contrast), 2px offset, on keyboard focus (`:focus-visible`).
- **Narrow windows:** keep today's behaviour (the inbox drops under the conversation below 860px), with the new spacing scaled down where it would crush the content.

## Folded-in tickets

The redesign takes on these tickets; each is closed as done when its part lands.

| Ticket | What it needs beyond styling |
|---|---|
| `2026-12-07-turn-activity-indicator.md` | Client: derive the current activity and the turn's start time from the session's events (a `tool.call` without a result, `state`, open decisions; the start is the envelope time of the event that began the turn). Server: `SessionSummary` gains the current activity (tool name and short argument, or thinking) so the session list's second line can show it for sessions whose events aren't loaded. |
| `2026-12-07-closed-card-does-not-say-decision.md` | Server: `decision.closed` gains the outcome (allow or deny with the note, or the answers) and is logged with it. Client: the timeline keeps the decision's tool name and input from `decision.open`. Old logs fall back to "Closed". |
| `2026-12-07-queued-messages-not-distinct.md` and `2026-12-07-cancelled-message-looks-sent.md` | Client only: `Item.tsx` uses the `queue` state the timeline already tracks; Up next replaces `QueuedChips`. |
| `2026-12-07-show-effort-level.md` | Client only, as the ticket describes. |
| `2026-12-07-message-box-starts-at-top.md` | Client only. |
| `2026-12-07-show-project-path.md` | Taken whole, as the ticket's own proposal describes (Claude's call): the path under the name in the session list with the home folder as `~` and cut at the start; the path after the name in the Settings project picker and in "Rules for …"; the path as a tooltip on the decision card header. Server: the snapshot sends the home folder once, so the page can shorten paths itself. |
| `2026-12-07-single-newlines-drawn-as-spaces.md` | Client: keep single newlines as breaks in Markdown, for example with `remark-breaks`. |

"Finished in 2m 08s" needs the turn's duration: `turn.done` gains `durationMs` from the CLI's `result` frame (`duration_ms`). For turns logged before the change, use the envelope times, or leave the time out (Claude's call).

## Testing

- The existing tests keep passing, adjusted only where they found elements by class name.
- New behaviour gets tests first, at the level the tickets describe: the session list's second line for each state; closed decision lines for allowed, denied with a note, answered and an old log; a cancelled message that never started versus one that did; Up next; the activity line's text for each state and its absence when idle; the header chips; the message box present while loading and when empty; the appearance setting's default, validation and `data-` attributes.
- Visual checks are manual: run Sennit and look at every surface in light and dark, in each accent, at full width and below 860px, with keyboard focus and with reduced motion. Add these to `docs/manual-checks.md`.

## Left to the builder

- The order of the work and how to split it into commits.
- How each component's CSS Module is organised, and which small shared pieces (button, badge, chip, status dot, card) become components.
- Which tools get a short result on their row, and its wording.
- The short form of a decision for the session list ("git push", "a question").
- Exact spacing values within the 4px scale, provided the result stays as roomy as the mockups.
- How a path is cut at the start (the ticket suggests shortening in code rather than the CSS `direction: rtl` trick).
- Adjusting any colour value that fails the contrast check, keeping its role and feel.
