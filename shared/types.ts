import type { PluginAsk, PluginSummary } from './plugins.ts'
import type { FeatureView, SessionWorkflowTag, WorkflowSettings } from './workflow.ts'

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk'
export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']
/** What each mode does, in plain words, for wherever a mode is picked. Gates are hooks, so they apply in every mode. */
export const PERMISSION_MODE_INFO: Record<PermissionMode, { label: string; description: string }> = {
  default: { label: 'Ask first', description: "Asks you before each edit or command your settings don't already allow." },
  acceptEdits: { label: 'Accept edits', description: 'Edits files without asking, but still asks before running commands.' },
  plan: { label: 'Plan only', description: 'Reads and plans, but edits nothing and runs no commands until you approve the plan.' },
  auto: { label: 'Auto', description: 'Never asks: a safety check lets routine actions through and blocks risky ones.' },
  dontAsk: {
    label: "Don't ask",
    description: "Never asks: anything your settings don't already allow is refused, so Claude may stop at the first tool it can't use.",
  },
}
export type SendMode = 'next' | 'now' | 'later'
export type ClaudeState = 'running' | 'requires_action' | 'idle'
export type SessionState = 'starting' | 'working' | 'needs_you' | 'done_unread' | 'idle' | 'asleep' | 'error'
export type NoticeLevel = 'info' | 'notice' | 'suggestion' | 'warning' | 'error'

export type AccountInfo = { email?: string; organization?: string; subscriptionType?: string }
export type ModelInfo = { value: string; displayName: string; description?: string; supportedEffortLevels?: string[] }

export type BackgroundTask = { id: string; description: string; kind?: string; subagentType?: string; parentTaskId?: string; ambient?: true }

/** The tail of a background task's output, as plain text. */
export type TaskOutput = { output: string; totalBytes: number; truncated: boolean }

/** A change to a session's settings. `effort: null` means the model's default. */
export type SessionSettingsChange = { model?: string; effort?: string | null; permissionMode?: PermissionMode }

export type NormalizedEvent =
  | { type: 'session.ready'; claudeSessionId: string; cliVersion: string; account: AccountInfo | null; models: ModelInfo[] }
  | { type: 'session.info'; claudeSessionId: string; model: string; permissionMode: string; cwd: string }
  | { type: 'state'; state: ClaudeState }
  | { type: 'user.message'; id: string; text: string; mode: SendMode }
  | { type: 'user.queue'; id: string; queue: 'queued' | 'started' | 'done' | 'cancelled' }
  | { type: 'assistant.text'; id: string; text: string; messageId?: string; parentToolUseId?: string }
  | { type: 'assistant.thinking'; id: string; text: string; parentToolUseId?: string }
  | { type: 'tool.call'; id: string; name: string; input: unknown; parentToolUseId?: string }
  | { type: 'tool.result'; id: string; ok: boolean; content: string; truncated?: boolean }
  | { type: 'task'; taskId: string; toolUseId?: string; kind?: string; status: string; description?: string; summary?: string }
  | { type: 'background'; tasks: BackgroundTask[] }
  | { type: 'tasks.cleared'; live?: string[] }
  | { type: 'decision.open'; decision: Decision }
  | { type: 'decision.closed'; id: string; how: 'answered' | 'withdrawn'; outcome?: DecisionOutcome }
  | { type: 'notice'; level: NoticeLevel; text: string; key?: string }
  /** Claude's own report of its permission mode, from system/status. */
  | { type: 'mode'; permissionMode: string }
  /** A setting of the session changed. One event per field; `value` is the alias for model, the level or null for effort, the mode for permissionMode. */
  | { type: 'settings.changed'; by: 'you' | 'claude'; setting: 'model' | 'effort' | 'permissionMode'; value: string | null; effortReset?: true }
  /** The text of a skill Claude loaded with its Skill tool. It follows that call's result and does not name it. */
  | { type: 'skill.loaded'; text: string }
  /** Claude's guess at your next message, sent after a turn when prompt suggestions are on. */
  | { type: 'suggestion'; text: string }
  | { type: 'turn.done'; ok: boolean; error?: string; costUsd?: number; durationMs?: number; /** Ended by a stop the user asked for. */ stopped?: true }
  | { type: 'session.exited'; code: number | null; reason: string }

/** What was decided, kept in the log so a closed card can say it. A withdrawn decision has none. */
export type DecisionOutcome =
  | { kind: 'allow'; always?: true }
  | { kind: 'deny'; message?: string }
  | { kind: 'answers'; answers: Record<string, string> }

export type EventEnvelope = { seq: number; at: string; event: NormalizedEvent }

export type GateAction = 'allow' | 'ask' | 'block'
export type GateRule = { id: string; tool: string; pattern?: string; action: GateAction; reason?: string }
/**
 * `rule` is the rule that matched. An unclear ask (Sennit couldn't fully read the command) names no rule;
 * `candidates` then lists the rules it might hit, left out when nothing about the command could be read.
 */
