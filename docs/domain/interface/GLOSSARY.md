# Interface

What the person sees and does: the layout and its regions, the Needs you place on screen, cards, panels and trays, and the architecture that lets regions be rearranged. How a session's state is decided belongs to sessions, how a decision arrives belongs to agent-connection, and how things are drawn (themes, colour, type, spacing) belongs to look.

## Layout

**Layout A**: The first and only layout so far, called "Focus + inbox": the session list on the left, one conversation in the middle and Needs you on the right.
_Avoid_: main layout, default layout

**Region**: One of the independent parts a layout arranges: the session list, the conversation and Needs you. A region reads the shared state itself and assumes nothing about where the others are.
_Avoid_: pane, column, widget

**Change layout**: The planned setting, not built yet, that will let a person pick another arrangement of the same regions: layout B (tiled conversations) or layout C (a workflow board with stages as columns and a conversation drawer).
_Avoid_: layout switcher, view mode

**Shared state**: The one copy of what the page knows (sessions, decisions, features, settings) that every region reads, kept up to date by the server's live updates and nothing else.
_Avoid_: client store, global state

**Session list**: The left region: projects with their sessions and features, each with a status dot and a line saying what it is doing, then Add project, Settings and Quit.
_Avoid_: stream list, sidebar, rail

**Conversation**: The middle region: one session's timeline, its message box and, while there is something to show, the activity line, Up next and the task tray.
_Avoid_: chat, middle pane

**Feature screen**: What the middle region shows when a feature is selected instead of a session: the feature's own conversation beside the task panel.
_Avoid_: feature page

**Task panel**: The right-hand panel of the feature screen, listing the feature's tasks, their state, review and connections to other features. It is not the subagent panel.
_Avoid_: tasks tab

## Needs you

**Needs you (region)**: The right region, headed "Needs you" with a count, that shows the inbox and the cards for features waiting on the person. It is not the session state or the task state of the same name (see Needs you in sessions and Needs you (task) in workflow).
_Avoid_: inbox pane, notifications

**Decision card**: The one card that shows an open decision, in Needs you and in the conversation, with every way of answering it. A decision's kind (permission, gate ask, question, plan, other) changes what the card shows, not which card it is.
_Avoid_: prompt, popup, approval card

**Inline decision**: The decision card as it appears in the conversation at the point the decision arrived. It carries no session header, and answering it or its copy in Needs you closes both.
_Avoid_: embedded card

**Closed decision**: The one-line record a decision card leaves in the conversation once answered, withdrawn or answered elsewhere, saying how it ended: allowed, denied, answered or withdrawn.
_Avoid_: resolved card, history card

**Feature card**: A card in Needs you for a feature that waits on the person: a plan or task to review, a task that needs you, a question from a workflow session, a task ready to start or a push to confirm. It is not a decision card.
_Avoid_: attention card

**Needs you tab**: The narrow strip Needs you shrinks to while the subagent panel has its place. It shows the count of what waits and brings Needs you back when clicked.
_Avoid_: collapsed inbox

**Tab title count**: The number of things waiting on the person in front of the page's title, as in "(3) Sennit".
_Avoid_: badge, unread count

**Desktop notification**: An optional browser notification for a decision that opens while the page is not in view. It is off until the person turns it on in Settings.
_Avoid_: push notification, alert

## The conversation

**Timeline**: The ordered items of one conversation: messages, Claude's text, thinking, action rows, runs, agent rows, decision cards, notices and turn ends. It is built from the session's event log.
_Avoid_: transcript, feed

**Action row**: One tool call as one row that opens to show its input and result. A failed call is marked.
_Avoid_: tool row, step

**Run**: A stretch of back-to-back tool calls with nothing between them, folded into one summary row such as "Read 4 files, searched 2 times". A failed call ends a run and is never inside one.
_Avoid_: group, batch

**Agent row**: The one fixed-height line a subagent has in the conversation: status, description, its latest call while it runs, and its call count.
_Avoid_: subagent row

**Message box**: The text field pinned to the bottom of the conversation, where the person writes, sends, interrupts and stops.
_Avoid_: composer, input

**Activity line**: The line at the bottom of the conversation while Claude is running or waiting, saying what it is doing and for how long. It is not shown when the session is idle, even with background tasks.
_Avoid_: spinner, progress bar

**Up next**: The place below the activity line where queued messages wait, each with a Cancel, until they start and join the timeline.
_Avoid_: queue, outbox

## Panels

**Subagent panel**: The panel listing a session's subagents in the order they started, with the selected agent's work below. The conversation keeps one line per subagent; the detail lives here.
_Avoid_: agents tab, side panel

**Panel mode**: Where a subagent's work shows, which depends on the window's width: beside the chat with Needs you kept, beside the chat in Needs you's place, or inline in the chat, opened in place.
_Avoid_: panel layout

**Task tray**: The tray just above the message box that lists the session's background tasks: running ones with a stop action, watchers on their own line and finished ones folded away.
_Avoid_: task bar, background strip, header chip

## Live plugins

**Live plugin**: A tool the person builds with an agent and keeps: the HTML, CSS and JavaScript that make it work, kept apart from whatever data it shows. A diff viewer or a flowchart view is a live plugin; the diff or the chart it is showing is its data.
_Avoid_: plugin, extension, widget, custom view, visual aid
