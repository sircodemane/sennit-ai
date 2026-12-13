# Glossary Map

## Contexts

- [Agent connection](./agent-connection/GLOSSARY.md): How Sennit talks to Claude Code through headless sessions, the control protocol and normalized events.
- [Sessions](./sessions/GLOSSARY.md): A session and its life: states, resume, interrupting, the inbox, notices, background tasks and subagents.
- [Gates](./gates/GLOSSARY.md): Gates as per-person settings enforced in code, including tool gates, rules and workflow gates.
- [Workflow](./workflow/GLOSSARY.md): Features, tasks, clones and the stages Sennit runs from requirements to a finished change.
- [Store](./store/GLOSSARY.md): What Sennit keeps and where: the local store, projects, settings and artifacts kept outside users' repos.
- [Interface](./interface/GLOSSARY.md): What the user sees and does, the layout and its regions, and the architecture behind them.
- [Look](./look/GLOSSARY.md): Visual style: themes, accent, tokens, spacing, typography and how regions are drawn.

Product-wide decisions: [`decisions/`](./decisions/), for rules that cross every area.

## Relationships

- **Agent connection → Sessions**: a session's state follows the events the agent-connection layer normalizes from Claude Code, and nothing above that layer sees a raw Claude message (`agent-connection/decisions/2026-12-06-one-agent-connection-layer.md`; `sessions/decisions/2026-12-06-the-status-dot-follows-claudes-state.md`).
- **Gates → Agent connection**: gates are enforced in a hook Claude Code calls before every tool call, over the connection to the agent, and a failed hook blocks the call (`agent-connection/decisions/2026-12-06-gates-live-in-the-gate-hook.md`, `agent-connection/decisions/2026-12-06-a-failing-gate-hook-blocks-the-call.md`).
- **Workflow → Sessions**: the runner starts a fresh workflow session for each role and round, and stops and shows the person instead of resuming one after a failure (`workflow/decisions/2026-12-06-sennit-runs-the-workflow-not-a-lead-agent.md`, `workflow/decisions/2026-12-08-sennit-never-carries-on-by-itself-after-a-stop.md`).
- **Workflow → Store**: features, tasks and their artifacts are kept in the local store, outside the user's repos, and each feature works in its own clone (`store/decisions/2026-12-08-everything-lives-in-one-database.md`, `decisions/2026-12-06-artifacts-stay-out-of-users-repos.md`, `workflow/decisions/2026-12-08-a-feature-works-in-its-own-clone.md`).
- **Workflow → Gates**: each automatic step of the workflow (task review and plan review) is a gate the person sets, not a prompt rule (`gates/decisions/2026-12-08-task-review-has-four-options.md`, `decisions/2026-12-05-every-automatic-action-is-a-per-person-gate.md`).
- **Workflow → Interface**: feature cards share Needs you with decision cards, in urgency order (`interface/decisions/2026-12-08-feature-cards-share-needs-you-in-urgency-order.md`).
- **Interface → Sessions**: the interface draws a session's state as the status dot and its open decisions as cards (`interface/decisions/2026-12-06-one-card-for-every-decision.md`), reads sessions only through one shared state, and answering a card never changes the session on screen (`interface/decisions/2026-12-06-every-layout-reads-one-shared-state.md`, `interface/decisions/2026-12-06-answering-never-switches-the-conversation.md`).
- **Look → Interface**: the look is drawn onto the interface's regions from one shared set of design tokens, and the Needs you colour marks what waits on the person (`look/decisions/2026-12-07-one-token-set-and-per-component-styles.md`, `look/decisions/2026-12-07-the-needs-you-colour-means-needs-you-only.md`).
- **Store → Sessions**: every conversation event is kept in the one database, and a session's conversation is always read from its log (`store/decisions/2026-12-08-everything-lives-in-one-database.md`, `sessions/decisions/2026-12-06-idle-sessions-sleep-and-wake-on-the-next-message.md`).
