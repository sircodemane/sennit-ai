import { describe, expect, it } from 'vitest'
import type { Feature, LiveSession, Task } from '../../shared/workflow.ts'
import { NOT_LIVE, RESUME_TEXT, STOPPED_DETAIL, nudgeText, step, type Ctx, type MachineState } from './machine.ts'

const T0 = '2026-12-08T00:00:00.000Z'
const NOW = '2026-12-08T12:00:00.000Z'

const feat = (over: Partial<Feature> = {}): Feature => ({
  id: 'f1', projectId: 'p1', title: 'F', slug: 'f', createdAt: T0, updatedAt: T0,
  phase: 'requirements', specVersion: 0, tasksEdited: false, planningSessionIds: [], ...over,
})
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ now: NOW, gates: { planReview: 'ask', taskReview: 'agent_then_human' }, ...over })
const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, sessions: [], reviews: [], ...over,
})
const live = (over: Partial<LiveSession> = {}): LiveSession => ({ kind: 'planning', toolCalled: false, followUpSent: false, ...over })
const state = (over: Partial<Feature> = {}, tasks: Task[] = []): MachineState => ({ feature: feat(over), tasks })
const running = (sessionId: string, over: Partial<LiveSession> = {}): MachineState =>
  state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId, ...over }) }, [task({ status: 'implementing' })])
const act = (action: Extract<Parameters<typeof step>[1], { type: 'action' }>['action']) => ({ type: 'action' as const, action })

