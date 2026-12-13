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

/**
 * Select a feature on a pane (live by default), with the pane's chat loaded and marked seen. Moving to another feature
 * closes the narrow task panel; a caller that wants it open sets `panelOpen` after.
 */
export function showFeature(featureId: string, pane: FeaturePane = { kind: 'live' }): void {
  const { features, selectedFeatureId } = useSennit.getState()
  const f = features[featureId]
  // A picked session needs nothing from the feature, which may not have reached the store yet.
  const chat = pane.kind === 'session' ? pane.sessionId : f ? chatSessionFor(f, pane) : undefined
  useSennit.setState((s) => ({
    view: 'main',
    openPlugin: chat !== undefined && s.openPlugin?.besideSessionId === chat ? s.openPlugin : null,
    selectedFeatureId: featureId,
    featurePane: pane,
    selectedSessionId: chat ?? null,
    ...(selectedFeatureId !== featureId ? { panelOpen: false } : {}),
  }))
  if (chat !== undefined) showSession(chat)
}

/** A link in the task panel: show its pane and close the narrow overlay so the pane can be seen. */
export function openFromPanel(featureId: string, pane: FeaturePane): void {
  showFeature(featureId, pane)
  useSennit.setState({ panelOpen: false })
}

const waitsOnYou = (status: string | undefined): boolean => status === 'your_review' || status === 'needs_you'

/**
 * Keeps a live pane on what the feature is doing: the chat follows the feature's session, and a task reaching your
 * review opens its diff. A task pane on a task waiting for you goes back to live once that task moves on (approved,
 * skipped, sent back for changes — here or in another tab). Any other pane the person chose never moves on its own.
 * Returns the function that stops watching.
 */
export function watchFeatureLive(): () => void {
  return useSennit.subscribe((s, prev) => {
    const id = s.selectedFeatureId
    if (id === null) return
    const f = s.features[id]
    const before = prev.features[id]
    // Only a change to the feature already on screen: selecting it set the chat itself (showFeature).
    if (!f || !before || f === before || prev.selectedFeatureId !== id) return
    const pane = s.featurePane
    if (pane.kind === 'task') {
      const was = before.tasks.find((t) => t.id === pane.taskId)?.status
      const now = f.tasks.find((t) => t.id === pane.taskId)?.status
      if (!waitsOnYou(was) || waitsOnYou(now)) return
      // The same update may already have put the next task in your review.
      const next = featureAttention(f)
      showFeature(id, next?.kind === 'task_review' && next.taskId !== undefined ? { kind: 'task', taskId: next.taskId, tab: 'diff' } : { kind: 'live' })
      return
    }
    if (pane.kind !== 'live') return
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
