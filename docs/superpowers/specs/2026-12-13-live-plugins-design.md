# Live plugins: design

Date: 2026-12-13. Status: draft for approval.

## Intent

A person can start a session, ask the agent to build them a tool, and keep that tool: open it whenever they need it, on any project, and have the agent change it later. These tools are **live plugins**. The feature is the ability to build and use them, not any one plugin. A diff viewer with conflict buttons and a flowchart view that draws Mermaid, Graphviz or LikeC4 are examples.

The inspiration is editors that grow their own tools on request (getbb.app), and the superpowers visual companion, which shows mockups but only supports "pick one of these". Live plugins are open-ended: anything the person can describe, displayed or interactive.

Why now: the person uses Sennit as their main screen every day, and the coming workflow remodel will be designed by stepping through a flowchart with the agent. That flowchart will be one of the first real plugins, but it is a user of this feature, not its design driver. Live plugins are a product feature for everyone who runs Sennit.

## Terms

- **Live plugin**: a tool the person builds with an agent and keeps. It is the HTML, CSS and JavaScript that make it work, kept apart from whatever data it shows (`docs/domain/interface/GLOSSARY.md`).
- **Ability**: one kind of thing a plugin may ask Sennit to do for it, such as reading a project file. Each is a gate (below).
- **Version**: one saved state of a plugin's files and manifest. The plugin runs its current version.
- **Work folder**: where the agent edits a plugin while building it, before saving a version.
- **Bridge**: the message channel between the plugin's frame and the Sennit page, which relays ability requests to the server.

## Goals

1. A person can ask any session's agent to build a new plugin and watch it take shape beside the conversation, reloading as the agent edits.
2. A saved plugin can be opened again at any time, on any of the person's projects, with or without a session.
3. Plugins can be display-only or interactive, and do their own work through abilities, the same way every time.
4. A plugin and a session can talk: the agent pushes data to the plugin (the flowchart redraws as you talk), and the plugin sends the agent messages (your edits reach it).
5. Every ability is a gate the person sets per plugin, enforced by Sennit's server.
6. Changing a plugin later goes through the agent, and every save keeps the previous version for rollback.

## Non-goals

- Sharing, exporting, publishing or a marketplace. Plugins are tools a person builds for themselves.
- Plugins that reach the internet. Plugins bundle the libraries they use. Internet access may become an ability later.
- More than one plugin open at a time, and plugins inside workflow (feature) sessions. Both may come later.
- Plugins that change Sennit's own interface (themes, panels, new regions). A plugin lives in its view.
- An ability to read Sennit's own data (sessions, features). It was considered; the MVP plugins don't need it, since a diff comes from `git` through a command. It's a later ability. (Designer's call.)

## Anti-goals

The feature has failed, even if it works, if:

- A plugin can reach the Sennit page: read its token, answer a decision card, or change the dashboard.
- A plugin can do anything its gates don't allow, or anything it didn't declare.
- A plugin can give itself a new power without the person seeing it.
- Opening, resizing or using a plugin can hide what waits on the person.
- The agent can move the person's conversation or open a plugin by itself.
- Plugin files or data end up in the person's repo.

## Constraints

From recorded decisions:

- Plugins act themselves, through abilities (`docs/domain/interface/decisions/2026-12-13-live-plugins-act-themselves.md`).
- Each ability is a per-plugin gate with allow, ask or block; an ask is a decision card (`docs/domain/gates/decisions/2026-12-13-each-plugin-ability-is-a-gate.md`).
- Plugins run in a sandboxed frame with a bridge, are edited in a work folder and saved as versions in the database (`docs/domain/interface/decisions/2026-12-13-live-plugins-run-in-a-sandboxed-frame.md`).
- Every automatic action is a per-person gate enforced in code (`docs/domain/decisions/2026-12-05-every-automatic-action-is-a-per-person-gate.md`).
- Everything Sennit keeps lives in one database (`docs/domain/store/decisions/2026-12-08-everything-lives-in-one-database.md`), and the local store is one dot folder (`docs/domain/store/decisions/2026-12-06-the-local-store-is-one-dot-folder-everywhere.md`). Artifacts stay out of users' repos (`docs/domain/decisions/2026-12-06-artifacts-stay-out-of-users-repos.md`).
- What needs the person is never folded away (`docs/domain/interface/decisions/2026-12-09-what-needs-you-is-never-folded-away.md`). The conversation never moves for agents (`docs/domain/interface/decisions/2026-12-09-the-conversation-never-moves-for-agents.md`).
- Every layout reads one shared state (`docs/domain/interface/decisions/2026-12-06-every-layout-reads-one-shared-state.md`).

