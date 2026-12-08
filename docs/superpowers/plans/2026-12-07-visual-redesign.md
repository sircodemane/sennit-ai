# Visual Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Sennit's page its own calm, roomy look in light and dark with three accents, on a token system and per-component CSS Modules, and land the eight UI tickets the design folds in.

**Architecture:** Tokens are CSS custom properties in `web/src/styles/tokens.css`, switched by `data-theme` and `data-accent` on `<html>`. Each component gets a `*.module.css` next to it. Small pure helpers (formatting, the session list's second line, the turn's activity) are tested on their own. Three small server changes feed the page: the current activity and branch in `SessionSummary`, the decision outcome and turn duration in the event log, and the home folder in the snapshot. The old `web/src/styles.css` stays until every component has moved, then goes.

**Tech Stack:** React 19, Vite 8 (CSS Modules built in), zustand, vitest 5 with jsdom, `@fontsource/hanken-grotesk`, `@fontsource/jetbrains-mono`, `remark-breaks`. Server: Node 22.18+, TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-07-visual-redesign-design.md`. Every colour value, size and piece of copy below comes from it; when a task says "per the spec", the spec's section of that name is the requirement. Reference mockups: `docs/superpowers/specs/2026-12-07-visual-redesign/`.

## Global Constraints

- No runtime network requests: fonts are bundled from `@fontsource`, never loaded from Google.
- No native dependencies. The only new packages are `@fontsource/hanken-grotesk`, `@fontsource/jetbrains-mono` and `remark-breaks`.
- Colours only through tokens (`var(--…)`), never a hex value in a component's CSS. Token names and values exactly as in the spec's Colour tables.
- Sentence case for all copy. No all-caps labels, no `text-transform: uppercase`.
- No pill shapes except the round number badges. Corners: rows and buttons 8px, chips 6px, cards, bubbles and the message box 12px.
- Only the activity-line spinner animates; under `prefers-reduced-motion: reduce` it doesn't.
- Every interactive element: `:focus-visible` outline 2px `var(--accent)`, offset 2px.
- Every status carries words or shape as well as colour (accessible names stay on status dots).
- WCAG AA for every text/background pair, in both modes and all three accents.
- The regions (`StreamList`, `Conversation`, `Inbox`, `SettingsPage`) keep taking no props.
- The conversation stays virtualised.
- Web code has no semicolons; server code under `server/store/` uses them. Match the file you're in.
- `npm test` and `npm run typecheck` pass at the end of every task.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Sessions you're not looking at.** The page loads events only for the selected session, so the session list's second line ("Running Bash: npm test", "Thinking…") for any other session must come from `SessionSummary.activity`. Tested in Task 4 (server) and Task 7 (row reads the summary, not events).
2. **Logs and settings from before this change.** A `decision.closed` without `outcome` reads "Closed"; a `turn.done` without `durationMs` reads "Finished"; a `settings.json` without `appearance` loads as System + Lagoon. Tested in Tasks 1, 6 and 10.
3. **Bad or missing `localStorage`.** A stored appearance that isn't valid JSON or has unknown values, or a `localStorage` that throws (blocked storage), must fall back to no stored value without breaking the page. Tested in Task 1.
4. **A message cancelled after it ran.** The CLI sends `cancelled` for a message whose turn already ran and was then interrupted; that message must look sent, not "Cancelled, never sent". Tested in Task 6 (timeline) and Task 9 (rendering).
5. **Paths on Windows.** The home folder must be recognised in a project path whatever the drive-letter case and slash style (`C:\Users\Cody\x` with home `c:\users\cody`), and only at a folder boundary (`C:\Users\Cody2` is not under `C:\Users\Cody`). Tested in Task 6.

---

### Task 1: Tokens, fonts and the appearance setting

**Files:**
- Create: `web/src/styles/tokens.css`, `web/src/styles/global.css`, `web/src/theme.ts`, `web/src/theme.test.ts`
- Modify: `shared/types.ts`, `server/store/settings.ts`, `server/store/settings.test.ts`, `web/src/main.tsx`, `web/src/components/App.tsx`, `package.json`, `vitest.config.ts`

**Interfaces:**
- Produces (`shared/types.ts`): `type ThemeChoice = 'system' | 'light' | 'dark'`, `type AccentChoice = 'lagoon' | 'iris' | 'marigold'`, `type Appearance = { theme: ThemeChoice; accent: AccentChoice }`, `Settings.appearance: Appearance`, `const DEFAULT_APPEARANCE: Appearance = { theme: 'system', accent: 'lagoon' }`.
- Produces (`web/src/theme.ts`): `APPEARANCE_KEY = 'sennit.appearance'`; `applyAppearance(a: Appearance, root?: HTMLElement, storage?: Storage | null): void`; `storedAppearance(storage?: Storage | null): Appearance | null`; `useAppearance(): void` (hook for App).
- Produces (CSS): every token in the spec's Colour tables as `--<name>` (for example `--bg`, `--text-2`, `--on-need`, `--warn-bg`, `--accent-text`, `--sel`), plus `--font: 'Hanken Grotesk', system-ui, sans-serif`, `--mono: 'JetBrains Mono', ui-monospace, monospace`, `--r-row: 8px`, `--r-btn: 8px`, `--r-chip: 6px`, `--r-card: 12px`, `--space-1` … `--space-7` = 4, 8, 12, 16, 20, 24, 28px, `--rail-width: 264px`, `--inbox-width: 316px`, `--column-max: 660px`.

- [ ] **Step 1: Write the failing tests**

In `server/store/settings.test.ts`:

```ts
it('loads settings without appearance as System and Lagoon', async () => {
  // write a settings.json with no appearance key, then loadSettings
  expect((await loadSettings(home)).appearance).toEqual({ theme: 'system', accent: 'lagoon' });
});
it('rejects an unknown theme or accent', () => {
  expect(() => validateSettings({ ...defaultSettings(), appearance: { theme: 'sepia', accent: 'lagoon' } })).toThrow(/appearance/);
  expect(() => validateSettings({ ...defaultSettings(), appearance: { theme: 'dark', accent: 'teal' } })).toThrow(/appearance/);
});
it('fills a missing appearance when validating', () => {
  const { appearance: _a, ...rest } = defaultSettings();
  expect(validateSettings(rest).appearance).toEqual({ theme: 'system', accent: 'lagoon' });
});
```

In `web/src/theme.test.ts` (`// @vitest-environment jsdom`):

