import { useEffect } from 'react'
import type { Decision } from '../../shared/types.ts'
import { watchAgentPanel } from './agentPanel.ts'
import { watchFeatureLive } from './featureActions.ts'
import { featureCards } from './featureLabels.ts'
import { selectSession, watchViewed } from './sessionActions.ts'
import { useSennit } from './store.ts'
import type { State } from './store.ts'

/** What needs you: open decisions plus features waiting on you. */
export const attentionCount = (s: State): number => s.decisions.length + s.pluginAsks.length + featureCards(s.features).length

/** The tab title: the number of things that need you in front of the name. */
export const titleFor = (openCount: number): string => (openCount > 0 ? `(${openCount}) Sennit` : 'Sennit')

/** Asks the browser for notification permission (Settings calls this when the toggle is turned on). */
export async function requestDesktopPermission(): Promise<NotificationPermission> {
  if (typeof Notification === 'undefined') return 'denied'
  return Notification.requestPermission()
}

function notify(decision: Decision, state: State): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  if (!state.settings?.notifications.desktop || !document.hidden) return
  const title = state.sessions[decision.sessionId]?.title ?? 'A session'
  const n = new Notification(`${title}: ${decision.toolName} needs you`)
  n.onclick = () => {
    window.focus()
    selectSession(decision.sessionId)
    n.close()
  }
}

/**
 * Keeps the tab title current and raises a desktop notification for each decision that opens after the first snapshot.
 * Decisions that were already open at load or reconnect are remembered without notifying. A snapshot is recognised by
 * the decision list changing in the same update as the settings (only a snapshot does that).
 */
export function watchAttention(): () => void {
  const seen = new Set<string>()
  const remember = (s: State) => {
    seen.clear()
    for (const d of s.decisions) seen.add(d.id)
  }
  const apply = (s: State) => {
    document.title = titleFor(attentionCount(s))
  }
  const initial = useSennit.getState()
  if (initial.settings !== null) remember(initial)
  apply(initial)
  return useSennit.subscribe((s, prev) => {
    if (s.decisions.length !== prev.decisions.length || s.pluginAsks.length !== prev.pluginAsks.length || s.features !== prev.features) apply(s)
    if (s.decisions === prev.decisions) return
    if (prev.settings === null || s.settings !== prev.settings) {
      remember(s)
      return
    }
    for (const d of s.decisions) {
      if (seen.has(d.id)) continue
      seen.add(d.id)
      notify(d, s)
    }
  })
}

/**
 * Mount once, in App: the tab title, notifications, marking the session on screen viewed (R20), keeping a live
 * feature pane on what the feature is doing, and closing the agent panel when the screen changes.
 */
export function useAttention(): void {
  useEffect(() => watchAttention(), [])
  useEffect(() => watchViewed(), [])
  useEffect(() => watchFeatureLive(), [])
  useEffect(() => watchAgentPanel(), [])
}
