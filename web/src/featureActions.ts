import { useCallback, useRef, useState } from 'react'
import { featureAttention } from '../../shared/workflow.ts'
import type { FeatureAction, FeatureView } from '../../shared/workflow.ts'
import { errorMessage, post } from './api.ts'
import { showSession } from './sessionActions.ts'
import { handleServerEvent, useSennit } from './store.ts'
import type { FeaturePane } from './store.ts'

const last = <T>(list: readonly T[]): T | undefined => list[list.length - 1]

/** The session the feature is on now: the live one, else the latest task session, else the latest planner, else requirements. */
export function followedSession(f: FeatureView): string | undefined {
  if (f.live?.sessionId) return f.live.sessionId
  const ran = [...f.tasks].sort((a, b) => a.order - b.order).filter((t) => t.sessions.length > 0)
  return last(last(ran)?.sessions ?? [])?.sessionId ?? last(f.planningSessionIds) ?? f.requirementsSessionId
}

/** The chat shown beside a pane, if it has one. */
export function chatSessionFor(f: FeatureView, pane: FeaturePane): string | undefined {
  switch (pane.kind) {
    case 'live':
      return followedSession(f)
    case 'session':
      return pane.sessionId
    case 'task': {
      if (pane.tab !== 'implementer') return undefined
      const t = f.tasks.find((x) => x.id === pane.taskId)
      return last(t?.sessions.filter((s) => s.kind === 'implementer' || s.kind === 'fixer') ?? [])?.sessionId
    }
    default:
      return undefined
  }
}

/** Select a feature on a pane (live by default), with the pane's chat loaded and marked seen. */
export function showFeature(featureId: string, pane: FeaturePane = { kind: 'live' }): void {
  const f = useSennit.getState().features[featureId]
  // A picked session needs nothing from the feature, which may not have reached the store yet.
  const chat = pane.kind === 'session' ? pane.sessionId : f ? chatSessionFor(f, pane) : undefined
  useSennit.setState({ view: 'main', selectedFeatureId: featureId, featurePane: pane, selectedSessionId: chat ?? null })
  if (chat !== undefined) showSession(chat)
}

/**
 * Keeps a live pane on what the feature is doing: the chat follows the feature's session, and a task reaching your
 * review opens its diff. A pane the person chose (a session, the spec, the plan, a task) never moves on its own.
 * Returns the function that stops watching.
 */
export function watchFeatureLive(): () => void {
  return useSennit.subscribe((s, prev) => {
    const id = s.selectedFeatureId
    if (id === null || s.featurePane.kind !== 'live') return
    const f = s.features[id]
    const before = prev.features[id]
    // Only a change to the feature already on screen: selecting it set the chat itself (showFeature).
    if (!f || !before || f === before || prev.selectedFeatureId !== id) return
    const attention = featureAttention(f)
    if (attention?.kind === 'task_review' && attention.taskId !== undefined) {
      const wasInReview = before.tasks.find((t) => t.id === attention.taskId)?.status === 'your_review'
      if (!wasInReview) {
        showFeature(id, { kind: 'task', taskId: attention.taskId, tab: 'diff' })
        return
      }
    }
    const chat = chatSessionFor(f, s.featurePane)
    if (chat === undefined || chat === s.selectedSessionId || chat === chatSessionFor(before, s.featurePane)) return
    useSennit.setState({ selectedSessionId: chat })
    showSession(chat)
  })
}

/** Ask the server to act on a feature; the returned view is applied at once, before the event stream echoes it. */
export async function postFeatureAction(featureId: string, action: FeatureAction): Promise<FeatureView> {
  const feature = await post<FeatureView>(`/api/features/${encodeURIComponent(featureId)}/act`, action)
  handleServerEvent({ type: 'feature.updated', feature })
  return feature
}

/** One feature action at a time: `act` resolves `true` on success, or `false` with the server's text in `error`. */
export function useFeatureAct(featureId: string): {
  act: (a: FeatureAction) => Promise<boolean>
  busy: boolean
  error: string | null
  clearError: () => void
} {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const act = useCallback(
    async (a: FeatureAction): Promise<boolean> => {
      if (inFlight.current) return false
      inFlight.current = true
      setBusy(true)
      setError(null)
      try {
        await postFeatureAction(featureId, a)
        return true
      } catch (err) {
        setError(errorMessage(err))
        return false
      } finally {
        inFlight.current = false
        setBusy(false)
      }
    },
    [featureId],
  )
  const clearError = useCallback(() => setError(null), [])
  return { act, busy, error, clearError }
}