describe('brief cases', () => {
  it('ignores a tool call from a session that is no longer live (Review Focus 1)', () => {
    const s = state({ phase: 'planning', live: live({ kind: 'planning', sessionId: 'new' }) })
    const r = step(s, { type: 'tasks_saved', sessionId: 'old', tasks: [task()] }, ctx())
    expect(r.reply).toEqual({ ok: false, error: NOT_LIVE })
    expect(r.state).toEqual(s)
  })
  it('ignores task-loop tool calls from a session that is not live', () => {
    const s = running('s1')
    expect(step(s, { type: 'task_finished', sessionId: 'old', summary: 'x' }, ctx())).toMatchObject({ state: s, reply: { ok: false, error: NOT_LIVE } })
    expect(step(s, { type: 'review_reported', sessionId: 'old', result: 'clean', issues: [] }, ctx())).toMatchObject({ state: s, reply: { ok: false, error: NOT_LIVE } })
  })
  it('plan it starts a planner; tasks saved waits at the plan review gate', () => {
    const a = step(state({ phase: 'requirements', specVersion: 1 }), act({ type: 'plan_it' }), ctx())
    expect(a.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
    const b = step(a.state, { type: 'session_started', sessionId: 'p1' }, ctx())
    expect(b.state.feature.planningSessionIds).toEqual(['p1'])
    const c = step(b.state, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()] }, ctx())
    expect(c.state.feature.phase).toBe('plan_review')
    expect(c.reply).toEqual({ ok: true, text: 'Saved 1 tasks. Stop here.' })
  })
  it('auto plan review goes straight to preparing', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
    const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()] }, ctx({ gates: { planReview: 'auto', taskReview: 'off' } }))
    expect(r.state.feature.phase).toBe('preparing')
    expect(r.effects).toEqual([{ kind: 'prepare' }])
  })
  it('a planner that stops without save_tasks needs you; a later save_tasks from it still counts', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
    const a = step(s, { type: 'turn_ended', sessionId: 'p1' }, ctx())
    expect(a.state.feature.blocked).toEqual({ reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'planning' })
    const b = step(a.state, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()] }, ctx())
    expect(b.state.feature.blocked).toBeUndefined()
    expect(b.state.feature.phase).toBe('plan_review')
  })
  it('re-plan asks before replacing hand-edited tasks', () => {
    const s = state({ phase: 'plan_review', tasksEdited: true }, [task()])
    const a = step(s, act({ type: 'replan' }), ctx())
    expect(a.error).toBe("You've edited the tasks. Confirm to replace them.")
    expect(a.state).toEqual(s)
    const b = step(s, act({ type: 'replan', confirmReplace: true }), ctx())
    expect(b.state.feature.phase).toBe('planning')
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
  })
  it('pause interrupts the live session; resume sends the standard message to it', () => {
    const p = step(running('s1'), act({ type: 'pause' }), ctx())
    expect(p.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }])
    expect(step(p.state, { type: 'turn_ended', sessionId: 's1' }, ctx()).state).toEqual(p.state)
    expect(step(p.state, act({ type: 'resume' }), ctx()).effects).toEqual([{ kind: 'send', sessionId: 's1', text: RESUME_TEXT }])
  })
  it('restart pauses agent work and blocks a half-made worktree (Review Focus 2)', () => {
    expect(step(running('s1'), { type: 'restarted' }, ctx()).state.feature.paused).toEqual({ resume: { kind: 'message', sessionId: 's1' } })
    const prep = step(state({ phase: 'preparing', setup: { status: 'running', command: 'npm i', output: '' } }), { type: 'restarted' }, ctx())
    expect(prep.state.feature.blocked).toMatchObject({ reason: 'setup_failed', retry: 'prepare' })
    expect(step(prep.state, act({ type: 'retry' }), ctx()).effects).toEqual([{ kind: 'prepare' }])
  })
  it('setup failure offers retry and continue anyway', () => {
    const s = state({ phase: 'preparing', setup: { status: 'running', command: 'npm i', output: '' } }, [task()])
    const a = step(s, { type: 'setup_finished', ok: false, output: 'boom' }, ctx())
    expect(a.state.feature.blocked).toMatchObject({ reason: 'setup_failed', retry: 'setup' })
    expect(step(a.state, act({ type: 'retry' }), ctx()).effects).toEqual([{ kind: 'run_setup' }])
    const b = step(a.state, act({ type: 'continue_anyway' }), ctx({ head: 'h1' }))
    expect(b.state.feature.phase).toBe('running')
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('sets updatedAt when something changed and leaves a no-op untouched', () => {
    const s = state({ phase: 'requirements', specVersion: 1 })
    expect(step(s, act({ type: 'plan_it' }), ctx()).state.feature.updatedAt).toBe(NOW)
    const r = step(s, { type: 'restarted' }, ctx())
    expect(r.state).toEqual(s)
    expect(r.state.feature.updatedAt).toBe(T0)
  })
  it('does not mutate its input', () => {
    const s = state({ phase: 'requirements', specVersion: 1 })
    const copy = structuredClone(s)
    step(s, act({ type: 'plan_it' }), ctx())
    expect(s).toEqual(copy)
  })
  it('nudgeText names the tool of the session role', () => {
    expect(nudgeText('requirements')).toBe('Please finish by calling mcp__sennit__save_spec.')
    expect(nudgeText('planning')).toBe('Please finish by calling mcp__sennit__save_tasks.')
    expect(nudgeText('implementer')).toBe('Please finish by calling mcp__sennit__finish_task.')
    expect(nudgeText('fixer')).toBe('Please finish by calling mcp__sennit__finish_task.')
    expect(nudgeText('reviewer')).toBe('Please finish by calling mcp__sennit__report_review.')
  })
})

describe('begin', () => {
  it('records the start head on the new live session', () => {
    const r = step(state({ phase: 'requirements', specVersion: 1 }), act({ type: 'plan_it' }), ctx({ head: 'abc' }))
    expect(r.state.feature.live).toEqual({ kind: 'planning', startHead: 'abc', toolCalled: false, followUpSent: false })
  })
  it('while paused, queues the start instead of starting', () => {
    const s = state({ phase: 'planning', blocked: { reason: 'session_failed', detail: 'x', retry: 'planning' }, live: live({ sessionId: 'p1' }), paused: { resume: { kind: 'none' } } })
    const r = step(s, act({ type: 'retry' }), ctx())
    expect(r.effects).toEqual([])
    expect(r.state.feature.live).toBeUndefined()
    expect(r.state.feature.paused).toEqual({ resume: { kind: 'start', session: 'planning' } })
  })
})