```ts
it('sets data-theme and data-accent, and stores the choice', () => {
  applyAppearance({ theme: 'dark', accent: 'iris' }, root, localStorage)
  expect(root.dataset.theme).toBe('dark')
  expect(root.dataset.accent).toBe('iris')
  expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toEqual({ theme: 'dark', accent: 'iris' })
})
it('System removes data-theme so the media query decides', () => {
  root.dataset.theme = 'dark'
  applyAppearance({ theme: 'system', accent: 'lagoon' }, root, localStorage)
  expect(root.dataset.theme).toBeUndefined()
})
it('ignores a stored value that is not valid', () => {
  localStorage.setItem(APPEARANCE_KEY, '{nope')
  expect(storedAppearance(localStorage)).toBeNull()
  localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ theme: 'sepia', accent: 'lagoon' }))
  expect(storedAppearance(localStorage)).toBeNull()
})
it('survives storage that throws', () => {
  const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } } as unknown as Storage
  expect(storedAppearance(broken)).toBeNull()
  expect(() => applyAppearance({ theme: 'light', accent: 'marigold' }, root, broken)).not.toThrow()
  expect(root.dataset.accent).toBe('marigold')
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run server/store/settings.test.ts web/src/theme.test.ts`
Expected: FAIL (`appearance` undefined; `theme.ts` missing).

- [ ] **Step 3: Implement**

- `shared/types.ts`: the types and `DEFAULT_APPEARANCE` above; add `appearance` to `Settings`.
- `server/store/settings.ts`: `defaultSettings()` includes `appearance: { ...DEFAULT_APPEARANCE }`; `loadSettings` merges `appearance: { ...d.appearance, ...(raw.appearance ?? {}) }`; `validateSettings` fills a missing `appearance` with the default and throws `appearance.theme must be system, light or dark` / `appearance.accent must be lagoon, iris or marigold` for unknown values.
- `npm install @fontsource/hanken-grotesk @fontsource/jetbrains-mono`.
- `web/src/styles/tokens.css`: `:root` holds the light base and shape/space tokens; `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { …dark base… } }` and `:root[data-theme='dark'] { …dark base… }`; accents by `:root[data-accent='iris']` etc., each with light values and dark values under the same two dark selectors; Lagoon is the default in `:root`. Set `color-scheme: light` / `dark` alongside.
- `web/src/styles/global.css`: imports the font weights (`@fontsource/hanken-grotesk/400.css`, `500`, `600`, `700`; `@fontsource/jetbrains-mono/400.css`, `600`), a small reset, `body { font: 14px/1.55 var(--font); color: var(--text); background: var(--bg) }`, the `:focus-visible` rule, and nothing else yet (Markdown and highlight styles move here in Task 9).
- `web/src/theme.ts`: `applyAppearance` writes the data attributes (removes `data-theme` for System) and stores JSON under `APPEARANCE_KEY`, catching storage errors; `storedAppearance` returns a valid `Appearance` or `null`; `useAppearance` applies `settings.appearance` from the store whenever it changes.
- `web/src/main.tsx`: import `./styles/tokens.css` and `./styles/global.css` before `./styles.css`; call `applyAppearance(storedAppearance() ?? DEFAULT_APPEARANCE)` before the first render. `App.tsx` calls `useAppearance()`.
- `vitest.config.ts`: add `css: { include: [/\.module\.css$/], modules: { classNameStrategy: 'non-scoped' } }` under `test`, so module class names in test DOM equal their source names.

- [ ] **Step 4: Run the tests and the suite**

Run: `npx vitest run server/store/settings.test.ts web/src/theme.test.ts` then `npm test` and `npm run typecheck`
Expected: PASS. Fix any test that builds a `Settings` literal by adding `appearance`.

- [ ] **Step 5: Commit**

```bash
git add -A shared server/store web/src package.json package-lock.json vitest.config.ts
git commit -m "feat: design tokens, bundled fonts and the appearance setting"
```

---

### Task 2: Shared UI pieces, logo and favicon

**Files:**
- Create: `web/src/ui/Button.tsx`, `web/src/ui/Button.module.css`, `web/src/ui/Badge.tsx`, `web/src/ui/Chip.tsx`, `web/src/ui/ui.module.css`, `web/src/ui/Logo.tsx`, `web/src/ui/ui.test.tsx`, `web/public/favicon.svg`
- Modify: `web/src/components/StatusDot.tsx` (+ `StatusDot.module.css`), `web/index.html`

