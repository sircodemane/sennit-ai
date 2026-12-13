// @vitest-environment jsdom
import { act as actHook, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '../../shared/types.ts'
import type { TaskSession } from '../../shared/workflow.ts'
import * as api from './api.ts'
import { chatSessionFor, followedSession, showFeature, useFeatureAct, watchFeatureLive } from './featureActions.ts'
import { selectSession } from './sessionActions.ts'
import { handleServerEvent, initialState, useSennit } from './store.ts'
import type { FeaturePane } from './store.ts'
import { featureView, task } from './test/features.ts'

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id, projectId: 'p1', title: id, cwd: '/x', model: 'm', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00Z', lastActiveAt: '2026-01-01T00:00:00Z', state: 'idle', openDecisions: 0, liveTasks: [], ...over,
})
const run = (sessionId: string, kind: TaskSession['kind']): TaskSession => ({ sessionId, kind, pass: 1, round: 0, startHead: 'h', at: '2026-01-01T00:00:00Z' })

beforeEach(() => {
  useSennit.setState({ ...initialState })
  vi.spyOn(api, 'get').mockResolvedValue([])
  vi.spyOn(api, 'post').mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('followedSession', () => {
  const full = featureView({
    requirementsSessionId: 'req',
    planningSessionIds: ['plan1', 'plan2'],
    tasks: [task({ id: 't2', order: 2, sessions: [run('impl2', 'implementer'), run('rev2', 'reviewer')] }), task({ id: 't1', order: 1, sessions: [run('impl1', 'implementer')] }), task({ id: 't3', order: 3 })],
    live: { kind: 'implementer', taskId: 't3', sessionId: 'live', toolCalled: false, followUpSent: false },
  })

  it('follows the live session first', () => {
    expect(followedSession(full)).toBe('live')
  })

  it('then the latest session of the last task that has one', () => {
    expect(followedSession({ ...full, live: undefined })).toBe('rev2')
    expect(followedSession({ ...full, live: { kind: 'implementer', taskId: 't3', toolCalled: false, followUpSent: false } })).toBe('rev2')
  })

  it('then the latest planner, then requirements', () => {
    expect(followedSession({ ...full, live: undefined, tasks: [] })).toBe('plan2')
    expect(followedSession({ ...full, live: undefined, tasks: [], planningSessionIds: [] })).toBe('req')
    expect(followedSession(featureView())).toBeUndefined()
  })
})

describe('chatSessionFor', () => {
  const f = featureView({
    live: { kind: 'reviewer', taskId: 't1', sessionId: 'live', toolCalled: false, followUpSent: false },
    tasks: [task({ sessions: [run('impl', 'implementer'), run('rev', 'reviewer'), run('fix', 'fixer'), run('rev2', 'reviewer')] })],
  })

  it('maps each pane to its chat', () => {
    expect(chatSessionFor(f, { kind: 'live' })).toBe('live')
    expect(chatSessionFor(f, { kind: 'session', sessionId: 'picked' })).toBe('picked')
    expect(chatSessionFor(f, { kind: 'spec' })).toBeUndefined()
    expect(chatSessionFor(f, { kind: 'plan' })).toBeUndefined()
    expect(chatSessionFor(f, { kind: 'task', taskId: 't1', tab: 'diff' })).toBeUndefined()
    expect(chatSessionFor(f, { kind: 'task', taskId: 't1', tab: 'review' })).toBeUndefined()
    expect(chatSessionFor(f, { kind: 'task', taskId: 'nope', tab: 'implementer' })).toBeUndefined()
  })

  it('the implementer tab picks the last fixer over an earlier implementer', () => {
    expect(chatSessionFor(f, { kind: 'task', taskId: 't1', tab: 'implementer' })).toBe('fix')
  })
})

describe('selecting', () => {
  it('opens a workflow session inside its feature', () => {
    useSennit.setState({
      features: { f1: featureView() },
      sessions: { s1: session('s1', { workflow: { featureId: 'f1', role: 'implementer', kind: 'implementer', taskId: 't1' } }) },
    })
    selectSession('s1')
    const s = useSennit.getState()
    expect(s.selectedFeatureId).toBe('f1')
    expect(s.featurePane).toEqual({ kind: 'session', sessionId: 's1' })
    expect(s.selectedSessionId).toBe('s1')
    expect(api.post).toHaveBeenCalledWith('/api/sessions/s1/viewed', {})
  })

  it('opens a workflow session whose feature has not arrived yet', () => {
    useSennit.setState({ sessions: { s1: session('s1', { workflow: { featureId: 'f9', role: 'planning', kind: 'planning' } }) } })
    selectSession('s1')
    const s = useSennit.getState()
    expect(s.selectedFeatureId).toBe('f9')
    expect(s.selectedSessionId).toBe('s1')
    expect(api.get).toHaveBeenCalledWith('/api/sessions/s1/events')
  })

  it('selecting a plain session leaves the feature view', () => {
    useSennit.setState({ features: { f1: featureView() }, sessions: { s1: session('s1') }, selectedFeatureId: 'f1' })
    selectSession('s1')
    const s = useSennit.getState()
    expect(s.selectedFeatureId).toBeNull()
    expect(s.selectedSessionId).toBe('s1')
    expect(s.view).toBe('main')
  })

  it('showFeature selects the feature on its live chat and loads it', () => {
    useSennit.setState({ view: 'settings', features: { f1: featureView({ requirementsSessionId: 'req' }) } })
    showFeature('f1')
    const s = useSennit.getState()
    expect(s.view).toBe('main')
    expect(s.selectedFeatureId).toBe('f1')
    expect(s.featurePane).toEqual({ kind: 'live' })
    expect(s.selectedSessionId).toBe('req')
    expect(api.get).toHaveBeenCalledWith('/api/sessions/req/events')
    expect(api.post).toHaveBeenCalledWith('/api/sessions/req/viewed', {})
  })

  it('showFeature closes the narrow panel when the feature changes, and keeps it on the same feature', () => {
    useSennit.setState({ features: { f1: featureView(), f2: featureView({ id: 'f2' }) }, selectedFeatureId: 'f1', panelOpen: true })
    showFeature('f1', { kind: 'plan' })
    expect(useSennit.getState().panelOpen).toBe(true)
    showFeature('f2', { kind: 'plan' })
    expect(useSennit.getState().panelOpen).toBe(false)
  })

  it('showFeature closes a plugin opened on its own or beside another session, and keeps one beside the feature chat', () => {
    useSennit.setState({ features: { f1: featureView({ requirementsSessionId: 'req' }) } })
    useSennit.setState({ openPlugin: { pluginId: 'a', projectId: 'p1', besideSessionId: null } })
    showFeature('f1')
    expect(useSennit.getState().openPlugin).toBeNull()
    useSennit.setState({ openPlugin: { pluginId: 'a', projectId: 'p1', besideSessionId: 'other' } })
    showFeature('f1')
    expect(useSennit.getState().openPlugin).toBeNull()
    const beside = { pluginId: 'a', projectId: 'p1', besideSessionId: 'req' }
    useSennit.setState({ openPlugin: beside })
    showFeature('f1')
    expect(useSennit.getState().openPlugin).toEqual(beside)
  })

  it('showFeature with a pane that has no chat clears the chat', () => {
    useSennit.setState({ selectedSessionId: 'x', features: { f1: featureView({ requirementsSessionId: 'req' }) } })
    showFeature('f1', { kind: 'spec' })
    expect(useSennit.getState().selectedSessionId).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('watchFeatureLive', () => {
  const live = (sessionId: string) => ({ kind: 'implementer' as const, taskId: 't1', sessionId, toolCalled: false, followUpSent: false })
  let stop: () => void
  beforeEach(() => {
    stop = watchFeatureLive()
  })
  afterEach(() => stop())

  it('follows the live session while the pane is live', () => {
    useSennit.setState({ features: { f1: featureView({ live: live('a') }) } })
    showFeature('f1')
    expect(useSennit.getState().selectedSessionId).toBe('a')
    handleServerEvent({ type: 'feature.updated', feature: featureView({ live: live('b') }) })
    expect(useSennit.getState().selectedSessionId).toBe('b')
    expect(api.post).toHaveBeenCalledWith('/api/sessions/b/viewed', {})
  })

  it('does not move a session the person picked', () => {
    useSennit.setState({ features: { f1: featureView({ live: live('a') }) } })
    showFeature('f1', { kind: 'session', sessionId: 'a' })
    handleServerEvent({ type: 'feature.updated', feature: featureView({ live: live('b') }) })
    expect(useSennit.getState().selectedSessionId).toBe('a')
    expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'a' })
  })

  it('opens the diff when a task reaches your review', () => {
    const tasks = [task({ status: 'approved' }), task({ id: 't2', order: 2, status: 'agent_review' })]
    useSennit.setState({ features: { f1: featureView({ live: live('a'), tasks }) } })
    showFeature('f1')
    handleServerEvent({ type: 'feature.updated', feature: featureView({ tasks: [tasks[0]!, { ...tasks[1]!, status: 'your_review' }] }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't2', tab: 'diff' })
  })

  it('returns to live after a review and opens the next task review', () => {
    const t1 = task({ id: 't1', status: 'implementing', sessions: [run('i1', 'implementer')] })
    const t2 = task({ id: 't2', order: 2 })
    useSennit.setState({ features: { f1: featureView({ live: live('i1'), tasks: [t1, t2] }) } })
    showFeature('f1')
    expect(useSennit.getState().selectedSessionId).toBe('i1')
    handleServerEvent({ type: 'feature.updated', feature: featureView({ tasks: [{ ...t1, status: 'your_review' }, t2] }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't1', tab: 'diff' })
    // Approved (here or in another tab): back to following, on t2's implementer.
    const t2Running = { ...t2, status: 'implementing' as const, sessions: [run('i2', 'implementer')] }
    handleServerEvent({
      type: 'feature.updated',
      feature: featureView({ live: { ...live('i2'), taskId: 't2' }, tasks: [{ ...t1, status: 'approved' }, t2Running] }),
    })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
    expect(useSennit.getState().selectedSessionId).toBe('i2')
    expect(api.post).toHaveBeenCalledWith('/api/sessions/i2/viewed', {})
    handleServerEvent({ type: 'feature.updated', feature: featureView({ tasks: [{ ...t1, status: 'approved' }, { ...t2Running, status: 'your_review' }] }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't2', tab: 'diff' })
  })

  it('returns to live after Request changes and follows the new implementer', () => {
    const t1 = task({ id: 't1', status: 'your_review', sessions: [run('i1', 'implementer')] })
    useSennit.setState({ features: { f1: featureView({ tasks: [t1] }) } })
    showFeature('f1', { kind: 'task', taskId: 't1', tab: 'diff' })
    const pass2 = { ...run('i1b', 'implementer'), pass: 2 }
    handleServerEvent({
      type: 'feature.updated',
      feature: featureView({ live: live('i1b'), tasks: [{ ...t1, status: 'implementing', pass: 2, sessions: [...t1.sessions, pass2] }] }),
    })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
    expect(useSennit.getState().selectedSessionId).toBe('i1b')
  })

  it('returns to live when a stuck task is dealt with', () => {
    const t1 = task({ id: 't1', status: 'needs_you', sessions: [run('i1', 'implementer')] })
    useSennit.setState({ features: { f1: featureView({ tasks: [t1] }) } })
    showFeature('f1', { kind: 'task', taskId: 't1', tab: 'implementer' })
    handleServerEvent({ type: 'feature.updated', feature: featureView({ tasks: [{ ...t1, status: 'skipped' }] }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
  })

  it('leaves a task pane alone while its task stays out of review', () => {
    const t0 = task({ id: 't0', status: 'approved', startCommit: 'abc' })
    const t1 = task({ id: 't1', order: 2, status: 'implementing' })
    useSennit.setState({ features: { f1: featureView({ live: live('a'), tasks: [t0, t1] }) } })
    showFeature('f1', { kind: 'task', taskId: 't0', tab: 'diff' })
    handleServerEvent({ type: 'feature.updated', feature: featureView({ live: live('b'), tasks: [t0, { ...t1, status: 'agent_review' }] }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't0', tab: 'diff' })
    expect(useSennit.getState().selectedSessionId).toBeNull()
  })

  it('leaves a task pane alone while its task stays in review', () => {
    const t1 = task({ id: 't1', status: 'your_review' })
    useSennit.setState({ features: { f1: featureView({ live: live('a'), tasks: [t1] }) } })
    showFeature('f1', { kind: 'task', taskId: 't1', tab: 'review' })
    handleServerEvent({ type: 'feature.updated', feature: featureView({ live: live('b'), tasks: [t1], title: 'Renamed' }) })
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't1', tab: 'review' })
  })

  it.each<FeaturePane>([{ kind: 'spec' },{ kind: 'plan' }, { kind: 'task', taskId: 't0', tab: 'review' }])(
    'leaves a $kind pane alone when a review opens',
    (pane) => {
      const tasks = [task({ status: 'agent_review' })]
      useSennit.setState({ features: { f1: featureView({ live: live('a'), tasks }) } })
      showFeature('f1', pane)
      handleServerEvent({ type: 'feature.updated', feature: featureView({ live: live('b'), tasks: [{ ...tasks[0]!, status: 'your_review' }] }) })
      expect(useSennit.getState().featurePane).toEqual(pane)
      expect(useSennit.getState().selectedSessionId).toBeNull()
    },
  )
})

describe('useFeatureAct', () => {
  it('returns true and applies the view on success', async () => {
    useSennit.setState({ features: { f1: featureView({ phase: 'requirements' }) } })
    const post = vi.spyOn(api, 'post').mockResolvedValue(featureView({ phase: 'planning' }))
    const { result } = renderHook(() => useFeatureAct('f1'))
    let ok: boolean | undefined
    await actHook(async () => {
      ok = await result.current.act({ type: 'plan_it' })
    })
    expect(ok).toBe(true)
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'plan_it' })
    expect(useSennit.getState().features.f1?.phase).toBe('planning')
    expect(result.current.busy).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('returns false with the server text on an error', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'Save a spec first.'))
    const { result } = renderHook(() => useFeatureAct('f1'))
    let ok: boolean | undefined
    await actHook(async () => {
      ok = await result.current.act({ type: 'plan_it' })
    })
    expect(ok).toBe(false)
    expect(result.current.error).toBe('Save a spec first.')
    actHook(() => result.current.clearError())
    expect(result.current.error).toBeNull()
  })

  it('runs one action at a time', async () => {
    let resolve!: (v: unknown) => void
    const post = vi.spyOn(api, 'post').mockReturnValue(new Promise((r) => (resolve = r)))
    const { result } = renderHook(() => useFeatureAct('f1'))
    let first!: Promise<boolean>
    actHook(() => {
      first = result.current.act({ type: 'pause' })
    })
    expect(result.current.busy).toBe(true)
    let second: boolean | undefined
    await actHook(async () => {
      second = await result.current.act({ type: 'resume' })
    })
    expect(second).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
    await actHook(async () => {
      resolve(featureView())
      await first
    })
    expect(result.current.busy).toBe(false)
  })
})
