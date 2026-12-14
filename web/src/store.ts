import { create } from 'zustand'
import type { Decision, Draft, EventEnvelope, Health, ProjectInfo, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
import type { PluginAsk, PluginSummary } from '../../shared/plugins.ts'
import type { FeatureView } from '../../shared/workflow.ts'

export type ReviewTab = 'diff' | 'implementer' | 'review'
/** What the middle column shows for the selected feature. */
export type FeaturePane =
  | { kind: 'live' } // follow the feature's live session
  | { kind: 'session'; sessionId: string } // a session the person picked
  | { kind: 'spec' }
  | { kind: 'plan' }
  | { kind: 'task'; taskId: string; tab: ReviewTab } // the review tabs for one task

export type State = {
  projects: ProjectInfo[]
  sessions: Record<string, SessionSummary>
  decisions: Decision[]
  settings: Settings | null
  health: Health | null
  /** The server's home folder, so paths can show as `~`. */
  homeDir: string | null
  events: Record<string, EventEnvelope[]>
  /** The reply text being written, per session. Dropped when the finished text arrives. */
  drafts: Record<string, Draft>
  /** Sessions whose event load is in flight (the log is buffered but not yet complete). */
  loading: Record<string, boolean>
  selectedSessionId: string | null
  features: Record<string, FeatureView>
  selectedFeatureId: string | null
  featurePane: FeaturePane
  /** The task panel's overlay on a narrow screen. */
  panelOpen: boolean
  /** A task request being edited before it is accepted, in the task panel. */
  askEdit: { featureId: string; askId: string } | null
  /** The subagent panel opened in Needs you's place (middle window widths), and the session it was opened in. See agentPanel.ts. */
  agentPanel: { sessionId: string } | null
  /** Shown over the middle column until dismissed. */
  featureNotice: string | null
  plugins: Record<string, PluginSummary>
  pluginAsks: PluginAsk[]
  /** The newest work revision announced per plugin, so an open plugin knows to reload. */
  workRevision: Record<string, number>
  /** The plugin on screen: on its own (`besideSessionId` null) or beside that session's chat. */
  openPlugin: { pluginId: string; projectId: string; besideSessionId: string | null } | null
  view: 'main' | 'settings'
  connection: 'connecting' | 'open' | 'lost' | 'restarted'
  /** Sennit was quit from this page: show only the stopped message and never reconnect. */
  stopped: boolean
}

export const initialState: State = {
  projects: [],
  sessions: {},
  decisions: [],
  settings: null,
  health: null,
  homeDir: null,
  events: {},
  drafts: {},
  loading: {},
  selectedSessionId: null,
  features: {},
  selectedFeatureId: null,
  featurePane: { kind: 'live' },
  panelOpen: false,
  askEdit: null,
  agentPanel: null,
  featureNotice: null,
  plugins: {},
  pluginAsks: [],
  workRevision: {},
  openPlugin: null,
  view: 'main',
  connection: 'connecting',
  stopped: false,
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = record
  return rest
}

/** The open plugin after plugins or sessions changed: closed when its plugin is gone, on its own when its session is. */
const stillOpen = (open: State['openPlugin'], plugins: Record<string, PluginSummary>, sessions: Record<string, SessionSummary>): State['openPlugin'] => {
  if (open === null || !(open.pluginId in plugins)) return null
  return open.besideSessionId !== null && !(open.besideSessionId in sessions) ? { ...open, besideSessionId: null } : open
}

/** Pure: what changes in `state` when the server says `e`. Unknown or redundant events return `{}`. */
export function applyServerEvent(state: State, e: ServerEvent): Partial<State> {
  switch (e.type) {
    case 'snapshot': {
      const sessions = Object.fromEntries(e.snapshot.sessions.map((s) => [s.id, s]))
      const features = Object.fromEntries(e.snapshot.features.map((f) => [f.id, f]))
      const plugins = Object.fromEntries(e.snapshot.plugins.map((p) => [p.id, p]))
      const featureGone = state.selectedFeatureId !== null && !(state.selectedFeatureId in features)
      return {
        projects: e.snapshot.projects,
        sessions,
        decisions: e.snapshot.decisions,
        settings: e.snapshot.settings,
        health: e.snapshot.health,
        homeDir: e.snapshot.homeDir,
        // Loaded conversations may have missed events while disconnected: they are refetched when shown.
        events: {},
        drafts: e.snapshot.drafts,
        loading: {},
        selectedSessionId: !featureGone && state.selectedSessionId !== null && state.selectedSessionId in sessions ? state.selectedSessionId : null,
        features,
        plugins,
        pluginAsks: e.snapshot.pluginAsks,
        openPlugin: stillOpen(state.openPlugin, plugins, sessions),
        ...(featureGone ? { selectedFeatureId: null, featurePane: { kind: 'live' } } : {}),
      }
    }
    case 'feature.updated': {
      // A late reply to an action can arrive after newer state from the stream: never step back in time.
      const stored = state.features[e.feature.id]
      if (stored && Date.parse(e.feature.updatedAt) < Date.parse(stored.updatedAt)) return {}
      return { features: { ...state.features, [e.feature.id]: e.feature } }
    }
    case 'feature.removed':
      return {
        features: without(state.features, e.featureId),
        ...(state.selectedFeatureId === e.featureId ? { selectedFeatureId: null, selectedSessionId: null, featurePane: { kind: 'live' } } : {}),
      }
    case 'session.event': {
      const loaded = state.events[e.sessionId]
      const event = e.envelope.event
      // The finished text replaces its draft in this same update, loaded or not, so the reply never shows twice or vanishes.
      const draftDone = event.type === 'assistant.text' && event.messageId !== undefined && state.drafts[e.sessionId]?.messageId === event.messageId
      const drafts = draftDone ? { drafts: without(state.drafts, e.sessionId) } : {}
      if (!loaded || loaded.some((x) => x.seq === e.envelope.seq)) return drafts
      return { ...drafts, events: { ...state.events, [e.sessionId]: [...loaded, e.envelope] } }
    }
    case 'session.draft':
      return { drafts: e.draft === null ? without(state.drafts, e.sessionId) : { ...state.drafts, [e.sessionId]: e.draft } }
    case 'session.updated':
      return { sessions: { ...state.sessions, [e.session.id]: e.session } }
    case 'session.removed':
      return {
        sessions: without(state.sessions, e.sessionId),
        openPlugin: stillOpen(state.openPlugin, state.plugins, without(state.sessions, e.sessionId)),
        events: without(state.events, e.sessionId),
        drafts: without(state.drafts, e.sessionId),
        loading: without(state.loading, e.sessionId),
        decisions: state.decisions.filter((d) => d.sessionId !== e.sessionId),
        ...(state.selectedSessionId === e.sessionId ? { selectedSessionId: null } : {}),
      }
    case 'decision.opened':
      return state.decisions.some((d) => d.id === e.decision.id) ? {} : { decisions: [...state.decisions, e.decision] }
    case 'decision.closed':
      return { decisions: state.decisions.filter((d) => d.id !== e.id) }
    case 'plugins': {
      const plugins = Object.fromEntries(e.plugins.map((x) => [x.id, x]))
      return { plugins, openPlugin: stillOpen(state.openPlugin, plugins, state.sessions) }
    }
    case 'plugin.ask.opened':
      return state.pluginAsks.some((a) => a.id === e.ask.id) ? {} : { pluginAsks: [...state.pluginAsks, e.ask] }
    case 'plugin.ask.closed':
      return { pluginAsks: state.pluginAsks.filter((a) => a.id !== e.id) }
    case 'plugin.work':
      return (state.workRevision[e.pluginId] ?? -1) >= e.revision ? {} : { workRevision: { ...state.workRevision, [e.pluginId]: e.revision } }
    case 'projects':
      return { projects: e.projects }
    case 'settings':
      return { settings: e.settings }
    case 'health':
      return { health: e.health }
    default:
      return {}
  }
}

export const useSennit = create<State>(() => initialState)

export const handleServerEvent = (e: ServerEvent): void => useSennit.setState((s) => applyServerEvent(s, e))

let disconnect: (() => void) | null = null

/** main.tsx hands over the function `connectEvents` returned, so a quit can stop reconnecting. */
export const setDisconnect = (fn: (() => void) | null): void => {
  disconnect = fn
}

export function markStopped(): void {
  disconnect?.()
  useSennit.setState({ stopped: true })
}