**Interfaces:**
- Produces: `Button(props: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'quiet' | 'plain' })` (default `'quiet'`: `chip` fill; `primary`: `accent` fill with `on-accent` text; `plain`: no fill, `muted` text); `Badge({ count }: { count: number })` (renders nothing for 0; `need` fill, `on-need` text, round); `Chip({ children, mono?: boolean, title?: string })`; `Logo({ size?: number })` (the three-strand SVG from the mockups: middle line and one curve in `text-2` at 0.35 and 0.7 opacity, the other curve in `accent`, `aria-hidden`); `StatusDot({ state })` unchanged signature and accessible name.

- [ ] **Step 1: Write the failing tests** in `web/src/ui/ui.test.tsx`

```tsx
it('Badge shows its count and nothing for zero', () => {
  const { container, rerender } = render(<Badge count={2} />)
  expect(screen.getByText('2')).toBeTruthy()
  rerender(<Badge count={0} />)
  expect(container.textContent).toBe('')
})
it('StatusDot keeps its meaning as an accessible name', () => {
  render(<StatusDot state="needs_you" />)
  expect(screen.getByRole('img', { name: 'needs you' })).toBeTruthy()
})
it('Button defaults to type="button"', () => {
  render(<Button>Go</Button>)
  expect(screen.getByRole('button', { name: 'Go' }).getAttribute('type')).toBe('button')
})
```

- [ ] **Step 2: Run to verify failure**: `npx vitest run web/src/ui/ui.test.tsx` → FAIL (modules missing).

- [ ] **Step 3: Implement** the pieces. Dot shapes per the spec's session-row table: `needs_you` and `error` filled `need`; `working` and `starting` a 2px `text-2` ring; `done_unread` a 6px filled `text` dot; `idle` filled `idle`; `asleep` a 1.5px dashed `idle` ring; 10px otherwise. Favicon: the logo in Lagoon light colours as `web/public/favicon.svg`, linked from `web/index.html`.

- [ ] **Step 4: Run**: `npx vitest run web/src/ui` and `npm test` → PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat: shared button, badge, chip, status dot and the Sennit logo"`

---

### Task 3: Layout shell and page-level bars

**Files:**
- Create: `web/src/components/App.module.css`, `web/src/components/HealthStrip.module.css`
- Modify: `web/src/components/App.tsx`, `web/src/components/HealthStrip.tsx`, `web/src/main.tsx`, `web/src/components/App.test.tsx`

**Interfaces:**
- Produces: `PageMessage({ children, role? }: { children: ReactNode; role?: 'alert' })` exported from `App.tsx` (logo above, text centred on `bg`), used by `App` and `main.tsx`.

- [ ] **Step 1: Write the failing test** in `App.test.tsx`: the stopped page and the restarted page each show the logo (an `svg` inside the message) and their existing text; the "Reconnecting…" bar still shows when `connection === 'lost'`.
- [ ] **Step 2: Run** `npx vitest run web/src/components/App.test.tsx` → FAIL (no logo).
- [ ] **Step 3: Implement.** The grid is `var(--rail-width) minmax(0, 1fr) var(--inbox-width)` with no borders between regions; below 860px keep today's behaviour (inbox under the conversation, `max-height: 40vh`). Health strip and reconnect bar on `warn-bg`/`warn`, the health strip's "Check again" a quiet `Button`. `main.tsx`'s "Open Sennit from the link…" uses `PageMessage`.
- [ ] **Step 4: Run** the file and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: new layout shell, page messages and status bars"`

---

### Task 4: Server: current activity and branch in the session summary

**Files:**
- Modify: `shared/types.ts`, `shared/tools.ts`, `shared/tools.test.ts`, `web/src/timeline.ts`, `server/store/projects.ts`, `server/sessions/manager.ts`, `server/sessions/manager.test.ts`

**Interfaces:**
- Produces (`shared/types.ts`): `type SessionActivity = { kind: 'tool'; tool: string; summary: string } | { kind: 'thinking' }`; `SessionSummary.activity?: SessionActivity`; `SessionSummary.branch?: string`.
- Produces (`shared/tools.ts`): `actionSummary(name: string, input: unknown): string`, moved unchanged from `web/src/timeline.ts`; `timeline.ts` re-exports it so existing imports keep working.
- Produces (`server/store/projects.ts`): `export async function currentBranch(dir: string): Promise<string | undefined>` (`git rev-parse --abbrev-ref HEAD`; `undefined` on failure or for a detached `HEAD`).
- Produces (`SessionManagerDeps`): optional `branchOf?(dir: string): Promise<string | undefined>`, default `currentBranch`.

- [ ] **Step 1: Write the failing tests** in `manager.test.ts`, using the fake Claude scenarios:

```ts
it('reports the tool in flight, then thinking, then nothing when idle', async () => {
  // drive a session through: state running → tool.call Bash {command:'npm test'} (top level) → tool.result → turn.done/idle
  expect(summaryAfterToolCall.activity).toEqual({ kind: 'tool', tool: 'Bash', summary: 'npm test' })
  expect(summaryAfterResult.activity).toEqual({ kind: 'thinking' })
  expect(summaryWhenIdle.activity).toBeUndefined()
})
it('ignores a subagent tool call for activity', async () => {
  // a tool.call with parentToolUseId while an Agent call is in flight leaves activity on the Agent call
})
it('reads the branch of the session folder at start and after each turn', async () => {
  const branchOf = vi.fn().mockResolvedValueOnce('main').mockResolvedValueOnce('fix/stop-status')
  // create a session with deps.branchOf = branchOf; after start: branch 'main'; after turn.done: 'fix/stop-status'
  expect(branchOf).toHaveBeenCalledWith(session.cwd)
})
it('has no branch when it cannot be read', async () => {
  // branchOf resolves undefined → summary has no branch key
})
```

And in `shared/tools.test.ts`, move the existing `actionSummary` tests over unchanged (or import them from there).

- [ ] **Step 2: Run** `npx vitest run server/sessions/manager.test.ts shared/tools.test.ts` → FAIL.
- [ ] **Step 3: Implement.** In the manager, keep `s.toolInFlight?: { id: string; tool: string; summary: string }`: set on a top-level `tool.call` (no `parentToolUseId`), cleared on that id's `tool.result` and on `turn.done`. `summary()` adds `activity` only while `s.claudeState === 'running'`: the tool in flight, else `{ kind: 'thinking' }`. Keep `s.branch`, refreshed by `branchOf(s.cwd)` after the connection starts and after each `turn.done`; publish when it changes. A failed read leaves no branch and doesn't log noise.
- [ ] **Step 4: Run** the files, then `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: session summaries carry the current activity and branch"`

---

### Task 5: Server: decision outcomes, turn duration and the home folder

**Files:**
- Modify: `shared/types.ts`, `server/claude/connection.ts`, `server/claude/connection.test.ts`, `server/claude/translate.ts`, `server/claude/translate.test.ts`, `server/app.ts`, `server/http/server.test.ts` (or wherever the snapshot is asserted), `web/src/store.ts`, `web/src/store.test.ts`

**Interfaces:**
- Produces (`shared/types.ts`): `type DecisionOutcome = { kind: 'allow'; always?: true } | { kind: 'deny'; message?: string } | { kind: 'answers'; answers: Record<string, string> }`; the `decision.closed` event becomes `{ type: 'decision.closed'; id: string; how: 'answered' | 'withdrawn'; outcome?: DecisionOutcome }`; `turn.done` gains `durationMs?: number`; `Snapshot.homeDir: string`.
- Produces (`web/src/store.ts`): `State.homeDir: string | null` (initial `null`, set from the snapshot).

- [ ] **Step 1: Write the failing tests**

`connection.test.ts`:
```ts
it('records what was decided when a decision is answered', () => {
  // allow → outcome { kind: 'allow' }; allow with alwaysAllow → { kind: 'allow', always: true }
  // deny with message 'Use npm run clean' → { kind: 'deny', message: 'Use npm run clean' }
  // deny without message → { kind: 'deny' } (the DEFAULT_DENY text sent to Claude is not the user's note)
  // answers → { kind: 'answers', answers: { 'Open a PR?': 'Yes, as a draft' } }
})
it('records no outcome for a withdrawn decision', () => { /* how: 'withdrawn', no outcome key */ })
```
`translate.test.ts`: a `result` frame with `duration_ms: 128000` gives `turn.done` with `durationMs: 128000`; one without `duration_ms` gives no `durationMs` key.
Snapshot test: the snapshot has `homeDir` equal to `os.homedir()`.
`store.test.ts`: applying a snapshot sets `homeDir`.

- [ ] **Step 2: Run** the four test files → FAIL. (Add `homeDir` to any test fixture that builds a `Snapshot`.)
- [ ] **Step 3: Implement.** `connection.answer` builds the outcome from the answer it got (an elicitation decline records `{ kind: 'deny' }`) and emits it with `how: 'answered'`; the manager already logs the event, so the outcome is in the session log. `translateResult` copies a numeric `duration_ms`. `app.ts` adds `homeDir: os.homedir()` to the snapshot.
- [ ] **Step 4: Run** the files, then `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: log decision outcomes and turn duration; send the home folder"`

---

### Task 6: Pure helpers: timeline fields, formatting, the session line and the turn's activity

**Files:**
- Create: `web/src/format.ts`, `web/src/format.test.ts`, `web/src/sessionLine.ts`, `web/src/sessionLine.test.ts`, `web/src/activity.ts`, `web/src/activity.test.ts`, `web/src/sessionLabels.ts`, `web/src/sessionLabels.test.ts`
- Modify: `web/src/timeline.ts`, `web/src/timeline.test.ts`

**Interfaces:**
- Consumes: `SessionActivity`, `DecisionOutcome`, `turn.done.durationMs` (Tasks 4, 5).
- Produces (`timeline.ts`):
  - user item gains `started: boolean` (true once any `user.queue` for it is `started` or `done`);
  - decision item becomes `{ kind: 'decision'; decisionId: string; decisionKind: DecisionKind; toolName: string; input: Record<string, unknown>; closed?: { how: 'answered' | 'withdrawn'; outcome?: DecisionOutcome } }`;
  - turn item gains `durationMs?: number`;
  - exported aliases `UserItem = Extract<TimelineItem, { kind: 'user' }>` and `DecisionItem = Extract<TimelineItem, { kind: 'decision' }>`;
  - `splitUpNext(items: TimelineItem[]): { timeline: TimelineItem[]; upNext: UserItem[] }`: top-level user items with `queue === 'queued'` move to `upNext`, in order.