export type GateVerdict = { action: GateAction; rule?: GateRule; unclear?: boolean; candidates?: GateRule[] }

export type DecisionKind = 'permission' | 'gate' | 'question' | 'plan' | 'other'
export type Decision = {
  id: string; sessionId: string; createdAt: string; kind: DecisionKind
  toolName: string; input: Record<string, unknown>; reason?: string
  gateRule?: GateRule
  /** A gate asked because it couldn't fully read the command; `gateCandidates` are the rules it might hit. */
  gateUnclear?: true
  gateCandidates?: GateRule[]
  /** Set when a workflow session raised this decision. */
  origin?: SessionWorkflowTag
  /** The tool call that asked, when Claude named it: ties a card to the subagent the call belongs to. */
  toolUseId?: string
  suggestions?: unknown[]          // Claude's permission_suggestions, returned unchanged
  suggestionLabel?: string         // e.g. "saved to .claude/settings.local.json"; absent = no "always allow"
}
export type DecisionAnswer =
  | { kind: 'allow'; alwaysAllow?: boolean }
  | { kind: 'deny'; message?: string }
  | { kind: 'answers'; answers: Record<string, string> }   // question text -> label; multi-select comma-separated

export type ProjectInfo = { id: string; name: string; path: string; gitRoot?: string; branch?: string }
export type NewSessionDefaults = { model: string; effort?: string; permissionMode: PermissionMode }
export type NewSessionRequest = { projectId: string; cwd: string; model: string; effort?: string; permissionMode: PermissionMode; prompt?: string; workflow?: SessionWorkflowTag; title?: string }
/** What a running session is doing right now: the top-level tool in flight, else thinking. */
export type SessionActivity = { kind: 'tool'; tool: string; summary: string } | { kind: 'thinking' }

export type SessionSummary = {
  id: string; projectId: string; title: string; cwd: string; model: string; effort?: string
  permissionMode: PermissionMode; claudeSessionId?: string; createdAt: string; lastActiveAt: string
  state: SessionState; openDecisions: number; liveTasks: { id: string; ambient: boolean }[]
  interruptedByShutdown?: boolean; error?: string
  activity?: SessionActivity; branch?: string
  workflow?: SessionWorkflowTag
}

export type ThemeChoice = 'system' | 'light' | 'dark'
/** Every accent, in the order Settings shows them. The server and the client both check against this one list. */
export const ACCENTS = ['lagoon', 'iris', 'marigold', 'moss', 'brick', 'blossom'] as const
export type AccentChoice = (typeof ACCENTS)[number]
export type Appearance = { theme: ThemeChoice; accent: AccentChoice }
export const DEFAULT_APPEARANCE: Appearance = { theme: 'system', accent: 'lagoon' }

export type Settings = {
  gates: { personal: GateRule[]; projects: Record<string, GateRule[]> }
  defaults: Record<string, NewSessionDefaults>      // by project id
  notifications: { desktop: boolean }
  sleepAfterMinutes: number
  claudePath: string | null
  cache: { models: ModelInfo[] | null; account: AccountInfo | null; cliVersion: string | null }
  appearance: Appearance
  /** How new and woken sessions launch Claude. Each is off unless the person turns it on. */
  launch: { thinkingSummaries: boolean; promptSuggestions: boolean }
  /** How features run for this person, with per-project overrides. Never holds Sennit's own built-in rules. */
  workflow: WorkflowSettings
}

export type Health = {
  claude: {
    status: 'ok' | 'newer' | 'too_old' | 'missing'; path?: string; version?: string; message: string
    /** The script node runs, when `path` is node because an npm wrapper was found. */
    script?: string
  }
  account: AccountInfo | null
  store: { path: string; writable: boolean }
}

export type Snapshot = { projects: ProjectInfo[]; sessions: SessionSummary[]; decisions: Decision[]; settings: Settings; health: Health; homeDir: string; features: FeatureView[]; plugins: PluginSummary[]; pluginAsks: PluginAsk[]; drafts: Record<string, Draft> }
/** The top-level reply text being written right now. */
export type Draft = { messageId: string; index: number; text: string }
export type ServerEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'session.event'; sessionId: string; envelope: EventEnvelope }
  | { type: 'session.updated'; session: SessionSummary }
  | { type: 'session.removed'; sessionId: string }
  | { type: 'session.draft'; sessionId: string; draft: Draft | null }
  | { type: 'projects'; projects: ProjectInfo[] }
  | { type: 'decision.opened'; decision: Decision }
  | { type: 'decision.closed'; id: string }
  | { type: 'feature.updated'; feature: FeatureView }
  | { type: 'feature.removed'; featureId: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'health'; health: Health }
  | { type: 'plugins'; plugins: PluginSummary[] }
  | { type: 'plugin.ask.opened'; ask: PluginAsk }
  | { type: 'plugin.ask.closed'; id: string }
  | { type: 'plugin.work'; pluginId: string; revision: number }
