import { create } from 'zustand'
import type { Decision, EventEnvelope, Health, ProjectInfo, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'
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
  loading: {},
  selectedSessionId: null,
  features: {},
  selectedFeatureId: null,
  featurePane: { kind: 'live' },
  panelOpen: false,
  askEdit: null,
  agentPanel: null,
  featureNotice: null,
  view: 'main',
  connection: 'connecting',
  stopped: false,
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = record
  return rest
}

/** Pure: what changes in `state` when the server says `e`. Unknown or redundant events return `{}`. */
export function applyServerEvent(state: State, e: ServerEvent): Partial<State> {
  switch (e.type) {
    case 'snapshot': {
      const sessions = Object.fromEntries(e.snapshot.sessions.map((s) => [s.id, s]))
      const features = Object.fromEntries(e.snapshot.features.map((f) => [f.id, f]))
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
        loading: {},
        selectedSessionId: !featureGone && state.selectedSessionId !== null && state.selectedSessionId in sessions ? state.selectedSessionId : null,
        features,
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
      if (!loaded || loaded.some((x) => x.seq === e.envelope.seq)) return {}
      return { events: { ...state.events, [e.sessionId]: [...loaded, e.envelope] } }
    }
    case 'session.updated':
      return { sessions: { ...state.sessions, [e.session.id]: e.session } }
    case 'session.removed':
      return {
        sessions: without(state.sessions, e.sessionId),
        events: without(state.events, e.sessionId),
        loading: without(state.loading, e.sessionId),
        decisions: state.decisions.filter((d) => d.sessionId !== e.sessionId),
        ...(state.selectedSessionId === e.sessionId ? { selectedSessionId: null } : {}),
      }
    case 'decision.opened':
      return state.decisions.some((d) => d.id === e.decision.id) ? {} : { decisions: [...state.decisions, e.decision] }
    case 'decision.closed':
      return { decisions: state.decisions.filter((d) => d.id !== e.id) }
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