- Produces (`format.ts`): `formatDuration(ms: number): string`; `formatElapsed(ms: number): string`; `relativeTime(iso: string, now: number): string`; `clockTime(iso: string, now: number): string`; `displayPath(path: string, home: string | null, max?: number): string` (default `max` 34).
- Produces (`sessionLine.ts`): `decisionShortForm(d: Decision): string`; `sessionLine(s: SessionSummary, decisions: Decision[], now: number): string`.
- Produces (`activity.ts`): `type TurnActivity = { kind: 'thinking' } | { kind: 'tool'; tool: string; summary: string } | { kind: 'waiting' }`; `turnActivity(events: EventEnvelope[], openDecisions: number): { activity: TurnActivity; startedAt: string } | null`.
- Produces (`sessionLabels.ts`): `modelLabel(model: string, models: ModelInfo[] | null): string`; `effortLabel(effort?: string): string`.

- [ ] **Step 1: Write the failing tests**

`timeline.test.ts`:
```ts
it('marks a message started once it starts, and keeps that through a later cancel', () => {
  // user.message m1, user.queue started, user.queue cancelled → { queue: 'cancelled', started: true }
})
it('a message cancelled while queued never started', () => { /* queued → cancelled → started: false */ })
it('keeps the decision tool, input and outcome', () => {
  // decision.open (Bash, {command:'rm -rf dist'}) then decision.closed how answered outcome deny 'Use npm run clean'
  // → item.toolName 'Bash', item.closed.outcome { kind: 'deny', message: 'Use npm run clean' }
})
it('an old close without outcome keeps how only', () => { /* closed: { how: 'answered' } */ })
it('splitUpNext moves queued messages out, in order', () => { /* two queued, one started → upNext has the two */ })
```
`format.test.ts`:
```ts
expect(formatDuration(14_000)).toBe('14s')
expect(formatDuration(128_000)).toBe('2m 08s')
expect(formatDuration(3_723_000)).toBe('1h 02m')
expect(formatElapsed(42_000)).toBe('0:42')
expect(formatElapsed(72_000)).toBe('1:12')
expect(formatElapsed(3_723_000)).toBe('1:02:03')
expect(relativeTime(fourMinutesAgo, now)).toBe('4 min ago')   // <1 min 'just now', <60 'N min ago', <24 h 'N h ago', else 'N d ago'
expect(clockTime(todayAt1120, now)).toBe('11:20')               // another day: 'Dec 5'
expect(displayPath('C:\\Users\\Cody\\projects\\app', 'c:\\users\\cody')).toBe('~\\projects\\app')
expect(displayPath('C:\\Users\\Cody2\\app', 'C:\\Users\\Cody')).toBe('C:\\Users\\Cody2\\app')
expect(displayPath('/home/ana/work/app', '/home/ana')).toBe('~/work/app')
expect(displayPath('~\\a\\very\\long\\path\\to\\clients\\acme\\app', null, 20)).toBe('…\\clients\\acme\\app') // cut at the start, at a separator, result ≤ max
```
`sessionLine.test.ts`, one case per row of the spec's table:
```ts
'Waiting for you: git push'      // needs_you, first open decision Bash 'git push -u origin x'
'Waiting for you: a question'    // needs_you, question decision
'Running Bash: npm test'         // working, activity { kind:'tool', tool:'Bash', summary:'npm test' }
'Thinking…'                      // working, activity thinking (or none)
'Starting…'                      // starting
'Finished 4 min ago'             // done_unread
'Idle since 11:20'               // idle, lastActiveAt today
'Asleep'                         // asleep
'<error text cut to 60>'         // error
'Interrupted when Sennit stopped' // any state with interruptedByShutdown
```
`decisionShortForm`: a shell tool → the first two words of the command (`git push`); `question` → `a question`; `plan` → `a plan`; anything else → the tool name.
`activity.test.ts`: no `state: running` since the last `turn.done` → `null`; running with a top-level tool call lacking a result → `{ kind: 'tool', tool: 'Bash', summary: 'npm test' }` and `startedAt` = the `at` of that `state: running` envelope; after its result → `thinking`; `openDecisions > 0` → `waiting`.
`sessionLabels.test.ts`: the cases in `docs/tickets/2026-12-07-show-effort-level.md` ("Test first" and "Want"): `effortLabel('high')` → `high effort`, `effortLabel()` → `default effort`; `modelLabel('opus', models)` → `Opus 5.5`; `modelLabel('opus', null)` → `opus`; `default` → the model named at the start of its description when it reads like a model name, else its display name.

- [ ] **Step 2: Run** `npx vitest run web/src/timeline.test.ts web/src/format.test.ts web/src/sessionLine.test.ts web/src/activity.test.ts web/src/sessionLabels.test.ts` → FAIL.
- [ ] **Step 3: Implement** the functions in the files named. In `displayPath`, compare the home prefix case-insensitively when the path looks like a Windows path (drive letter or backslashes), and only at a separator boundary; keep the path's own separators. Update callers of the decision item (`Item.tsx` passes `decisionId` as before; nothing else reads the new fields yet).
- [ ] **Step 4: Run** the files, then `npm test` and `npm run typecheck` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: helpers for durations, paths, session lines and turn activity"`

