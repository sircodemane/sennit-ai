import { create } from 'zustand'
import type { Decision, EventEnvelope, Health, ProjectInfo, ServerEvent, SessionSummary, Settings } from '../../shared/types.ts'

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
        selectedSessionId: state.selectedSessionId !== null && state.selectedSessionId in sessions ? state.selectedSessionId : null,
      }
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