describe('coordinator rulings', () => {
  it('back_to_requirements clears paused', () => {
    const s = state({ phase: 'planning', requirementsSessionId: 'r1', paused: { resume: { kind: 'start', session: 'planning' } } })
    const r = step(s, act({ type: 'back_to_requirements' }), ctx())
    expect(r.state.feature.phase).toBe('requirements')
    expect(r.state.feature.paused).toBeUndefined()
  })
  it('tasks_saved while paused drops the stale resume message for the old planner', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), paused: { resume: { kind: 'message', sessionId: 'p1' } } })
    const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()] }, ctx())
    expect(r.state.feature.live).toBeUndefined()
    expect(r.state.feature.paused).toEqual({ resume: { kind: 'none' } })
  })
  it('retrying setup resets the setup record and runs it again', () => {
    const s = state({ phase: 'preparing', setup: { status: 'failed', command: 'npm i', output: 'boom' }, blocked: { reason: 'setup_failed', detail: 'boom', retry: 'setup' } })
    const r = step(s, act({ type: 'retry' }), ctx())
    expect(r.state.feature.setup).toEqual({ status: 'running', command: 'npm i', output: '' })
    expect(r.effects).toEqual([{ kind: 'run_setup' }])
    const p = state({ phase: 'preparing', setup: { status: 'failed', command: 'npm i', output: 'boom' }, blocked: { reason: 'setup_failed', detail: 'x', retry: 'prepare' } })
    expect(step(p, act({ type: 'retry' }), ctx()).state.feature.setup).toEqual({ status: 'failed', command: 'npm i', output: 'boom' })
  })
})