From the code:

- The server accepts a request only with Host pinned to `localhost:<port>` or `127.0.0.1:<port>`, an allowed Origin when one is sent, and the token in the `x-sennit-token` header, never in a URL (`server/http/security.ts`). A frame's own page load cannot carry that header, and a sandboxed frame's requests carry `Origin: null`. The frame cannot call the server directly; everything goes through the bridge.
- Sennit already hosts an MCP server, `sennit`, that Claude calls as `mcp__sennit__<name>` (`server/claude/connection.ts`). Today only workflow sessions get it (`server/sessions/manager.ts`, `WorkflowLaunch.tools`). Plugin tools need it in plain sessions too.
- Remote use goes over one SSH tunnel on a matching port. Nothing may need a second address.
- Cross-platform: Windows, macOS and Linux equally.

## Approaches considered

**A. Sandboxed frame on the same address, work folder saved into versions. Picked.** Each plugin runs in an `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, so the browser gives it an opaque origin: it cannot read the Sennit page, its storage or its token. A small bridge library in the frame posts requests to the page, which relays them to the server, which checks gates. The agent edits a work folder with its normal tools, the frame reloads on change, and a `save_plugin` call stores the folder as a version. Cost: the bridge is new code to build and test.

**B. Plugins on a second address.** Plugins are separated by origin, not by sandbox, and call the server with their own token. The relay is simpler, but remote use needs a second tunnel and the pinned Host check has to change. Rejected for that.

**C. A plugins folder is the plugin, no versions.** The simplest editing, but there is no save moment to catch a new version or a newly declared ability, which weakens the gates, and it breaks the one-database rule. Rejected.

The person picked A on 2026-12-13.

## Design

### A plugin

A plugin is a set of files plus a manifest, stored per version in the database:

- `index.html`, the entry, and any other files it needs (scripts, styles, bundled libraries such as Mermaid). Text and binary files both.
- A manifest: name, one-line description, the abilities it declares, and the commands it declares (below).

Plugins belong to the person, not to a project. A plugin opened "on" a project works on that project: its project files, its commands' working folder and its plugin data are that project's.

Limits (designer's call, builder may tune): 20 MB per version in total, 5 MB per file, 500 files.

### Abilities and their gates

| Ability                     | What it allows                                                                                                    | Default gate |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------ |
| Read project files          | Read a file or list a folder inside the project the plugin is open on.                                           | allow        |
| Write project files         | Create, change or delete a file inside that project.                                                               | ask          |
| Plugin data                 | Read and write the plugin's own saved data for that project, kept in Sennit's database.                          | allow        |
| Run a declared command      | Run one of the commands named in the manifest, in the project folder.                                              | ask          |
| Talk to its session         | Send a message to the session the plugin is open beside, and receive data that session's agent pushes.           | allow        |

The defaults are the designer's call. The person sets each ability per plugin to allow, ask or block, from the plugin's Abilities menu in Sennit's bar.

Rules:

- A plugin may use only abilities its current version (or, while building, its work folder's manifest) declares. The server refuses anything else, whatever the gate.
- **How a gate gets its setting** (designer's call): the setting is kept per plugin per ability for the plugin's whole life, across versions and rollbacks. An ability declared before the plugin's first save starts at its default: the person is watching the plugin being built. An ability first declared after the first save starts at **ask**, whatever its default, and the bar marks that the abilities changed. Once the person sets an ability, or answers its ask with always allow, that setting stays, even if a later version drops the ability and a still later one declares it again. Rollback never changes a setting.
- **Commands are approved one by one** (designer's call, closing a gap the per-ability gate leaves): a command is identified by its program and arguments. The first time a new or changed command would run, it asks, whatever the Run gate says, and always allow approves that exact command. After that the Run gate applies: allow runs approved commands without asking, ask asks every time, and block refuses all commands. So adding `cleanup: git clean -fdx` to a plugin whose Run gate is allow still asks before it first runs.
- An **ask** is held as a decision card naming the plugin and what it wants (for example "Diff viewer wants to write server/gates/engine.ts"). The card offers allow once, always allow, and deny. It shows in two places (the person's pick, 2026-12-13): in a strip directly under Sennit's bar, over the top of the plugin, where the person just acted; and in Needs you as usual, where clicking it opens the plugin. It does not appear in the conversation, since the plugin is asking, not the agent. Answering either copy closes both. Sennit draws the strip, so the plugin can't fake or hide it. A plugin ask belongs to the plugin, not a session (today `Decision.sessionId` is required in `shared/types.ts`, so decisions gain a plugin owner); it works the same whether the plugin is open on its own or beside a session. In Full, the strip shows as usual and the bar's Needs you count includes it. Always allow sets that ability's gate to allow. (Whether always allow can be narrower, such as one file or one command, is the builder's call; the simple version sets the whole ability.)
- **Paths** are relative to the project folder. The server resolves the real path, following links, and refuses anything that ends up outside the project.
- **Commands** are declared in the manifest by name, as a program and a fixed list of arguments, such as `diff: git diff --no-color main`. They run without a shell, in the project folder, with a time limit, and return exit code, output and errors. The plugin calls a command by name and cannot change it. (Letting a plugin pass extra arguments is left out of the MVP.) Commands that run as background processes are out of scope, and every command's process ends when it finishes or the plugin closes, matching how Sennit treats processes it starts (`docs/domain/agent-connection/decisions/2026-12-06-no-process-outlives-its-session.md`).
- **Talk to its session** reaches only the session the plugin is open beside. A plugin opened on its own has no session; the ability does nothing there and says so.
- **A plugin's message to its session** (designer's call) joins the conversation like a message the person sends with the default send: it starts a turn when the session is idle and waits in Up next when it is busy, never interrupting. It is drawn marked as from the plugin ("From Flowchart"), and the agent receives it with the same mark, so neither the person nor the agent mistakes it for something the person typed.

### The bridge

Inside the frame, Sennit provides a small library, loaded before the plugin's own code, with calls along these lines (names are the builder's call):

- `sennit.files.read(path)`, `sennit.files.list(path)`, `sennit.files.write(path, content)`, `sennit.files.remove(path)`
- `sennit.data.get(key)`, `sennit.data.set(key, value)`
- `sennit.run(commandName)`
- `sennit.session.send(text)` and `sennit.session.onData(callback)`
- `sennit.theme`: Sennit's current design tokens (colours, fonts, spacing), with an event when the theme or accent changes, so plugins can match the look.
- `sennit.context`: the plugin's name, the project's name, and whether a session is attached.

Each call is a message from the frame to the page. The page checks that it came from that plugin's frame, adds the plugin's identity, and relays it to the server with its own token. The server checks the declaration and the gate, does the work, and answers. A blocked or denied call returns an error the plugin can show. While an ask is pending, the call waits.

The frame is loaded without its own request to the server, because a frame load cannot carry the token. The recommended way is for the page to fetch the version's files with its token and build the frame from `srcdoc`, with the bridge library and a loader that serves the plugin's other files from what the page already fetched (for example as blob URLs). The frame also gets a Content-Security-Policy that blocks network access. The builder may pick another way that keeps the opaque origin, the token out of URLs and the network blocked.

### Building a plugin

- **+ New plugin** at the bottom of the Plugins list starts a new plain session in the currently selected project, with a short note to the agent saying a plugin is being built and how plugins work (format, manifest, bridge calls, tools). The new plugin opens beside it in Split, empty, marked draft. The person describes what they want in the chat.
- A person can also ask for a plugin in any existing session. The agent's plugin tools are available in every plain session.
- **Work folder**: `<store>/plugins/<plugin id>/work/`. The session is given access to it, so the agent edits it with its normal file tools (Claude Code would otherwise treat it as outside the project; the builder adds it as an additional directory for that session).
- **Work folder rules** (designer's call): Sennit records which version the work folder started from and which session holds it. Only one session holds a plugin's work folder at a time; another session's `edit_plugin` or `save_plugin` is refused with which session holds it, until the holder's session ends or the person releases it from the bar. `edit_plugin` never overwrites unsaved edits: when the work folder differs from its starting version it says so and keeps them, unless called with `discard`. `save_plugin` is refused when the plugin's current version is no longer the one the work folder started from (after a rollback, say), so a save can't quietly bring back a rolled-back version; the agent calls `edit_plugin` with `discard` and starts from the current version.
- **Live reload**: while a plugin is open beside the session building it, Sennit watches the work folder and reloads the frame, debounced, on change. The frame runs the work folder's files, with the manifest as it stands in the work folder, under the same gates. A draft can't use an ability the person hasn't seen: a newly declared ability is at ask until the first save settles it.
- **Agent tools** on the `sennit` MCP server, in plain sessions:
  - `create_plugin(name, description)`: makes a new plugin with an empty work folder, returns its id and path. **+ New plugin** calls it for the person; the agent calls it when asked in an existing session.
  - `edit_plugin(plugin)`: copies the current version into the work folder (if it isn't there already) and returns the path, so a later session can change a saved plugin.
  - `save_plugin(plugin, note)`: checks the work folder (an `index.html` exists, the manifest is valid, limits hold) and stores it as the next version with the agent's note. Returns problems to fix, if any. Reports any newly declared abilities, which the person sees in the bar.
  - `send_to_plugin(plugin, data)`: pushes data (any JSON) to the plugin when it is open beside this session.
  - `list_plugins()`: the person's plugins with their descriptions and declared abilities, so the agent can find one to change or use.
- **The agent never opens a plugin.** When the agent calls `send_to_plugin` and the plugin isn't open beside this session, the conversation shows a row such as "Flowchart: 1 update waiting · Open", and the data waits for the person to click Open. The most recent push wins; older ones are dropped. This keeps the rule that the conversation never moves for agents.

### Versions

Each save is a new version with a number, a time and the agent's note. Sennit's bar has a version menu listing them. **Roll back** makes an older version current. Any ability it declares that the person hasn't granted starts at ask, as with a save. The work folder is left alone on rollback, and the next `edit_plugin` reloads it from the current version.

### Where it shows

Mockups: `.superpowers/brainstorm/33731-1797147652/content/plugin-placement.html` and `plugin-expand.html` (local, not committed). Widths below are at 1920×1080.

- **The Plugins list**: a "Plugins" heading in the session list, after projects, listing the person's plugins and **+ New plugin**. Selecting one opens it on its own.
- **Sennit's bar**: above every plugin frame, drawn by Sennit and never by the plugin: name, project (a picker when on its own), what it's showing when known, Abilities (with a mark when they changed), version, the size buttons, Edit with agent, and close. Edit with agent starts a session with that plugin open beside it in Split and its work folder ready.
- **On its own**: the plugin takes the whole middle; the session list and Needs you stay. Sizes: normal and Full. Its project is the last selected session's project, changeable from the bar.
- **Beside a session**: opened by the person from a Plugins button by the message box, from a "· Open" row, or from Edit with agent. Three sizes, cycled from the bar, Esc steps down, the last size remembered per plugin:
  - **Split** (default): chat about 520px on the left, plugin about 1090px; Needs you shrinks to its tab, the same tab the subagent panel uses at middle widths.
  - **Wide**: the chat folds to a thin Chat handle, plugin about 1560px. The handle opens the chat as a drawer over the plugin's left edge without resizing the plugin. A new message puts a dot on the handle and never opens the drawer by itself.
  - **Full**: faux fullscreen inside the page. The session list and the Needs you tab step aside; Sennit's bar stays and carries the Needs you count in the Needs you colour, which opens Needs you. Chat opens the same drawer.
- One plugin is open at a time in a page. Opening another replaces it.
- **The server knows what is open** (designer's call): each page tells the server which plugin it has open, on which project and beside which session, and when it closes; the server forgets a page's plugin when that page's live connection drops. `send_to_plugin` delivers to every page that has that plugin open beside that session, and otherwise leaves the "1 update waiting · Open" row. A bridge request is accepted only from a page that has that plugin open, and a plugin's command processes end when no page has it open any more. Two pages (a local tab and a remote one) may each have their own plugin open.
- Below about 1280px wide, Split becomes Wide (designer's estimate; tune with a browser check).

### Storage

In Sennit's database (new migrations): plugins (id, name, description, created, current version), versions (plugin, number, manifest, note, time) and their files, each plugin's gate settings, and plugin data (plugin, project, key, value). Work folders are files in the store folder, as working copies.

### Errors

- A plugin that throws or draws nothing shows its own failure inside the frame; Sennit's bar and the rest of the page are unaffected. The bar offers Reload.
- A failed `save_plugin` returns the problems to the agent and keeps the current version.
- A bridge request from a frame that is no longer the open plugin is dropped.

## Testing

- Server: declaration and gate checks for every ability, ask holding as a decision card, path escape (including links), command running without a shell and its time limit, new abilities starting at ask, versions and rollback, the plugin tools.
- Web: the bridge relays only from the current frame, the frame is sandboxed without `allow-same-origin`, sizes and Esc, the drawer never opening by itself, the Needs you count in Full.
- A browser check (`docs/charters/verification/CHARTER.md`, rule 6): build a small plugin end to end and use it in all three sizes.

## Left to the builder

- Bridge call names and message format, and how the frame's other files load.
- How the Abilities menu and the plugin ask card look, within the existing decision card.
- Whether always allow can be narrower than a whole ability.
- The note given to the agent when building a plugin, and the manifest's exact format.
- The width where Split becomes Wide.