---

### Task 7: The session list

**Files:**
- Create: `web/src/components/StreamList.module.css`, `web/src/components/SessionRow.module.css`
- Modify: `web/src/components/StreamList.tsx`, `web/src/components/ProjectGroup.tsx`, `web/src/components/SessionRow.tsx`, `web/src/components/QuitButton.tsx`, `web/src/components/AddProject.tsx` (placement only), `web/src/components/StreamList.test.tsx`

**Interfaces:**
- Consumes: `sessionLine`, `displayPath`, `relativeTime` (Task 6); `Badge`, `StatusDot`, `Logo`, `Button` (Task 2); `State.homeDir` (Task 5).

- [ ] **Step 1: Write the failing tests** in `StreamList.test.tsx`:

```tsx
it('shows the logo and name at the top', () => { /* getByText('Sennit'), an svg beside it */ })
it('shows each project path under its name, home as ~, full path on hover', () => {
  // homeDir '/home/ana', project path '/home/ana/work/app' → text '~/work/app', title '/home/ana/work/app'
})
it('shows what a session is doing on its second line, from the summary alone', () => {
  // session state working, activity { kind:'tool', tool:'Bash', summary:'npm test' }, NO events loaded
  expect(screen.getByText('Running Bash: npm test')).toBeTruthy()
})
it('makes the title bold and shows a count for a session that needs you', () => {
  // state needs_you, openDecisions 2 → title has the hot class (or font-weight) and Badge '2'
})
it('keeps New session per project', () => { /* a 'New session' button inside each project group */ })
it('puts Add project, Settings and Quit at the bottom', () => { /* all three buttons present */ })
```

- [ ] **Step 2: Run** `npx vitest run web/src/components/StreamList.test.tsx` → FAIL.
- [ ] **Step 3: Implement** per the spec's "Session list (left)": two-line rows on a grid (dot, title, badge / second line spanning), title bold `text` for `needs_you` and `done_unread`, else 500 `text-2`; selected row on `sel`; the `⋯` menu button visible on row hover, `:focus-within` and the selected row (keep it in the DOM always, so keyboard users can reach it); rename and delete confirmations restyled with `Button`. The second line re-renders each minute for relative times (one shared timer, like `DecisionCard`'s clock).
- [ ] **Step 4: Run** the file and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: redesigned session list with Gmail-style rows and project paths"`

---

### Task 8: Conversation frame: header, empty and loading states, pinned message box

**Files:**
- Create: `web/src/components/Conversation.module.css`, `web/src/components/Composer.module.css`
- Modify: `web/src/components/Conversation.tsx`, `web/src/components/Composer.tsx`, `web/src/components/Conversation.test.tsx`, `web/src/components/Composer.test.tsx`

**Interfaces:**
- Consumes: `modelLabel`, `effortLabel` (Task 6); `Chip`, `Button` (Task 2); `SessionSummary.branch` (Task 4); `settings.cache.models` from the store.

- [ ] **Step 1: Write the failing tests**

`Conversation.test.tsx`:
```tsx
it('shows model display name, effort and branch chips', () => {
  // models cache has { value:'opus', displayName:'Opus 5.5' }, session { model:'opus', effort:'high', branch:'fix/x' }
  // → 'Opus 5.5', 'high effort', 'fix/x'
})
it('shows "default effort" and no branch chip when neither is known', () => {})
it('keeps the message box at the bottom while loading and when empty', () => {
  // render <Conversation><Composer /></Conversation>; loading → 'Loading…' and the 'Message' textbox both present,
  // and the textbox comes after the status text in document order; same for an empty session with 'Nothing here yet'
})
it('says what to do with no session selected', () => { /* 'Pick a session on the left, or start a new one.' */ })
```
`Composer.test.tsx`: the placeholder is `Message Claude` (asleep keeps `Send a message to wake this session`).

- [ ] **Step 2: Run** both files → FAIL.
- [ ] **Step 3: Implement** per the spec's "Conversation (middle)" header, empty states and message box: the conversation body is a column (header, scroller, footer slot, composer) so the composer sits at the bottom in every state; content centred at `--column-max`; the message box a `rail`-filled 12px box with no border; Send a primary `Button`; the send menu and Stop restyled; background-task count as a chip; a session error under the title in `need`; "Jump to latest" a quiet `surface` button with `accent-text`, bottom right of the timeline.
- [ ] **Step 4: Run** both files and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: conversation header chips and a message box pinned to the bottom"`

---

### Task 9: Timeline items

**Files:**
- Create: `web/src/components/Item.module.css`, `web/src/components/ActionRow.module.css`
- Modify: `web/src/components/Item.tsx`, `web/src/components/ActionRow.tsx`, `web/src/components/Markdown.tsx`, `web/src/components/NoticeBanner.tsx`, `web/src/styles/global.css` (Markdown and highlight.js styles), `web/src/components/Conversation.test.tsx`, `package.json`