describe('table rows', () => {
  describe('session_started', () => {
    it('row 1: sets the requirements session id', () => {
      const r = step(state({ live: live({ kind: 'requirements' }) }), { type: 'session_started', sessionId: 'r1' }, ctx())
      expect(r.state.feature.live?.sessionId).toBe('r1')
      expect(r.state.feature.requirementsSessionId).toBe('r1')
    })
    it('row 1: appends a planning session id', () => {
      const r = step(state({ phase: 'planning', planningSessionIds: ['p0'], live: live() }), { type: 'session_started', sessionId: 'p1' }, ctx())
      expect(r.state.feature.planningSessionIds).toEqual(['p0', 'p1'])
      expect(r.state.feature.live?.sessionId).toBe('p1')
    })
    it('row 1: pushes a TaskSession for task kinds', () => {
      const s = state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', startHead: 'h0' }) }, [task({ status: 'implementing', pass: 2, round: 1 })])
      const r = step(s, { type: 'session_started', sessionId: 'i1' }, ctx())
      expect(r.state.tasks[0].sessions).toEqual([{ sessionId: 'i1', kind: 'implementer', pass: 2, round: 1, startHead: 'h0', at: NOW }])
      expect(r.state.feature.live?.sessionId).toBe('i1')
    })
    it('row 1: ignores any other session_started', () => {
      const s = running('s1')
      expect(step(s, { type: 'session_started', sessionId: 's2' }, ctx()).state).toEqual(s)
      const none = state({ phase: 'plan_review' })
      expect(step(none, { type: 'session_started', sessionId: 's2' }, ctx()).state).toEqual(none)
    })
  })

  describe('session_failed', () => {
    it('row 2: a failed planner needs you', () => {
      const r = step(state({ phase: 'planning', live: live({ sessionId: 'p1' }) }), { type: 'session_failed', sessionId: 'p1', error: 'boom' }, ctx())
      expect(r.state.feature.blocked).toEqual({ reason: 'session_failed', detail: 'boom', retry: 'planning' })
      expect(r.state.feature.live?.sessionId).toBe('p1')
    })
    it('row 2: a failed create (no id) while the live session has no id needs you', () => {
      const r = step(state({ phase: 'planning', live: live() }), { type: 'session_failed', error: 'no spawn' }, ctx())
      expect(r.state.feature.blocked).toEqual({ reason: 'session_failed', detail: 'no spawn', retry: 'planning' })
    })
    it('row 2: a failed task session marks the task', () => {
      const r = step(running('s1'), { type: 'session_failed', sessionId: 's1', error: 'boom' }, ctx())
      expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'session_failed', detail: 'boom', retry: 'implementer' } })
      expect(r.state.feature.blocked).toBeUndefined()
    })
    it('row 2: a failed requirements chat is ignored', () => {
      const s = state({ live: live({ kind: 'requirements', sessionId: 'r1' }) })
      expect(step(s, { type: 'session_failed', sessionId: 'r1', error: 'x' }, ctx()).state).toEqual(s)
    })
    it('row 2: while paused, the resume becomes none', () => {
      const s = running('s1', {})
      s.feature.paused = { resume: { kind: 'message', sessionId: 's1' } }
      const r = step(s, { type: 'session_failed', sessionId: 's1', error: 'x' }, ctx())
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'none' } })
      expect(r.state.tasks[0].status).toBe('needs_you')
    })
    it('row 2: ignored when the step already needs you, or for another session', () => {
      const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), blocked: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'planning' } })
      expect(step(s, { type: 'session_failed', sessionId: 'p1', error: 'x' }, ctx()).state).toEqual(s)
      const t = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
      expect(step(t, { type: 'session_failed', sessionId: 'p0', error: 'x' }, ctx()).state).toEqual(t)
      expect(step(t, { type: 'session_failed', error: 'x' }, ctx()).state).toEqual(t)
    })
  })

  describe('turn_ended', () => {
    it('row 3: a task session that stops without its tool needs you', () => {
      const r = step(running('s1'), { type: 'turn_ended', sessionId: 's1' }, ctx())
      expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'implementer' } })
    })
    it('row 3: ignored after the tool, for requirements, for another session, or when already needing you', () => {
      const called = running('s1', { toolCalled: true })
      expect(step(called, { type: 'turn_ended', sessionId: 's1' }, ctx()).state).toEqual(called)
      const req = state({ live: live({ kind: 'requirements', sessionId: 'r1' }) })
      expect(step(req, { type: 'turn_ended', sessionId: 'r1' }, ctx()).state).toEqual(req)
      const other = running('s1')
      expect(step(other, { type: 'turn_ended', sessionId: 's0' }, ctx()).state).toEqual(other)
      const stuck = step(running('s1'), { type: 'turn_ended', sessionId: 's1' }, ctx()).state
      expect(step(stuck, { type: 'turn_ended', sessionId: 's1' }, ctx()).state).toEqual(stuck)
    })
  })

  describe('spec_saved', () => {
    it('row 4: in requirements, saves the version and keeps the chat open', () => {
      const s = state({ specVersion: 1, live: live({ kind: 'requirements', sessionId: 'r1' }) })
      const r = step(s, { type: 'spec_saved', sessionId: 'r1', version: 2 }, ctx())
      expect(r.state.feature.specVersion).toBe(2)
      expect(r.state.feature.live?.toolCalled).toBe(false)
      expect(r.reply).toEqual({ ok: true, text: 'Spec saved as version 2. The person moves on with Plan it when ready; you can keep talking and save again.' })
    })
    it('row 4: in requirements, a session that is not live is refused', () => {
      const s = state({ live: live({ kind: 'requirements', sessionId: 'r1' }) })
      const r = step(s, { type: 'spec_saved', sessionId: 'r0', version: 2 }, ctx())
      expect(r.reply).toEqual({ ok: false, error: NOT_LIVE })
      expect(r.state).toEqual(s)
    })
    it('row 5: in another phase, the spec cannot change', () => {
      const s = state({ phase: 'plan_review', requirementsSessionId: 'r1' })
      const r = step(s, { type: 'spec_saved', sessionId: 'r1', version: 2 }, ctx())
      expect(r.reply).toEqual({ ok: false, error: "The spec can't change now: the feature is plan_review. Ask the person to go back to requirements first." })
      expect(r.state).toEqual(s)
    })
  })

  describe('plan_it', () => {
    it('row 6: needs a saved spec', () => {
      const s = state({ specVersion: 0 })
      const r = step(s, act({ type: 'plan_it' }), ctx())
      expect(r.error).toBe('Save a spec first.')
      expect(r.state).toEqual(s)
      expect(r.effects).toEqual([])
    })
    it('row 6: moves to planning and starts a planner', () => {
      const r = step(state({ specVersion: 3, live: live({ kind: 'requirements', sessionId: 'r1' }) }), act({ type: 'plan_it' }), ctx())
      expect(r.state.feature.phase).toBe('planning')
      expect(r.state.feature.live).toMatchObject({ kind: 'planning', toolCalled: false })
      expect(r.state.feature.live?.sessionId).toBeUndefined()
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
    })
  })

  describe('tasks_saved', () => {
    it('row 7: stores the tasks, clears the edit flag and the live session', () => {
      const s = state({ phase: 'planning', tasksEdited: true, live: live({ sessionId: 'p1' }) }, [task({ id: 'old' })])
      const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task(), task({ id: 't2', order: 2 })] }, ctx())
      expect(r.state.tasks.map((t) => t.id)).toEqual(['t1', 't2'])
      expect(r.state.feature).toMatchObject({ phase: 'plan_review', tasksEdited: false })
      expect(r.state.feature.live).toBeUndefined()
      expect(r.effects).toEqual([])
      expect(r.reply).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
    })
  })

  describe('replan', () => {
    it('row 8: interrupts a running planner and starts a new one', () => {
      const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), blocked: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'planning' } })
      const r = step(s, act({ type: 'replan' }), ctx())
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 'p1' }, { kind: 'start_session', session: 'planning' }])
      expect(r.state.feature.blocked).toBeUndefined()
      expect(r.state.feature.phase).toBe('planning')
      expect(r.state.feature.live).toMatchObject({ kind: 'planning', toolCalled: false })
      expect(r.state.feature.live?.sessionId).toBeUndefined()
    })
    it('row 8: does not interrupt a planner without a session id or one that is done', () => {
      expect(step(state({ phase: 'planning', live: live() }), act({ type: 'replan' }), ctx()).effects).toEqual([{ kind: 'start_session', session: 'planning' }])
      expect(step(state({ phase: 'planning', live: live({ sessionId: 'p1', toolCalled: true }) }), act({ type: 'replan' }), ctx()).effects)
        .toEqual([{ kind: 'start_session', session: 'planning' }])
    })
    it('row 8: replaces unedited tasks without asking', () => {
      const r = step(state({ phase: 'plan_review' }, [task()]), act({ type: 'replan' }), ctx())
      expect(r.error).toBeUndefined()
      expect(r.state.feature.phase).toBe('planning')
    })
  })

  describe('back_to_requirements', () => {
    it('row 9: interrupts the planner and reopens the requirements chat', () => {
      const s = state({ phase: 'planning', requirementsSessionId: 'r1', live: live({ sessionId: 'p1' }), blocked: { reason: 'session_failed', detail: 'x', retry: 'planning' } })
      const r = step(s, act({ type: 'back_to_requirements' }), ctx())
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 'p1' }])
      expect(r.state.feature.phase).toBe('requirements')
      expect(r.state.feature.blocked).toBeUndefined()
      expect(r.state.feature.live).toEqual({ kind: 'requirements', sessionId: 'r1', toolCalled: false, followUpSent: false })
    })
    it('row 9: from plan review there is nothing to interrupt', () => {
      const r = step(state({ phase: 'plan_review', requirementsSessionId: 'r1' }, [task()]), act({ type: 'back_to_requirements' }), ctx())
      expect(r.effects).toEqual([])
      expect(r.state.feature.phase).toBe('requirements')
    })
  })

  describe('start', () => {
    it('row 10: moves to preparing', () => {
      const r = step(state({ phase: 'plan_review' }, [task()]), act({ type: 'start' }), ctx())
      expect(r.state.feature.phase).toBe('preparing')
      expect(r.effects).toEqual([{ kind: 'prepare' }])
    })
    it('row 10: needs at least one task', () => {
      const s = state({ phase: 'plan_review' })
      const r = step(s, act({ type: 'start' }), ctx())
      expect(r.error).toBeTruthy()
      expect(r.state).toEqual(s)
    })
  })

  const wt = { branch: 'sennit/f', path: '/w', sessionCwd: '/w', baseCommit: 'b0' }
  describe('worktree_ready', () => {
    it('row 11: with a setup command, runs it', () => {
      const r = step(state({ phase: 'preparing' }, [task()]), { type: 'worktree_ready', worktree: wt, setupCommand: 'npm i' }, ctx())
      expect(r.state.feature.worktree).toEqual(wt)
      expect(r.state.feature.setup).toEqual({ status: 'running', command: 'npm i', output: '' })
      expect(r.state.feature.phase).toBe('preparing')
      expect(r.effects).toEqual([{ kind: 'run_setup' }])
    })
    it('row 11: without one, starts the first task', () => {
      const r = step(state({ phase: 'preparing' }, [task()]), { type: 'worktree_ready', worktree: wt }, ctx({ head: 'b0' }))
      expect(r.state.feature.phase).toBe('running')
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', startCommit: 'b0' })
      expect(r.state.feature.live).toMatchObject({ kind: 'implementer', taskId: 't1', startHead: 'b0' })
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    })
  })

  describe('setup_finished', () => {
    const prep = () => state({ phase: 'preparing', worktree: wt, setup: { status: 'running', command: 'npm i', output: '' } }, [task()])
    it('row 12: ok stores the output and starts the run', () => {
      const r = step(prep(), { type: 'setup_finished', ok: true, output: 'done' }, ctx())
      expect(r.state.feature.setup).toEqual({ status: 'ok', command: 'npm i', output: 'done' })
      expect(r.state.feature.phase).toBe('running')
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    })
    it('row 12: failure blocks with the last 20 lines', () => {
      const output = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n')
      const r = step(prep(), { type: 'setup_finished', ok: false, output }, ctx())
      expect(r.state.feature.setup?.status).toBe('failed')
      expect(r.state.feature.blocked).toEqual({
        reason: 'setup_failed', detail: Array.from({ length: 20 }, (_, i) => `line ${i + 11}`).join('\n'), retry: 'setup',
      })
      expect(r.state.feature.phase).toBe('preparing')
      expect(r.effects).toEqual([])
    })
  })

  it('row 13: prepare_failed blocks with retry prepare', () => {
    const r = step(state({ phase: 'preparing' }), { type: 'prepare_failed', error: 'no git' }, ctx())
    expect(r.state.feature.blocked).toEqual({ reason: 'setup_failed', detail: 'no git', retry: 'prepare' })
  })

  describe('retry while preparing', () => {
    it('row 14: retry prepare clears the block and prepares again', () => {
      const r = step(state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'x', retry: 'prepare' } }), act({ type: 'retry' }), ctx())
      expect(r.state.feature.blocked).toBeUndefined()
      expect(r.effects).toEqual([{ kind: 'prepare' }])
    })
    it('row 14: retry setup clears the block and runs setup again', () => {
      const r = step(state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'x', retry: 'setup' } }), act({ type: 'retry' }), ctx())
      expect(r.state.feature.blocked).toBeUndefined()
      expect(r.effects).toEqual([{ kind: 'run_setup' }])
    })
    it('row 14: refused when not blocked', () => {
      const s = state({ phase: 'preparing' })
      const r = step(s, act({ type: 'retry' }), ctx())
      expect(r.error).toBe("retry isn't possible while the feature is preparing.")
      expect(r.state).toEqual(s)
    })
  })

  describe('continue_anyway', () => {
    it('row 15: after a failed setup, starts the run', () => {
      const s = state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'x', retry: 'setup' } }, [task()])
      const r = step(s, act({ type: 'continue_anyway' }), ctx())
      expect(r.state.feature.blocked).toBeUndefined()
      expect(r.state.feature.phase).toBe('running')
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    })
    it('row 15: with no tasks left the feature is done', () => {
      const s = state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'x', retry: 'setup' } }, [task({ status: 'approved' })])
      const r = step(s, act({ type: 'continue_anyway' }), ctx())
      expect(r.state.feature.phase).toBe('done')
      expect(r.effects).toEqual([])
    })
    it('row 15: refused when the block is a failed prepare', () => {
      const s = state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'x', retry: 'prepare' } })
      expect(step(s, act({ type: 'continue_anyway' }), ctx())).toMatchObject({ state: s, error: "continue_anyway isn't possible while the feature is preparing." })
    })
  })

  it('row 16: retry while planning is blocked starts a new planner', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), blocked: { reason: 'session_failed', detail: 'x', retry: 'planning' } })
    const r = step(s, act({ type: 'retry' }), ctx())
    expect(r.state.feature.blocked).toBeUndefined()
    expect(r.state.feature.live).toMatchObject({ kind: 'planning', toolCalled: false })
    expect(r.state.feature.live?.sessionId).toBeUndefined()
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
  })

  describe('pause', () => {
    it('row 17: refused while the session is starting', () => {
      const s = state({ phase: 'planning', live: live() })
      expect(step(s, act({ type: 'pause' }), ctx())).toMatchObject({ state: s, error: 'Sennit is starting a session; try again in a moment.' })
    })
    it('row 17: interrupts a working planner', () => {
      const r = step(state({ phase: 'planning', live: live({ sessionId: 'p1' }) }), act({ type: 'pause' }), ctx())
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 'p1' }])
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'message', sessionId: 'p1' } })
    })
    it('row 17: with nothing working, pauses with nothing to resume', () => {
      const r = step(running('s1', { toolCalled: true }), act({ type: 'pause' }), ctx())
      expect(r.effects).toEqual([])
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'none' } })
      const idle = step(state({ phase: 'running' }), act({ type: 'pause' }), ctx())
      expect(idle.state.feature.paused).toEqual({ resume: { kind: 'none' } })
    })
  })

  it('row 18: pause in another phase is refused', () => {
    for (const phase of ['requirements', 'plan_review', 'preparing', 'done'] as const) {
      const s = state({ phase })
      expect(step(s, act({ type: 'pause' }), ctx())).toMatchObject({ state: s, error: 'Only a planning or running feature can be paused.' })
    }
  })

  describe('resume', () => {
    it('row 19: message sends the resume text and reopens the tool', () => {
      const s = running('s1')
      s.feature.paused = { resume: { kind: 'message', sessionId: 's1' } }
      const r = step(s, act({ type: 'resume' }), ctx())
      expect(r.effects).toEqual([{ kind: 'send', sessionId: 's1', text: RESUME_TEXT }])
      expect(r.state.feature.paused).toBeUndefined()
      expect(r.state.feature.live?.toolCalled).toBe(false)
    })
    it('row 19: start begins the queued session', () => {
      const s = state({ phase: 'running', paused: { resume: { kind: 'start', session: 'implementer', taskId: 't1' } } }, [task({ status: 'implementing' })])
      const r = step(s, act({ type: 'resume' }), ctx({ head: 'h2' }))
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
      expect(r.state.feature.paused).toBeUndefined()
      expect(r.state.feature.live).toEqual({ kind: 'implementer', taskId: 't1', startHead: 'h2', toolCalled: false, followUpSent: false })
    })
    it('row 19: refused when not paused; pause refused when already paused', () => {
      const s = running('s1')
      expect(step(s, act({ type: 'resume' }), ctx())).toMatchObject({ state: s, effects: [], error: 'The feature is not paused.' })
      s.feature.paused = { resume: { kind: 'none' } }
      expect(step(s, act({ type: 'pause' }), ctx())).toMatchObject({ state: s, effects: [], error: 'The feature is already paused.' })
    })
    it('row 19: none just unpauses', () => {
      const r = step(state({ phase: 'running', paused: { resume: { kind: 'none' } } }), act({ type: 'resume' }), ctx())
      expect(r.effects).toEqual([])
      expect(r.state.feature.paused).toBeUndefined()
    })
  })

  describe('restarted while planning or running', () => {
    it('row 20: a working session is paused to be messaged', () => {
      const r = step(state({ phase: 'planning', live: live({ sessionId: 'p1' }) }), { type: 'restarted' }, ctx())
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'message', sessionId: 'p1' } })
      expect(r.effects).toEqual([])
    })
    it('row 20: a session that never started is queued to start', () => {
      const s = state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1' }) }, [task({ status: 'implementing' })])
      const r = step(s, { type: 'restarted' }, ctx())
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'start', session: 'implementer', taskId: 't1' } })
      expect(r.state.feature.live).toBeUndefined()
    })
    it('row 20: a feature already paused, or with a finished session, is left alone', () => {
      const paused = running('s1')
      paused.feature.paused = { resume: { kind: 'none' } }
      expect(step(paused, { type: 'restarted' }, ctx()).state).toEqual(paused)
      const done = running('s1', { toolCalled: true })
      expect(step(done, { type: 'restarted' }, ctx()).state).toEqual(done)
    })
  })

  describe('restarted while preparing', () => {
    it('row 21: marks a running setup failed and blocks', () => {
      const r = step(state({ phase: 'preparing', setup: { status: 'running', command: 'npm i', output: 'x' } }), { type: 'restarted' }, ctx())
      expect(r.state.feature.setup?.status).toBe('failed')
      expect(r.state.feature.blocked).toEqual({ reason: 'setup_failed', detail: 'Sennit restarted while preparing the worktree.', retry: 'prepare' })
    })
    it('row 21: keeps an existing block', () => {
      const s = state({ phase: 'preparing', blocked: { reason: 'setup_failed', detail: 'old', retry: 'setup' } })
      expect(step(s, { type: 'restarted' }, ctx()).state).toEqual(s)
    })
  })

  it('ruling 2: restarted in requirements, plan_review and done changes nothing', () => {
    for (const phase of ['requirements', 'plan_review', 'done'] as const) {
      const s = state({ phase, live: live({ kind: 'requirements', sessionId: 'r1' }) })
      const r = step(s, { type: 'restarted' }, ctx())
      expect(r.state).toEqual(s)
      expect(r.effects).toEqual([])
    }
  })

  describe('nudge', () => {
    it('row 22: sends the nudge to a session that stopped without finishing', () => {
      const stuck = step(running('s1'), { type: 'turn_ended', sessionId: 's1' }, ctx()).state
      const r = step(stuck, act({ type: 'nudge' }), ctx())
      expect(r.effects).toEqual([{ kind: 'send', sessionId: 's1', text: nudgeText('implementer') }])
      expect(r.state).toEqual(stuck)
    })
    it('row 22: nudges a planner too', () => {
      const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), blocked: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'planning' } })
      expect(step(s, act({ type: 'nudge' }), ctx()).effects).toEqual([{ kind: 'send', sessionId: 'p1', text: nudgeText('planning') }])
    })
    it('row 22: otherwise there is nothing to nudge', () => {
      expect(step(running('s1'), act({ type: 'nudge' }), ctx()).error).toBe('Nothing to nudge.')
      const failed = step(running('s1'), { type: 'session_failed', sessionId: 's1', error: 'x' }, ctx()).state
      expect(step(failed, act({ type: 'nudge' }), ctx()).error).toBe('Nothing to nudge.')
    })
  })

  it('row 23: other actions in the wrong phase are refused', () => {
    const cases: [Parameters<typeof act>[0], Feature['phase']][] = [
      [{ type: 'plan_it' }, 'planning'], [{ type: 'replan' }, 'requirements'], [{ type: 'back_to_requirements' }, 'running'],
      [{ type: 'start' }, 'planning'], [{ type: 'retry' }, 'requirements'], [{ type: 'continue_anyway' }, 'running'],
    ]
    for (const [action, phase] of cases) {
      const s = state({ phase, specVersion: 1 }, [task()])
      const r = step(s, act(action), ctx())
      expect(r.error).toBe(`${action.type} isn't possible while the feature is ${phase}.`)
      expect(r.state).toEqual(s)
      expect(r.effects).toEqual([])
    }
  })
})