**Interfaces:**
- Consumes: user `started`, turn `durationMs` (Task 6); `formatDuration` (Task 6).
- Produces: `actionResultLabel(item: ActionItem): string | undefined` in `ActionRow.tsx` (which tools get a label and its wording are the builder's call; at minimum a failed result reads `failed` and an Agent with a task reads its status).

- [ ] **Step 1: Write the failing tests** in `Conversation.test.tsx`:

```tsx
it('marks a message cancelled before it started', () => {
  // queued → cancelled: text struck through and 'Cancelled, never sent' shown
})
it('shows a message cancelled after it ran as sent', () => {
  // started → cancelled: no 'Cancelled, never sent'
})
it('keeps single newlines as line breaks', () => {
  // assistant.text 'Fixed. Changes:\n– one\n– two' → the paragraph contains two <br>
})
it('ends a turn with its duration', () => { /* turn.done ok durationMs 128000 → 'Finished in 2m 08s' */ })
it('ends an old turn without a duration as Finished', () => { /* no durationMs → 'Finished' */ })
it('shows a failed turn', () => { /* ok false error 'boom' → 'Turn failed: boom' */ })
it('labels a notice in sentence case', () => { /* level warning → 'Warning' */ })
```
Replace the `code.hljs .hljs-keyword` assertion with one that doesn't depend on our class names (the `hljs` classes come from the library and stay; keep that assertion if it still holds).

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per the spec's timeline bullets: bubbles, unboxed Markdown, thinking row, tool rows (disclosure arrow, mono name and argument, right-aligned label; open shows input and output in a `code` block; children under a second 2px `chip` rule), notices, turn end rule, cancelled style. `npm install remark-breaks` and add it to `remarkPlugins`. Move Markdown and highlight.js rules to `global.css` using the spec's syntax palette (keywords `text` bold, strings `ok`, comments `muted` italic, titles `accent-text`; never `need`).
- [ ] **Step 4: Run** and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: redesigned conversation items, cancelled messages and turn durations"`

---

### Task 10: Closed decisions in the conversation

**Files:**
- Create: `web/src/components/ClosedDecision.tsx`, `web/src/components/ClosedDecision.module.css`, `web/src/components/ClosedDecision.test.tsx`
- Modify: `web/src/components/DecisionCard.tsx` (`InlineDecision`), `web/src/components/Item.tsx`

**Interfaces:**
- Consumes: the decision timeline item (Task 6).
- Produces: `ClosedDecision({ item }: { item: DecisionItem })`; `InlineDecision({ item }: { item: DecisionItem })` (takes the item now, not just the id).

- [ ] **Step 1: Write the failing tests** in `ClosedDecision.test.tsx`:

```tsx
it('says a call was allowed, with its command', () => { /* '✓ Allowed', 'git push -u origin fix/stop-status' */ })
it('says a call was denied with a note, and shows the note when opened', async () => {
  // '✕ Denied', 'rm -rf dist', 'with your note'; click → 'Bash command', 'Your note', 'Use npm run clean…'
})
it('shows the answers to a question', () => { /* '✓ Answered', 'Open a pull request now?', 'Yes, as a draft' */ })
it('says Withdrawn', () => {})
it('reads Closed for a decision logged before outcomes were kept', () => {})
```

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per the spec's "Closed decision" bullet. `InlineDecision` shows the live card while the store lists the decision, else `ClosedDecision`. The line is a button with `aria-expanded`; the detail panel on `rail`.
- [ ] **Step 4: Run** and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: closed decisions say what you decided"`

---

### Task 11: Activity line and Up next

**Files:**
- Create: `web/src/components/TurnFooter.tsx`, `web/src/components/TurnFooter.module.css`, `web/src/components/TurnFooter.test.tsx`
- Modify: `web/src/components/Conversation.tsx`, `web/src/components/Composer.tsx` (remove `QueuedChips`, move its cancel call), `web/src/components/Composer.test.tsx`

**Interfaces:**
- Consumes: `turnActivity`, `formatElapsed`, `splitUpNext` (Task 6).
- Produces: `TurnFooter({ sessionId }: { sessionId: string })`, rendered by `Conversation` between the scroller and the composer; `Conversation` passes `splitUpNext(items).timeline` to the virtualised list.

- [ ] **Step 1: Write the failing tests** in `TurnFooter.test.tsx` (fake timers):

```tsx
it('shows the running tool and the elapsed time, ticking each second', () => {
  // running since T, tool call Bash 'npm test' → 'Running Bash', 'npm test', '0:42' at T+42s, '0:43' a second later
})
it('shows Thinking… between tools and Waiting for you with a decision open', () => {})
it('shows nothing when idle, even with background tasks', () => {})
it('lists queued messages under Up next, each with Cancel', async () => {
  // two queued → 'Up next', both texts, Cancel posts /api/sessions/s1/cancel-message { messageId }
})
it('has a spinner that is hidden from assistive tech', () => { /* spinner aria-hidden; the text carries the meaning */ })
```
Move the queued-chip tests out of `Composer.test.tsx` into this file.

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per the spec's "Activity line" and "Up next" bullets: the spinner animation in `TurnFooter.module.css` with the `prefers-reduced-motion` override; elapsed time from `startedAt` with tabular figures; the line shows only while the session state is `working`, `starting` or `needs_you` and `turnActivity` is not null.
- [ ] **Step 4: Run** and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: activity line and Up next for queued messages"`

---

### Task 12: Decision cards and the inbox

**Files:**
- Create: `web/src/components/DecisionCard.module.css`, `web/src/components/Inbox.module.css`, `web/src/components/QuestionForm.module.css`
- Modify: `web/src/components/DecisionCard.tsx`, `web/src/components/QuestionForm.tsx`, `web/src/components/Inbox.tsx`, `web/src/components/DecisionCard.test.tsx`

**Interfaces:**
- Consumes: `Button`, `Badge` (Task 2); `displayPath` (Task 6).

- [ ] **Step 1: Write the failing tests** in `DecisionCard.test.tsx`:

```tsx
it('heads the inbox with a count, and says when nothing needs you', () => { /* 'Needs you' + '2'; empty → 'Nothing needs you right now.' */ })
it('shows the session title and the project path on hover in the card header', () => {})
it('keeps every way of answering inline', () => {
  // the inline copy of a question card has its options and Send answer; a plan card has Approve and the reject note
})
it('makes Allow and Send answer the main buttons', () => { /* they carry the primary variant */ })
```
Rewrite the `pre.raw-input` queries to find the input by role or a `data-testid="raw-input"`.

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per the spec's "Inbox (right)" and "Open decision, inline": `surface` cards on `rail`, no border; inline card on a `rail` panel with the 3px `need` bar; permission and gate requests inline in one row (command bold, buttons right, deny note below when opened); questions and plans stacked; header `session title` in `text-2` 600 with age right; no `·`-joined header text.
- [ ] **Step 4: Run** and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: redesigned decision cards and inbox"`

---

### Task 13: Settings, with Appearance

**Files:**
- Create: `web/src/components/SettingsPage.module.css`, `web/src/components/AppearancePicker.tsx`
- Modify: `web/src/components/SettingsPage.tsx`, `web/src/components/GateRulesEditor.tsx`, `web/src/components/SettingsPage.test.tsx`

**Interfaces:**
- Consumes: `Appearance`, `applyAppearance` (Task 1); `displayPath` (Task 6).
- Produces: `AppearancePicker()`: reads `settings` from the store; on a choice, applies it at once and posts `{ ...storeSettings, appearance }` to `/api/settings`, where `storeSettings` is the store's current settings, never the page's draft.

- [ ] **Step 1: Write the failing tests** in `SettingsPage.test.tsx`:

```tsx
it('applies and saves a theme at once, without the draft', async () => {
  // edit a gate rule (draft dirty), click 'Dark'
  // → document.documentElement.dataset.theme 'dark'; post called with appearance { theme:'dark', … } and the STORE's gates
})
it('does not warn "changed elsewhere" after its own appearance change', async () => {
  // dirty draft, click 'Iris', server echoes settings via the store → no 'Settings changed elsewhere'
})
it('keeps the unsaved gate edit after an appearance change', async () => { /* the edited rule is still in the editor, Save still enabled */ })
it('shows each project path in the picker and in the rules heading', () => {
  // two projects named 'app' at different paths → two distinguishable options; heading 'Rules for app (~/work/app)'
})
```

- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Appearance section first, as two segmented radio groups (`role="radiogroup"`, each option a radio with its name; accents with a swatch). The page's "follow the store" effect treats a store change that differs from `base` only in `appearance` as adopted into both `draft` and `base` (no elsewhere flag). Restyle the page per the spec's "Settings": a single column of at most 680px, sentence-case headings, tokens instead of `#b45309`, `#8250df` and inline px.
- [ ] **Step 4: Run** and `npm test` → PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat: settings redesign with theme and accent choices"`

---

### Task 14: Forms, cleanup and closing the tickets

**Files:**
- Create: `web/src/components/forms.module.css`
- Modify: `web/src/components/NewSessionForm.tsx`, `web/src/components/AddProject.tsx`, `web/src/components/SessionRow.tsx` (rename field), `web/src/main.tsx`, `docs/manual-checks.md`, the seven folded-in tickets under `docs/tickets/`
- Delete: `web/src/styles.css`

- [ ] **Step 1: Restyle the forms** per the spec's "Other surfaces": labels in `text-2` above fields, fields on `surface` with a 1px `line` border and 8px corners, the submit button primary.
- [ ] **Step 2: Delete `web/src/styles.css`** and its import; search for any remaining class name that only it defined: `npx vitest run` and `git grep -n "className=\"" web/src` should show no class that no stylesheet defines (fix or remove each).
- [ ] **Step 3: Contrast check.** For each mode and accent, compute the contrast of every text/background pair in the spec's tables (a short throwaway script in the scratchpad is fine) and adjust any failing value in `tokens.css`, noting the change in the spec's Colour section.
- [ ] **Step 4: Manual checks.** Add a "Visual redesign" section to `docs/manual-checks.md`: every surface in light and dark, each accent, full width and below 860px, keyboard focus visible everywhere, reduced motion stops the spinner, a reload in Dark doesn't flash light.
- [ ] **Step 5: Close the tickets.** Set `status: done` and add `closed: 2026-12-0X, <commit>` on: `2026-12-07-turn-activity-indicator.md`, `2026-12-07-closed-card-does-not-say-decision.md`, `2026-12-07-queued-messages-not-distinct.md`, `2026-12-07-cancelled-message-looks-sent.md`, `2026-12-07-show-effort-level.md`, `2026-12-07-message-box-starts-at-top.md`, `2026-12-07-show-project-path.md`, `2026-12-07-single-newlines-drawn-as-spaces.md`. Run `npm run tickets` and check they no longer list.
- [ ] **Step 6: Verify** `npm test`, `npm run typecheck`, `npm run build` → all pass.
- [ ] **Step 7: Commit** — `git commit -m "feat: restyled forms; drop the old stylesheet; close the redesign tickets"`
