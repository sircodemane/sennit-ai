import { describe, expect, it } from 'vitest'
import type {
  ApplyCallsAsk, AssessorRun, Feature, LiveSession, NewFeatureAsk, PendingRequest, Task, TaskLink, TaskRequestAsk,
} from '../../shared/workflow.ts'
import type { DepState } from './deps.ts'
import type { AssessmentReport } from './tools.ts'
import {
  ASSESSED_REPLY, ASSESSOR_STOPPED, DIRTY, FINISHED_REPLY, PARKED_REPLY, REQUESTED_REPLY, TELL_RUNNING, HANDED_TO_PERSON, LINK_LEAK, NOT_LIVE, NO_COMMITS, REPLAN_DEPENDENTS, RESUME_TEXT, REVIEW_REPLY,
  REVIEW_ROUND_LIMIT, STOPPED_DETAIL, WORKTREE_DETAIL, nudgeText, step, type Ctx, type MachineState,
} from './machine.ts'

const T0 = '2026-12-08T00:00:00.000Z'
const NOW = '2026-12-08T12:00:00.000Z'

const feat = (over: Partial<Feature> = {}): Feature => ({
  id: 'f1', projectId: 'p1', title: 'F', slug: 'f', createdAt: T0, updatedAt: T0,
  phase: 'requirements', specVersion: 0, tasksEdited: false, planningSessionIds: [], ...over,
})
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ now: NOW, gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, ...over })
const task = (over: Partial<Task> = {}): Task => ({
  id: 't1', order: 1, title: 'T', now: 'n', want: 'w', doneWhen: 'd', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...over,
})
const live = (over: Partial<LiveSession> = {}): LiveSession => ({ kind: 'planning', toolCalled: false, followUpSent: false, ...over })
const state = (over: Partial<Feature> = {}, tasks: Task[] = []): MachineState => ({ feature: feat(over), tasks })
const running = (sessionId: string, over: Partial<LiveSession> = {}): MachineState =>
  state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId, ...over }) }, [task({ status: 'implementing' })])
const act = (action: Extract<Parameters<typeof step>[1], { type: 'action' }>['action']) => ({ type: 'action' as const, action })

describe('brief cases', () => {
  it('ignores a tool call from a session that is no longer live (Review Focus 1)', () => {
    const s = state({ phase: 'planning', live: live({ kind: 'planning', sessionId: 'new' }) })
    const r = step(s, { type: 'tasks_saved', sessionId: 'old', tasks: [task()], seq: 1 }, ctx())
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
    const c = step(b.state, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 1 }, ctx())
    expect(c.state.feature.phase).toBe('plan_review')
    expect(c.reply).toEqual({ ok: true, text: 'Saved 1 tasks. Stop here.' })
  })
  it('auto plan review goes straight to preparing', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
    const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 1 }, ctx({ gates: { planReview: 'auto', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' } }))
    expect(r.state.feature.phase).toBe('preparing')
    expect(r.effects).toEqual([{ kind: 'prepare' }])
  })
  it('a planner that stops without save_tasks needs you; a later save_tasks from it still counts', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
    const a = step(s, { type: 'turn_ended', sessionId: 'p1' }, ctx())
    expect(a.state.feature.blocked).toEqual({ reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'planning' })
    const b = step(a.state, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 1 }, ctx())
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
  it('restart pauses agent work and blocks a half-made clone (Review Focus 2)', () => {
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
  it('tasks_saved while paused drops the stale resume message for the old planner (now: unpauses, Task 7 fix 2)', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), paused: { resume: { kind: 'message', sessionId: 'p1' } } })
    const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 1 }, ctx())
    expect(r.state.feature.live).toBeUndefined()
    expect(r.state.feature.paused).toBeUndefined()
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
      const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task(), task({ id: 't2', order: 2 })], seq: 2 }, ctx())
      expect(r.state.tasks.map((t) => t.id)).toEqual(['t1', 't2'])
      expect(r.state.feature).toMatchObject({ phase: 'plan_review', tasksEdited: false })
      expect(r.state.feature.live).toBeUndefined()
      expect(r.effects).toEqual([])
      expect(r.reply).toEqual({ ok: true, text: 'Saved 2 tasks. Stop here.' })
    })
    it('records the task number the plan reached as taskSeq', () => {
      const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }) })
      const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 5 }, ctx())
      expect(r.state.feature.taskSeq).toBe(5)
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
  describe('clone_ready', () => {
    it('row 11: with a setup command, runs it', () => {
      const r = step(state({ phase: 'preparing' }, [task()]), { type: 'clone_ready', clone: wt, setupCommand: 'npm i' }, ctx())
      expect(r.state.feature.clone).toEqual(wt)
      expect(r.state.feature.setup).toEqual({ status: 'running', command: 'npm i', output: '' })
      expect(r.state.feature.phase).toBe('preparing')
      expect(r.effects).toEqual([{ kind: 'run_setup' }])
    })
    it('row 11: without one, starts the first task', () => {
      const r = step(state({ phase: 'preparing' }, [task()]), { type: 'clone_ready', clone: wt }, ctx({ head: 'b0' }))
      expect(r.state.feature.phase).toBe('running')
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', startCommit: 'b0' })
      expect(r.state.feature.live).toMatchObject({ kind: 'implementer', taskId: 't1', startHead: 'b0' })
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    })
  })

  describe('setup_finished', () => {
    const prep = () => state({ phase: 'preparing', clone: wt, setup: { status: 'running', command: 'npm i', output: '' } }, [task()])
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

  it('prepare_failed with a reason blocks with that reason', () => {
    const r = step(state({ phase: 'preparing' }), { type: 'prepare_failed', error: 'who?', reason: 'git_identity_missing' }, ctx())
    expect(r.state.feature.blocked).toEqual({ reason: 'git_identity_missing', detail: 'who?', retry: 'prepare' })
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
      expect(r.state.feature.blocked).toEqual({ reason: 'setup_failed', detail: 'Sennit restarted while preparing the clone.', retry: 'prepare' })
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

// ---- Task 7: the task runner ----

type TaskReview = Ctx['gates']['taskReview']
const gates = (taskReview: TaskReview): Ctx['gates'] => ({ planReview: 'ask', taskReview, pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' })
/** Task t1 implementing (or the given tasks), its implementer (or fixer) live as `sessionId` since `head`. */
const runningAfterStart = (sessionId: string, o: { head: string; kind?: 'implementer' | 'fixer' }, tasks?: Task[]): MachineState =>
  state(
    { phase: 'running', live: live({ kind: o.kind ?? 'implementer', taskId: 't1', sessionId, startHead: o.head }) },
    tasks ?? [task({ status: o.kind === 'fixer' ? 'fixing' : 'implementing', startCommit: o.head })],
  )
const started = (s: MachineState, sessionId: string): MachineState => step(s, { type: 'session_started', sessionId }, ctx()).state
/** Task t1 in agent review, round `round`, its reviewer live as `sessionId`. */
const reviewing = (sessionId: string, round = 1, tasks: Task[] = []): MachineState =>
  state(
    { phase: 'running', live: live({ kind: 'reviewer', taskId: 't1', sessionId, startHead: 'c1' }) },
    [task({ status: 'agent_review', round, startCommit: 'c0' }), ...tasks],
  )
const important = { file: 'a', problem: 'bug', severity: 'important' as const }
const minor = { file: 'a', problem: 'nit', severity: 'minor' as const }
const finish = (sessionId: string, summary = 'did it') => ({ type: 'task_finished' as const, sessionId, summary })
const report = (sessionId: string, issues: { file: string; problem: string; severity: 'important' | 'minor' }[] = []) =>
  ({ type: 'review_reported' as const, sessionId, result: issues.length ? 'issues' as const : 'clean' as const, issues })
const t2 = () => task({ id: 't2', order: 2 })

describe('task runner: brief cases', () => {
  it('a clean implementer hands over to the agent reviewer, then to you', () => {
    const s = runningAfterStart('s1', { head: 'c0' })
    let r = step(s, { type: 'task_finished', sessionId: 's1', summary: 'did it' }, ctx({ head: 'c1', clean: true }))
    expect(r.reply).toEqual({ ok: true, text: FINISHED_REPLY })
    expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 1, summary: 'did it' })
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'reviewer', taskId: 't1' }])
    r = step(started(r.state, 'rv1'), { type: 'review_reported', sessionId: 'rv1', result: 'clean', issues: [{ file: 'a', problem: 'nit', severity: 'minor' }] }, ctx({ head: 'c1' }))
    expect(r.state.tasks[0].status).toBe('your_review')
    expect(r.state.tasks[0].reviews[0]).toMatchObject({ result: 'clean', important: 0, minor: 1 })
  })
  it('nothing committed: one error reply, then needs you', () => {
    const s = runningAfterStart('s1', { head: 'c0' })
    const a = step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'c0', clean: true }))
    expect(a.reply).toEqual({ ok: false, error: NO_COMMITS })
    const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'c0', clean: true }))
    expect(b.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'nothing_committed', retry: 'implementer' } })
  })
  it('three reviews with important issues stop and ask', () => {
    let r = step(runningAfterStart('i1', { head: 'c0' }), finish('i1'), ctx({ head: 'c1', clean: true }))
    for (let round = 1; round <= 3; round++) {
      expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round })
      r = step(started(r.state, `rv${round}`), report(`rv${round}`, [important]), ctx({ head: `c${round}` }))
      if (round < 3) {
        expect(r.state.tasks[0].status).toBe('fixing')
        expect(r.effects).toEqual([{ kind: 'write_review', taskId: 't1', review: expect.objectContaining({ round }) }, { kind: 'start_session', session: 'fixer', taskId: 't1', review: r.effects[0].kind === 'write_review' ? r.effects[0].review : undefined }])
        r = step(started(r.state, `fx${round}`), finish(`fx${round}`), ctx({ head: `c${round + 1}`, clean: true }))
      }
    }
    expect(r.state.tasks[0]).toMatchObject({
      status: 'needs_you', round: 3,
      needsYou: { reason: 'review_limit', detail: 'Three agent reviews in a row found important issues', retry: 'reviewer' },
    })
    expect(r.state.tasks[0].reviews).toHaveLength(3)
    // Retry carries on counting, so no earlier review is overwritten, and allows three more rounds.
    let again = step(r.state, act({ type: 'retry', taskId: 't1' }), ctx({ head: 'c3' }))
    expect(again.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 4, roundBase: 3 })
    expect(again.state.tasks[0].needsYou).toBeUndefined()
    expect(again.effects).toEqual([{ kind: 'start_session', session: 'reviewer', taskId: 't1' }])
    for (let round = 4; round <= 6; round++) {
      expect(again.state.tasks[0]).toMatchObject({ status: 'agent_review', round })
      again = step(started(again.state, `rv${round}`), report(`rv${round}`, [important]), ctx({ head: `c${round}` }))
      expect(again.effects[0]).toMatchObject({ kind: 'write_review', review: { pass: 1, round } })
      if (round < 6) again = step(started(again.state, `fx${round}`), finish(`fx${round}`), ctx({ head: `c${round + 1}`, clean: true }))
    }
    expect(again.state.tasks[0]).toMatchObject({ status: 'needs_you', round: 6, needsYou: { reason: 'review_limit' } })
    expect(again.state.tasks[0].reviews.map((x) => x.file)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `t1-1-${n}.json`))
  })
  it('a task saved before roundBase existed counts its rounds from 0', () => {
    const s = reviewing('rv1', REVIEW_ROUND_LIMIT)
    delete (s.tasks[0] as Partial<Task>).roundBase
    const r = step(s, report('rv1', [important]), ctx({ head: 'c2' }))
    expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'review_limit' } })
  })
  it('request changes starts a fresh implementer with the note and resets rounds', () => {
    const s = state({ phase: 'running' }, [task({ status: 'your_review', round: 5, roundBase: 3 })])
    const r = step(s, act({ type: 'request_changes', taskId: 't1', note: '  rename it  ' }), ctx({ head: 'c4' }))
    expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', pass: 2, round: 0, roundBase: 0, note: 'rename it' })
    expect(r.state.feature.live).toEqual({ kind: 'implementer', taskId: 't1', startHead: 'c4', toolCalled: false, followUpSent: false })
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('approve records the end commit and starts the next task from it', () => {
    const s = state({ phase: 'running' }, [task({ status: 'your_review', startCommit: 'c0' }), t2()])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'c5' }))
    expect(r.state.tasks[0]).toMatchObject({ status: 'approved', endCommit: 'c5' })
    expect(r.state.tasks[1]).toMatchObject({ status: 'implementing', startCommit: 'c5' })
    expect(r.effects).toEqual([{ kind: 'push' }, { kind: 'start_session', session: 'implementer', taskId: 't2' }])
  })
  it('the last approval finishes the feature', () => {
    const s = state({ phase: 'running' }, [task({ status: 'approved' }), task({ id: 't2', order: 2, status: 'your_review' })])
    const r = step(s, act({ type: 'approve', taskId: 't2' }), ctx({ head: 'c9' }))
    expect(r.state.feature.phase).toBe('done')
    expect(r.state.feature.live).toBeUndefined()
    expect(r.effects).toEqual([{ kind: 'push' }])
  })
  it('follows a gate change made mid-run (Review Focus 5)', () => {
    const r = step(reviewing('rv1', 1, [t2()]), report('rv1'), ctx({ head: 'c1', gates: gates('off') }))
    expect(r.state.tasks[0]).toMatchObject({ status: 'approved', endCommit: 'c1' })
    expect(r.state.tasks[1].status).toBe('implementing')
    expect(r.effects.at(-1)).toEqual({ kind: 'start_session', session: 'implementer', taskId: 't2' })
  })
  it('task review off approves straight after the commit check', () => {
    const s = runningAfterStart('s1', { head: 'c0' }, [task({ status: 'implementing', startCommit: 'c0' }), t2()])
    const r = step(s, finish('s1'), ctx({ head: 'c1', clean: true, gates: gates('off') }))
    expect(r.reply).toEqual({ ok: true, text: FINISHED_REPLY })
    expect(r.state.tasks[0]).toMatchObject({ status: 'approved', endCommit: 'c1', round: 0 })
    expect(r.state.tasks[1]).toMatchObject({ status: 'implementing', startCommit: 'c1' })
    expect(r.effects).toEqual([{ kind: 'push' }, { kind: 'start_session', session: 'implementer', taskId: 't2' }])
  })
  it('skip moves on and keeps the commits', () => {
    const s = state({ phase: 'running' }, [task({ status: 'needs_you', needsYou: { reason: 'session_failed', detail: 'x', retry: 'implementer' } }), t2()])
    const r = step(s, act({ type: 'skip', taskId: 't1' }), ctx({ head: 'c3' }))
    expect(r.state.tasks[0]).toMatchObject({ status: 'skipped', endCommit: 'c3' })
    expect(r.state.tasks[0].needsYou).toBeUndefined()
    expect(r.state.tasks[1]).toMatchObject({ status: 'implementing', startCommit: 'c3' })
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't2' }])
  })
})

describe('task runner: table rows', () => {
  describe('task_finished', () => {
    it('row T1: commits and a clean tree store the summary and go to the agent reviewer (agent gate)', () => {
      const r = step(runningAfterStart('s1', { head: 'c0' }), finish('s1', 'sum'), ctx({ head: 'c1', clean: true, gates: gates('agent') }))
      expect(r.reply).toEqual({ ok: true, text: FINISHED_REPLY })
      expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 1, summary: 'sum' })
      expect(r.state.feature.live).toEqual({ kind: 'reviewer', taskId: 't1', startHead: 'c1', toolCalled: false, followUpSent: false })
    })
    it('row T1: the human gate hands straight to you', () => {
      const r = step(runningAfterStart('s1', { head: 'c0' }), finish('s1'), ctx({ head: 'c1', clean: true, gates: gates('human') }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'your_review', round: 0 })
      expect(r.state.feature.live).toBeUndefined()
      expect(r.effects).toEqual([])
    })
    it('row T1: a fixer that finishes starts the next review round', () => {
      const s = runningAfterStart('f1', { head: 'c1', kind: 'fixer' })
      s.tasks[0].round = 1
      const r = step(s, finish('f1'), ctx({ head: 'c2', clean: true }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 2 })
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'reviewer', taskId: 't1' }])
    })
    it('row T1: a task that needed you and then finishes clears needsYou and sets its status', () => {
      const stuck = step(runningAfterStart('s1', { head: 'c0' }), { type: 'turn_ended', sessionId: 's1' }, ctx()).state
      const r = step(stuck, finish('s1'), ctx({ head: 'c1', clean: true, gates: gates('human') }))
      expect(r.state.tasks[0].status).toBe('your_review')
      expect(r.state.tasks[0].needsYou).toBeUndefined()
    })
    it('row T1: no new commits replies NO_COMMITS once, keeping the follow-up and the summary', () => {
      const r = step(runningAfterStart('s1', { head: 'c0' }), finish('s1', 'sum'), ctx({ head: 'c0', clean: true }))
      expect(r.reply).toEqual({ ok: false, error: NO_COMMITS })
      expect(r.state.feature.live).toMatchObject({ followUpSent: true, toolCalled: false })
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', summary: 'sum' })
      expect(r.effects).toEqual([])
    })
    it('row T1: commits with a dirty tree replies DIRTY', () => {
      const r = step(runningAfterStart('s1', { head: 'c0' }), finish('s1'), ctx({ head: 'c1', clean: false }))
      expect(r.reply).toEqual({ ok: false, error: DIRTY })
      expect(r.state.feature.live?.followUpSent).toBe(true)
    })
    it('row T1: the follow-up reply puts a task that needed you back to work', () => {
      const s = runningAfterStart('f1', { head: 'c0', kind: 'fixer' },
        [task({ status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'fixer' } })])
      const r = step(s, finish('f1'), ctx({ head: 'c0', clean: true }))
      expect(r.state.tasks[0].status).toBe('fixing')
      expect(r.state.tasks[0].needsYou).toBeUndefined()
    })
    it('row T1: after the follow-up, uncommitted changes hand over to the person', () => {
      const s = runningAfterStart('f1', { head: 'c0', kind: 'fixer' })
      s.feature.live!.followUpSent = true
      const r = step(s, finish('f1'), ctx({ head: 'c1', clean: false }))
      expect(r.reply).toEqual({ ok: true, text: HANDED_TO_PERSON })
      expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'nothing_committed', detail: 'Uncommitted changes were left', retry: 'fixer' } })
      expect(r.state.feature.live).toMatchObject({ sessionId: 'f1', toolCalled: true })
    })
    it('row T1: after the follow-up, no commits says nothing was committed', () => {
      const s = runningAfterStart('s1', { head: 'c0' })
      s.feature.live!.followUpSent = true
      const r = step(s, finish('s1'), ctx({ head: 'c0', clean: true }))
      expect(r.state.tasks[0].needsYou).toEqual({ reason: 'nothing_committed', detail: 'Nothing was committed', retry: 'implementer' })
    })
    it('row T1: a reviewer calling finish_task is not live for it', () => {
      const s = reviewing('rv1')
      expect(step(s, finish('rv1'), ctx({ head: 'c2', clean: true }))).toMatchObject({ state: s, reply: { ok: false, error: NOT_LIVE } })
    })
  })

  describe('review_reported', () => {
    it('row T2: writes the review, records a summary and replies', () => {
      const s = reviewing('rv1', 2)
      s.tasks[0].pass = 3
      const issues = [important, minor, minor]
      const r = step(s, report('rv1', issues), ctx({ head: 'c2' }))
      expect(r.reply).toEqual({ ok: true, text: REVIEW_REPLY })
      expect(r.effects[0]).toEqual({ kind: 'write_review', taskId: 't1', review: { pass: 3, round: 2, sessionId: 'rv1', result: 'issues', issues, at: NOW } })
      expect(r.state.tasks[0].reviews).toEqual([{ pass: 3, round: 2, result: 'issues', important: 1, minor: 2, file: 't1-3-2.json' }])
    })
    it('row T2: important issues under the limit start a fixer', () => {
      const r = step(reviewing('rv1', REVIEW_ROUND_LIMIT - 1), report('rv1', [important]), ctx({ head: 'c2' }))
      expect(r.state.tasks[0].status).toBe('fixing')
      expect(r.state.feature.live).toEqual({ kind: 'fixer', taskId: 't1', startHead: 'c2', toolCalled: false, followUpSent: false })
      const review = { pass: 1, round: REVIEW_ROUND_LIMIT - 1, sessionId: 'rv1', result: 'issues', issues: [important], at: NOW }
      expect(r.effects).toEqual([{ kind: 'write_review', taskId: 't1', review }, { kind: 'start_session', session: 'fixer', taskId: 't1', review }])
    })
    it('row T2: important issues at the limit need you', () => {
      const r = step(reviewing('rv1', REVIEW_ROUND_LIMIT), report('rv1', [important]), ctx({ head: 'c2' }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'review_limit', detail: 'Three agent reviews in a row found important issues', retry: 'reviewer' } })
      expect(r.effects).toHaveLength(1)
    })
    it('row T2: no important issues go to you under agent_then_human and human', () => {
      for (const g of ['agent_then_human', 'human'] as const) {
        const r = step(reviewing('rv1', 1, [t2()]), report('rv1', [minor]), ctx({ head: 'c2', gates: gates(g) }))
        expect(r.state.tasks[0].status).toBe('your_review')
        expect(r.state.tasks[1].status).toBe('waiting')
        expect(r.state.feature.live).toBeUndefined()
      }
    })
    it('row T2: no important issues approve under agent and off', () => {
      for (const g of ['agent', 'off'] as const) {
        const r = step(reviewing('rv1', 1, [t2()]), report('rv1'), ctx({ head: 'c2', gates: gates(g) }))
        expect(r.state.tasks[0]).toMatchObject({ status: 'approved', endCommit: 'c2' })
        expect(r.state.tasks[1]).toMatchObject({ status: 'implementing', startCommit: 'c2' })
      }
    })
    it('row T2: a reviewer that needed you and then reports sets the status again', () => {
      const s = reviewing('rv1')
      s.tasks[0].status = 'needs_you'
      s.tasks[0].needsYou = { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'reviewer' }
      const r = step(s, report('rv1'), ctx({ head: 'c2', gates: gates('agent_then_human') }))
      expect(r.state.tasks[0].status).toBe('your_review')
      expect(r.state.tasks[0].needsYou).toBeUndefined()
    })
    it('row T2: an implementer calling report_review is not live for it', () => {
      const s = runningAfterStart('s1', { head: 'c0' })
      expect(step(s, report('s1'), ctx())).toMatchObject({ state: s, reply: { ok: false, error: NOT_LIVE } })
    })
  })

  describe('approve', () => {
    it('row T3: approve anyway from needs you', () => {
      const s = state({ phase: 'running', live: live({ kind: 'reviewer', taskId: 't1', sessionId: 'rv3', toolCalled: true }) },
        [task({ status: 'needs_you', needsYou: { reason: 'review_limit', detail: 'x', retry: 'reviewer' } }), t2()])
      const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'c7' }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'approved', endCommit: 'c7' })
      expect(r.state.tasks[0].needsYou).toBeUndefined()
      expect(r.state.feature.live).toMatchObject({ kind: 'implementer', taskId: 't2' })
      expect(r.effects).toEqual([{ kind: 'push' }, { kind: 'start_session', session: 'implementer', taskId: 't2' }])
    })
    it('row T3: while paused, the next task is queued to start on resume', () => {
      const s = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, [task({ status: 'your_review' }), t2()])
      const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'c1' }))
      expect(r.effects).toEqual([{ kind: 'push' }])
      expect(r.state.feature.paused).toEqual({ resume: { kind: 'start', session: 'implementer', taskId: 't2' } })
      expect(r.state.tasks[1].status).toBe('implementing')
    })
  })

  describe('request_changes', () => {
    it('row T4: needs a note', () => {
      const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
      for (const note of ['', '   ']) {
        expect(step(s, act({ type: 'request_changes', taskId: 't1', note }), ctx())).toMatchObject({ state: s, effects: [], error: 'Say what should change.' })
      }
    })
    it("row T4: interrupts the task's live session that has not called its tool", () => {
      const s = runningAfterStart('s1', { head: 'c0' },
        [task({ status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'implementer' } })])
      const r = step(s, act({ type: 'request_changes', taskId: 't1', note: 'x' }), ctx({ head: 'c0' }))
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }, { kind: 'start_session', session: 'implementer', taskId: 't1' }])
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', pass: 2, round: 0, note: 'x' })
      expect(r.state.tasks[0].needsYou).toBeUndefined()
    })
    it('row T4: does not interrupt a session that already called its tool', () => {
      const s = runningAfterStart('s1', { head: 'c0', kind: 'fixer' },
        [task({ status: 'needs_you', needsYou: { reason: 'nothing_committed', detail: 'x', retry: 'fixer' } })])
      s.feature.live!.toolCalled = true
      const r = step(s, act({ type: 'request_changes', taskId: 't1', note: 'x' }), ctx({ head: 'c0' }))
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    })
  })

  describe('skip', () => {
    it('row T5: interrupts as above, and the last skip finishes the feature', () => {
      const s = runningAfterStart('s1', { head: 'c0' }, [task({ status: 'needs_you', needsYou: { reason: 'session_failed', detail: 'x', retry: 'implementer' } })])
      const r = step(s, act({ type: 'skip', taskId: 't1' }), ctx({ head: 'c0' }))
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }, { kind: 'push' }])
      expect(r.state.tasks[0]).toMatchObject({ status: 'skipped', endCommit: 'c0' })
      expect(r.state.feature.phase).toBe('done')
      expect(r.state.feature.live).toBeUndefined()
    })
    it('row T5: skip from your review', () => {
      const r = step(state({ phase: 'running' }, [task({ status: 'your_review' })]), act({ type: 'skip', taskId: 't1' }), ctx({ head: 'c2' }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'skipped', endCommit: 'c2' })
    })
  })

  describe('retry with a task', () => {
    const stuck = (retry: 'implementer' | 'fixer' | 'reviewer'): MachineState => state(
      { phase: 'running', live: live({ kind: retry, taskId: 't1', sessionId: 's1', startHead: 'c0' }) },
      [task({ status: 'needs_you', round: 2, needsYou: { reason: 'session_failed', detail: 'x', retry } })],
    )
    it('row T6: retry an implementer', () => {
      const r = step(stuck('implementer'), act({ type: 'retry', taskId: 't1' }), ctx({ head: 'c1' }))
      expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }, { kind: 'start_session', session: 'implementer', taskId: 't1' }])
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', round: 2 })
      expect(r.state.tasks[0].needsYou).toBeUndefined()
      expect(r.state.feature.live).toEqual({ kind: 'implementer', taskId: 't1', startHead: 'c1', toolCalled: false, followUpSent: false })
    })
    it('row T6: retry a fixer', () => {
      const r = step(stuck('fixer'), act({ type: 'retry', taskId: 't1' }), ctx({ head: 'c1' }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'fixing', round: 2 })
      expect(r.effects.at(-1)).toEqual({ kind: 'start_session', session: 'fixer', taskId: 't1' })
    })
    it('row T6: retry a reviewer restarts the round limit without reusing a round', () => {
      const r = step(stuck('reviewer'), act({ type: 'retry', taskId: 't1' }), ctx({ head: 'c1' }))
      expect(r.state.tasks[0]).toMatchObject({ status: 'agent_review', round: 3, roundBase: 2 })
      expect(r.effects.at(-1)).toEqual({ kind: 'start_session', session: 'reviewer', taskId: 't1' })
    })
    it('row T6: retry is only for a task that needs you', () => {
      const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
      expect(step(s, act({ type: 'retry', taskId: 't1' }), ctx())).toMatchObject({ state: s, effects: [], error: "Task t1 is your_review; that isn't possible now." })
    })
  })

  it('row T7: task actions on another status, or an unknown task, are refused', () => {
    const actions = [
      { type: 'approve', taskId: 't1' }, { type: 'request_changes', taskId: 't1', note: 'x' }, { type: 'skip', taskId: 't1' }, { type: 'retry', taskId: 't1' },
    ] as const
    for (const status of ['waiting', 'implementing', 'agent_review', 'fixing', 'approved', 'skipped'] as const) {
      const s = state({ phase: 'running' }, [task({ status })])
      for (const a of actions) {
        expect(step(s, act(a), ctx())).toMatchObject({ state: s, effects: [], error: `Task t1 is ${status}; that isn't possible now.` })
      }
    }
    const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
    for (const a of actions) {
      expect(step(s, act({ ...a, taskId: 'nope' }), ctx())).toMatchObject({ state: s, effects: [], error: 'Unknown task nope.' })
    }
  })

  it('next: picks the first waiting task by order and keeps an existing start commit', () => {
    const s = state({ phase: 'running' }, [
      task({ id: 'a', order: 3 }), task({ id: 'b', order: 2, startCommit: 'old' }), task({ id: 'c', order: 1, status: 'your_review' }),
    ])
    const r = step(s, act({ type: 'approve', taskId: 'c' }), ctx({ head: 'h' }))
    expect(r.state.tasks.find((t) => t.id === 'b')).toMatchObject({ status: 'implementing', startCommit: 'old' })
    expect(r.state.tasks.find((t) => t.id === 'a')?.status).toBe('waiting')
  })
})

describe('task 6 review rulings', () => {
  it('fix 1: session_failed while paused clears the resume even when the step already needs you', () => {
    const s = runningAfterStart('s1', { head: 'c0' },
      [task({ status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'implementer' } })])
    s.feature.paused = { resume: { kind: 'message', sessionId: 's1' } }
    const r = step(s, { type: 'session_failed', sessionId: 's1', error: 'boom' }, ctx())
    expect(r.state.feature.paused).toEqual({ resume: { kind: 'none' } })
    expect(r.state.tasks[0].needsYou).toEqual({ reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'implementer' })
  })
  it('fix 2: tasks_saved while paused waits at plan review and unpauses, even with auto plan review', () => {
    const s = state({ phase: 'planning', live: live({ sessionId: 'p1' }), paused: { resume: { kind: 'message', sessionId: 'p1' } } })
    const r = step(s, { type: 'tasks_saved', sessionId: 'p1', tasks: [task()], seq: 1 }, ctx({ gates: { planReview: 'auto', taskReview: 'off', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' } }))
    expect(r.state.feature.phase).toBe('plan_review')
    expect(r.state.feature.paused).toBeUndefined()
    expect(r.effects).toEqual([])
  })
  it('fix 3: setup_finished is ignored unless setup is running', () => {
    const s = state({ phase: 'preparing', setup: { status: 'failed', command: 'npm i', output: 'boom' }, blocked: { reason: 'setup_failed', detail: 'boom', retry: 'setup' } }, [task()])
    const r = step(s, { type: 'setup_finished', ok: true, output: 'late' }, ctx())
    expect(r.state).toEqual(s)
    expect(r.effects).toEqual([])
  })
  it('fix 4: event payloads are not aliased into state', () => {
    const tasks = [task()]
    const a = step(state({ phase: 'planning', live: live({ sessionId: 'p1' }) }), { type: 'tasks_saved', sessionId: 'p1', tasks, seq: tasks.length }, ctx())
    expect(a.state.tasks).not.toBe(tasks)
    expect(a.state.tasks[0]).not.toBe(tasks[0])
    const worktree = { branch: 'sennit/f', path: '/w', sessionCwd: '/w', baseCommit: 'b0' }
    const b = step(state({ phase: 'preparing' }, [task()]), { type: 'clone_ready', clone: worktree, setupCommand: 'npm i' }, ctx())
    expect(b.state.feature.clone).toEqual(worktree)
    expect(b.state.feature.clone).not.toBe(worktree)
  })
  it('fix 5: an accepted tool call always sets the task status, never leaving needs_you without needsYou', () => {
    const stuck = (kind: 'implementer' | 'reviewer'): MachineState => {
      const s = kind === 'reviewer' ? reviewing('x1') : runningAfterStart('x1', { head: 'c0' })
      s.tasks[0].status = 'needs_you'
      s.tasks[0].needsYou = { reason: 'session_failed', detail: 'x', retry: kind }
      return s
    }
    const results = [
      step(stuck('implementer'), finish('x1'), ctx({ head: 'c0', clean: true })),
      step(stuck('implementer'), finish('x1'), ctx({ head: 'c1', clean: true })),
      step(stuck('reviewer'), report('x1', [important]), ctx({ head: 'c1' })),
      step(stuck('reviewer'), report('x1'), ctx({ head: 'c1' })),
    ]
    expect(results.map((r) => r.state.tasks[0].status)).toEqual(['implementing', 'agent_review', 'fixing', 'your_review'])
    for (const r of results) expect(r.state.tasks[0].needsYou).toBeUndefined()
  })
})

describe('task 7 review rulings', () => {
  it('ruling 3: approve interrupts the task\'s live session that has not called its tool', () => {
    const s = runningAfterStart('s1', { head: 'c0' },
      [task({ status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: STOPPED_DETAIL, retry: 'implementer' } }), t2()])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'c1' }))
    expect(r.effects).toEqual([{ kind: 'interrupt', sessionId: 's1' }, { kind: 'push' }, { kind: 'start_session', session: 'implementer', taskId: 't2' }])
  })
  it('ruling 4: finishing the feature clears paused', () => {
    const s = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, [task({ status: 'your_review' })])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'c1' }))
    expect(r.state.feature.phase).toBe('done')
    expect(r.state.feature.paused).toBeUndefined()
  })
  it('ruling 5: task actions need a running feature', () => {
    const actions = [
      { type: 'approve', taskId: 't1' }, { type: 'request_changes', taskId: 't1', note: 'x' }, { type: 'skip', taskId: 't1' }, { type: 'retry', taskId: 't1' },
    ] as const
    for (const phase of ['requirements', 'planning', 'plan_review', 'preparing', 'done'] as const) {
      const s = state({ phase }, [task({ status: 'needs_you', needsYou: { reason: 'session_failed', detail: 'x', retry: 'implementer' } })])
      for (const a of actions) {
        expect(step(s, act(a), ctx())).toMatchObject({ state: s, effects: [], error: `${a.type} isn't possible while the feature is ${phase}.` })
      }
    }
  })
})

describe('push back', () => {
  const pushGates = (pushBack: Ctx['gates']['pushBack']): Ctx['gates'] => ({ planReview: 'ask', taskReview: 'human', pushBack, dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' })
  const yourReview = (over: Partial<Feature> = {}): MachineState =>
    state({ phase: 'running', ...over }, [task({ status: 'your_review' }), t2()])
  const approve = (s: MachineState, head: string, g: Ctx['gates']) => step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head, gates: g }))
  const pushEffects = (effects: { kind: string }[]) => effects.filter((e) => e.kind === 'push')

  it('auto: approving a task sets the target to its end commit and pushes', () => {
    const r = approve(yourReview(), 'h2', pushGates('auto'))
    expect(r.state.feature.push).toEqual({ target: 'h2' })
    expect(r.state.tasks[0].endCommit).toBe('h2')
    expect(r.effects).toContainEqual({ kind: 'push' })
  })
  it('ask: sets the target without a push effect', () => {
    const r = approve(yourReview(), 'h2', pushGates('ask'))
    expect(r.state.feature.push).toEqual({ target: 'h2' })
    expect(pushEffects(r.effects)).toEqual([])
  })
  it('off: sets the target without a push effect', () => {
    const r = approve(yourReview(), 'h2', pushGates('off'))
    expect(r.state.feature.push).toEqual({ target: 'h2' })
    expect(pushEffects(r.effects)).toEqual([])
  })
  it('approving moves the target before the next task starts, and drops an old error', () => {
    const r = approve(yourReview({ push: { target: 'h1', pushed: 'h1', error: 'old' } }), 'h2', pushGates('auto'))
    expect(r.state.feature.push).toEqual({ target: 'h2', pushed: 'h1' })
    expect(r.effects.map((e) => e.kind)).toEqual(['push', 'start_session'])
  })
  it('a late push result leaves the newer target pending and pushes again', () => {
    let r = approve(yourReview(), 'h1', pushGates('auto'))
    expect(r.state.feature.push).toEqual({ target: 'h1' })
    const s2 = { feature: r.state.feature, tasks: r.state.tasks.map((t) => (t.id === 't2' ? { ...t, status: 'your_review' as const } : t)) }
    r = step(s2, act({ type: 'approve', taskId: 't2' }), ctx({ head: 'h3', gates: pushGates('auto') }))
    expect(r.state.feature.push).toEqual({ target: 'h3' })
    r = step(r.state, { type: 'push_finished', commit: 'h1', ok: true }, ctx({ head: 'h3', gates: pushGates('auto') }))
    expect(r.state.feature.push).toEqual({ target: 'h3', pushed: 'h1' })
    expect(r.effects).toEqual([{ kind: 'push' }])
  })
  it('skipping the last task finishes the feature with the target at HEAD', () => {
    const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
    const r = step(s, act({ type: 'skip', taskId: 't1' }), ctx({ head: 'h9', gates: pushGates('auto') }))
    expect(r.state.feature.phase).toBe('done')
    expect(r.state.feature.push).toEqual({ target: 'h9' })
    expect(r.effects).toContainEqual({ kind: 'push' })
  })
  it('approving the last task moves the target once, to HEAD', () => {
    const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'h9', gates: pushGates('auto') }))
    expect(r.state.feature.phase).toBe('done')
    expect(r.state.feature.push).toEqual({ target: 'h9' })
  })
  it('no head, no target', () => {
    const r = step(yourReview(), act({ type: 'approve', taskId: 't1' }), ctx({ gates: pushGates('auto') }))
    expect(r.state.feature.push).toBeUndefined()
  })
  it('push_finished ok sets pushed and clears the error', () => {
    const s = state({ phase: 'running', push: { target: 'h2', error: 'boom' } })
    const r = step(s, { type: 'push_finished', commit: 'h2', ok: true }, ctx({ gates: pushGates('auto') }))
    expect(r.state.feature.push).toEqual({ target: 'h2', pushed: 'h2' })
    expect(r.effects).toEqual([])
  })
  it('push_finished failure sets the error; the push action clears it and pushes again', () => {
    const s = state({ phase: 'done', push: { target: 'h2' } })
    const a = step(s, { type: 'push_finished', commit: 'h2', ok: false, error: 'rejected' }, ctx({ gates: pushGates('auto') }))
    expect(a.state.feature.push).toEqual({ target: 'h2', error: 'rejected' })
    expect(a.effects).toEqual([])
    const b = step(a.state, act({ type: 'push' }), ctx({ gates: pushGates('auto') }))
    expect(b.state.feature.push).toEqual({ target: 'h2' })
    expect(b.effects).toEqual([{ kind: 'push' }])
  })
  it('the push action is refused when nothing is pending', () => {
    for (const push of [undefined, { target: 'h1', pushed: 'h1' }]) {
      const s = state({ phase: 'running', ...(push ? { push } : {}) })
      const r = step(s, act({ type: 'push' }), ctx({ gates: pushGates('ask') }))
      expect(r.error).toBe('Nothing to push.')
      expect(r.state).toEqual(s)
    }
  })
  it('restarted pushes a pending target under auto, in any phase, unless the last push failed', () => {
    const pushes = (over: Parameters<typeof state>[0], g: Ctx['gates']['pushBack'] = 'auto') =>
      step(state(over), { type: 'restarted' }, ctx({ gates: pushGates(g) })).effects.filter((x) => x.kind === 'push').length
    expect(pushes({ phase: 'done', push: { target: 'h2', pushed: 'h1' } })).toBe(1)
    expect(pushes({ phase: 'done', push: { target: 'h2' } })).toBe(1)
    expect(pushes({ phase: 'running', paused: { resume: { kind: 'none' } }, push: { target: 'h2' } })).toBe(1)
    expect(pushes({ phase: 'preparing', setup: { status: 'running', command: 'x', output: '' }, push: { target: 'h2' } })).toBe(1)
    expect(pushes({ phase: 'done', push: { target: 'h2', pushed: 'h2' } })).toBe(0)
    expect(pushes({ phase: 'done', push: { target: 'h2', error: 'refused' } })).toBe(0)
    expect(pushes({ phase: 'done', push: { target: 'h2' } }, 'ask')).toBe(0)
    expect(pushes({ phase: 'done', push: { target: 'h2' } }, 'off')).toBe(0)
    expect(pushes({ phase: 'done' })).toBe(0)
    // The rest of the restart is unchanged.
    const s = running('s1')
    s.feature.push = { target: 'h2' }
    const r = step(s, { type: 'restarted' }, ctx())
    expect(r.state.feature.paused).toEqual({ resume: { kind: 'message', sessionId: 's1' } })
    expect(r.effects).toEqual([{ kind: 'push' }])
  })
  it('the push action works under the ask and off gates', () => {
    for (const g of ['ask', 'off'] as const) {
      const r = step(state({ phase: 'running', push: { target: 'h1' } }), act({ type: 'push' }), ctx({ gates: pushGates(g) }))
      expect(r.effects).toEqual([{ kind: 'push' }])
    }
  })
  it('restarted on a feature started in a worktree blocks it', () => {
    const wtInfo = { branch: 'b', path: '/w', sessionCwd: '/w', baseCommit: 'b0' }
    for (const s of [running('s1'), state({ phase: 'preparing' })]) {
      s.feature.worktree = wtInfo
      const r = step(s, { type: 'restarted' }, ctx())
      expect(r.state.feature.blocked).toEqual({ reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' })
      expect(r.state.feature.paused).toBeUndefined()
    }
    const withClone = running('s1')
    withClone.feature.worktree = wtInfo
    withClone.feature.clone = wtInfo
    expect(step(withClone, { type: 'restarted' }, ctx()).state.feature.blocked).toBeUndefined()
  })
  it('retry refuses a started_in_worktree block', () => {
    const s = state({ phase: 'running', blocked: { reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' } })
    expect(step(s, act({ type: 'retry' }), ctx()).error).toBeTruthy()
  })
  it('a feature started in a worktree refuses retry and the task actions, with the worktree text', () => {
    const blocked = { reason: 'started_in_worktree' as const, detail: WORKTREE_DETAIL, retry: 'prepare' as const }
    const needs = { reason: 'stopped_without_finishing' as const, detail: STOPPED_DETAIL, retry: 'implementer' as const }
    const prep = state({ phase: 'preparing', blocked })
    expect(step(prep, act({ type: 'retry' }), ctx())).toMatchObject({ error: WORKTREE_DETAIL, effects: [], state: prep })
    const s = state({ phase: 'running', blocked }, [task({ status: 'needs_you', needsYou: needs })])
    for (const a of [
      { type: 'retry', taskId: 't1' }, { type: 'retry' }, { type: 'approve', taskId: 't1' },
      { type: 'request_changes', taskId: 't1', note: 'redo' }, { type: 'skip', taskId: 't1' },
    ] as const) {
      expect(step(s, act(a), ctx())).toMatchObject({ error: WORKTREE_DETAIL, effects: [], state: s })
    }
  })
  it('gates_changed pushes a waiting target once the gate is auto, like a restart', () => {
    const pushes = (over: Parameters<typeof state>[0], g: Ctx['gates']['pushBack']) =>
      step(state(over), { type: 'gates_changed' }, ctx({ gates: pushGates(g) })).effects
    expect(pushes({ phase: 'running', push: { target: 'h2', pushed: 'h1' } }, 'auto')).toEqual([{ kind: 'push' }])
    expect(pushes({ phase: 'done', push: { target: 'h2' } }, 'auto')).toEqual([{ kind: 'push' }])
    expect(pushes({ phase: 'done', push: { target: 'h2' } }, 'ask')).toEqual([])
    expect(pushes({ phase: 'done', push: { target: 'h2' } }, 'off')).toEqual([])
    expect(pushes({ phase: 'done', push: { target: 'h2', error: 'refused' } }, 'auto')).toEqual([])
    expect(pushes({ phase: 'done', push: { target: 'h2', pushed: 'h2' } }, 'auto')).toEqual([])
    const s = running('s1')
    s.feature.push = { target: 'h2' }
    expect(step(s, { type: 'gates_changed' }, ctx()).state).toEqual(s) // nothing else changes
  })
})

describe('cross-feature dependencies', () => {
  const dep = (s: DepState['state'], detail = 'x'): DepState => (s === 'lost' ? { state: 'lost', detail } : { state: s })
  const askGates: Ctx['gates'] = { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'ask', absorbChanges: 'auto', taskRequests: 'ask' }
  const link: TaskLink = { ref: 'up/t3', mode: 'stack', commit: 'c9', upstreamTitle: 'Up', upstreamBranch: 'sennit/up' }

  it('blocks the next task while an upstream task is unfinished, without starting a session', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', order: 2, dependsOn: ['up/t3'] })])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'h1', deps: { 'up/t3': dep('waiting') } }))
    expect(r.state.tasks[1].status).toBe('blocked')
    expect(r.state.feature.live).toBeUndefined()
    expect(r.effects.filter((x) => x.kind === 'start_session')).toEqual([])
  })
  it('a ref missing from ctx.deps counts as waiting', () => {
    const s = state({ phase: 'preparing' }, [task({ dependsOn: ['up/t3'] })])
    const r = step(s, { type: 'clone_ready', clone: { path: 'c', branch: 'b', sessionCwd: 'c', baseCommit: 'h0' } }, ctx())
    expect(r.state.tasks[0].status).toBe('blocked')
    expect(r.effects).toEqual([])
  })
  it('a task whose upstream is already approved links straight away, even with the ask gate', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', order: 2, dependsOn: ['up/t3', 't1'] })])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'h1', gates: askGates, deps: { 'up/t3': dep('met') } }))
    expect(r.state.tasks[1].status).toBe('implementing')
    expect(r.state.feature.linking).toBe('t2')
    expect(r.effects).toContainEqual({ kind: 'link', taskId: 't2' })
  })
  it('links then starts the implementer once the upstream task is approved (gate auto)', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })])
    const a = step(s, { type: 'dependencies_changed' }, ctx({ deps: { 'up/t3': dep('met') } }))
    expect(a.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    expect(a.state.feature.linking).toBe('t1')
    const b = step(a.state, { type: 'upstream_linked', taskId: 't1', ok: true, links: [link] }, ctx({ head: 'h2' }))
    expect(b.state.tasks[0]).toMatchObject({ status: 'implementing', startCommit: 'h2', links: [link] })
    expect(b.state.feature.linking).toBeUndefined()
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('ignores a link result for a task that is not linking', () => {
    const s = state({ phase: 'running', linking: 't1' }, [task({ id: 't1', status: 'implementing', dependsOn: ['up/t3'] })])
    const r = step(s, { type: 'upstream_linked', taskId: 't2', ok: true, links: [link] }, ctx({ head: 'h2' }))
    expect(r.state).toEqual(s)
    expect(r.effects).toEqual([])
  })
  it('a link that finishes while paused queues the implementer for resume', () => {
    const s = state({ phase: 'running', linking: 't1', paused: { resume: { kind: 'none' } } }, [task({ id: 't1', status: 'implementing', dependsOn: ['up/t3'] })])
    const r = step(s, { type: 'upstream_linked', taskId: 't1', ok: true, links: [link] }, ctx({ head: 'h2' }))
    expect(r.state.feature.paused).toEqual({ resume: { kind: 'start', session: 'implementer', taskId: 't1' } })
    expect(r.effects).toEqual([])
  })
  it('with dependencyStart ask, a met dependency marks the task ready and waits for start_task', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })])
    const c = ctx({ gates: askGates, deps: { 'up/t3': dep('met') } })
    const a = step(s, { type: 'dependencies_changed' }, c)
    expect(a.state.tasks[0]).toMatchObject({ status: 'blocked', ready: true })
    expect(a.effects).toEqual([])
    const b = step(a.state, act({ type: 'start_task', taskId: 't1' }), c)
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    expect(b.state.tasks[0].status).toBe('implementing')
    expect(b.state.tasks[0].ready).toBeUndefined()
    expect(b.state.feature.linking).toBe('t1')
  })
  it('start_task is refused unless the task is blocked and ready', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })])
    expect(step(s, act({ type: 'start_task', taskId: 't1' }), ctx()).error).toBe("Task t1 isn't ready to start.")
    const w = state({ phase: 'running' }, [task({ id: 't1', status: 'waiting', ready: true })])
    expect(step(w, act({ type: 'start_task', taskId: 't1' }), ctx()).error).toBe("Task t1 isn't ready to start.")
  })
  it('a lost dependency needs you, and Remove dependency runs the task without it', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })])
    const a = step(s, { type: 'dependencies_changed' }, ctx({ deps: { 'up/t3': dep('lost', 'Up was deleted') } }))
    expect(a.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'dependency_lost', detail: 'Up was deleted', retry: 'link' } })
    expect(a.state.feature.live).toBeUndefined()
    expect(a.effects).toEqual([])
    const b = step(a.state, act({ type: 'remove_dependency', taskId: 't1', ref: 'up/t3' }), ctx({ head: 'h1' }))
    expect(b.state.tasks[0]).toMatchObject({ status: 'implementing', dependsOn: [], startCommit: 'h1' })
    expect(b.state.tasks[0].needsYou).toBeUndefined()
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('remove_dependency on a blocked task re-checks the rest; it refuses an absent ref or another status', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3', 'up/t4'] })])
    const r = step(s, act({ type: 'remove_dependency', taskId: 't1', ref: 'up/t3' }), ctx({ deps: { 'up/t4': dep('met') } }))
    expect(r.state.tasks[0].dependsOn).toEqual(['up/t4'])
    expect(r.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    expect(step(s, act({ type: 'remove_dependency', taskId: 't1', ref: 'up/t9' }), ctx()).error).toBe("Task t1 doesn't depend on up/t9.")
    const other = state({ phase: 'running' }, [task({ id: 't1', status: 'needs_you', dependsOn: ['up/t3'], needsYou: { reason: 'session_failed', detail: 'x', retry: 'implementer' } })])
    expect(step(other, act({ type: 'remove_dependency', taskId: 't1', ref: 'up/t3' }), ctx()).error).toBe("Task t1 is needs_you; that isn't possible now.")
  })
  it('Retry link while paused holds the queue; Resume links', () => {
    const needs = { reason: 'stack_conflict' as const, detail: 'c', retry: 'link' as const }
    const s = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, [task({ id: 't1', status: 'needs_you', dependsOn: ['up/t3'], needsYou: needs })])
    const c = ctx({ deps: { 'up/t3': dep('met') } })
    const a = step(s, act({ type: 'retry', taskId: 't1' }), c)
    expect(a.effects).toEqual([])
    expect(a.state.feature.linking).toBeUndefined()
    expect(a.state.tasks[0]).toMatchObject({ status: 'waiting' })
    const b = step(a.state, act({ type: 'resume' }), c)
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
  })
  it('start_task while paused holds the queue; Resume links', () => {
    const s = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, [task({ id: 't1', status: 'blocked', ready: true, dependsOn: ['up/t3'] })])
    const c = ctx({ gates: askGates, deps: { 'up/t3': dep('met') } })
    const a = step(s, act({ type: 'start_task', taskId: 't1' }), c)
    expect(a.effects).toEqual([])
    expect(a.state.feature.linking).toBeUndefined()
    expect(a.state.tasks[0].status).toBe('waiting')
    expect(a.state.tasks[0].ready).toBeUndefined()
    const b = step(a.state, act({ type: 'resume' }), c)
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
  })
  it('a stack conflict needs you with retry link; Retry links again', () => {
    const s = state({ phase: 'running', linking: 't1' }, [task({ id: 't1', status: 'implementing', dependsOn: ['up/t3'] })])
    const a = step(s, { type: 'upstream_linked', taskId: 't1', ok: false, reason: 'stack_conflict', detail: 'conflict in a.ts' }, ctx())
    expect(a.state.feature.linking).toBeUndefined()
    expect(a.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'stack_conflict', detail: 'conflict in a.ts', retry: 'link' } })
    const b = step(a.state, act({ type: 'retry', taskId: 't1' }), ctx({ deps: { 'up/t3': dep('met') } }))
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    expect(b.state.tasks[0].needsYou).toBeUndefined()
    expect(b.state.feature.linking).toBe('t1')
  })
  it('a failed link whose upstream is gone meanwhile needs you as dependency_lost, not with the git text', () => {
    const s = state({ phase: 'running', linking: 't1' }, [task({ id: 't1', status: 'implementing', dependsOn: ['up/t3'] })])
    const r = step(s, { type: 'upstream_linked', taskId: 't1', ok: false, reason: 'link_failed', detail: 'fatal: bad object c9' }, ctx({ deps: { 'up/t3': dep('lost', 'Up was deleted') } }))
    expect(r.state.feature.linking).toBeUndefined()
    expect(r.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'dependency_lost', detail: 'Up was deleted', retry: 'link' } })
  })
  it('several lost dependencies are joined in one detail', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3', 'other/t1', 'up/t4'] })])
    const r = step(s, { type: 'dependencies_changed' }, ctx({ deps: { 'up/t3': dep('lost', 'Up was deleted'), 'other/t1': dep('met'), 'up/t4': dep('lost', 'Up · task 4 was skipped') } }))
    expect(r.state.tasks[0].needsYou).toEqual({ reason: 'dependency_lost', detail: 'Up was deleted; Up · task 4 was skipped', retry: 'link' })
  })
  it('a commit with a local link gets one follow-up, then needs you (local_link_committed)', () => {
    const s = running('s1', { startHead: 'h0' })
    const a = step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h1', clean: true, leak: 'C:/Users/x/.sennit/snapshots/f/abc' }))
    expect(a.reply).toEqual({ ok: false, error: LINK_LEAK('C:/Users/x/.sennit/snapshots/f/abc') })
    expect(a.state.tasks[0].status).toBe('implementing')
    const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h1', clean: true, leak: 'C:/Users/x/.sennit/snapshots/f/abc' }))
    expect(b.state.tasks[0].needsYou).toEqual({ reason: 'local_link_committed', detail: 'C:/Users/x/.sennit/snapshots/f/abc', retry: 'implementer' })
    expect(b.reply).toEqual({ ok: true, text: HANDED_TO_PERSON })
  })
  it('re-plan is refused while other features depend on this plan, unless confirmed (Review Focus 4)', () => {
    const s = state({ phase: 'plan_review' }, [task()])
    const lines = ['BHCE · task 2 depends on "Add option"']
    expect(step(s, act({ type: 'replan' }), ctx({ dependents: lines })).error).toBe(REPLAN_DEPENDENTS(lines))
    expect(step(s, act({ type: 'replan', confirmReplace: true }), ctx({ dependents: lines })).error).toBeUndefined()
    expect(step(s, act({ type: 'replan' }), ctx({ dependents: [] })).error).toBeUndefined()
  })
  it('a re-plan with dependents and edited tasks names the dependents first; one confirmation passes both', () => {
    const s = state({ phase: 'plan_review', tasksEdited: true }, [task()])
    const lines = ['BHCE · task 2 depends on "Add option"']
    expect(step(s, act({ type: 'replan' }), ctx({ dependents: lines })).error).toBe(REPLAN_DEPENDENTS(lines))
    const r = step(s, act({ type: 'replan', confirmReplace: true }), ctx({ dependents: lines }))
    expect(r.error).toBeUndefined()
    expect(r.state.feature.phase).toBe('planning')
  })
  it('a blocked feature whose dependency met while Sennit was down comes back paused, and Resume re-checks (Review Focus 2)', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', dependsOn: ['up/t3'] })])
    const a = step(s, { type: 'restarted' }, ctx({ deps: { 'up/t3': dep('met') } }))
    expect(a.state.feature.paused).toEqual({ resume: { kind: 'none' } })
    const b = step(a.state, act({ type: 'resume' }), ctx({ deps: { 'up/t3': dep('met') } }))
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
  })
  it('a blocked feature whose dependency was lost while Sennit was down comes back paused', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', dependsOn: ['up/t3'] })])
    expect(step(s, { type: 'restarted' }, ctx({ deps: { 'up/t3': dep('lost') } })).state.feature.paused).toEqual({ resume: { kind: 'none' } })
  })
  it('a feature only waiting on another one is not paused by a restart', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', dependsOn: ['up/t3'] })])
    const r = step(s, { type: 'restarted' }, ctx({ deps: { 'up/t3': dep('waiting') } }))
    expect(r.state).toEqual(s)
    expect(r.effects).toEqual([])
    // A ready task waiting on the person's Start has nothing to resume either.
    const ready = state({ phase: 'running' }, [task({ status: 'blocked', ready: true, dependsOn: ['up/t3'] })])
    expect(step(ready, { type: 'restarted' }, ctx({ gates: askGates, deps: { 'up/t3': dep('met') } })).state).toEqual(ready)
  })
  it('a link in flight at a restart goes back to waiting', () => {
    const s = state({ phase: 'running', linking: 't1' }, [task({ status: 'implementing', dependsOn: ['up/t3'] })])
    const a = step(s, { type: 'restarted' }, ctx())
    expect(a.state.feature.paused).toEqual({ resume: { kind: 'none' } })
    expect(a.state.feature.linking).toBeUndefined()
    expect(a.state.tasks[0].status).toBe('waiting')
    const b = step(a.state, act({ type: 'resume' }), ctx({ deps: { 'up/t3': dep('met') } }))
    expect(b.effects).toEqual([{ kind: 'link', taskId: 't1' }])
  })
  it('a running feature with a task in your review is left alone by a restart', () => {
    const s = state({ phase: 'running' }, [task({ status: 'your_review' })])
    expect(step(s, { type: 'restarted' }, ctx()).state).toEqual(s)
  })
  it('dependencies_changed does nothing while paused, linking, blocked or with a live session', () => {
    const c = ctx({ deps: { 'up/t3': dep('met') } })
    const blocked = (over: Partial<Feature>) =>
      state({ phase: 'running', ...over }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] }), task({ id: 't2', order: 2, status: 'implementing' })])
    for (const s of [
      blocked({ paused: { resume: { kind: 'none' } } }),
      blocked({ linking: 't2' }),
      blocked({ live: live({ kind: 'implementer', taskId: 't2', sessionId: 's1' }) }),
      blocked({ phase: 'plan_review' }),
      blocked({ blocked: { reason: 'started_in_worktree', detail: WORKTREE_DETAIL, retry: 'prepare' } }),
      state({ phase: 'running' }, [task({ status: 'your_review' }), task({ id: 't2', order: 2, status: 'blocked', dependsOn: ['up/t3'] })]),
    ]) {
      const r = step(s, { type: 'dependencies_changed' }, c)
      expect(r.state).toEqual(s)
      expect(r.effects).toEqual([])
    }
  })
  it('dependencies_changed starts a waiting first task when nothing is live (its blocked task was deleted)', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'approved' }), task({ id: 't3', order: 3 })])
    const r = step(s, { type: 'dependencies_changed' }, ctx({ head: 'h1' }))
    expect(r.state.tasks[1]).toMatchObject({ status: 'implementing', startCommit: 'h1' })
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't3' }])
    const paused = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, s.tasks)
    expect(step(paused, { type: 'dependencies_changed' }, ctx({ head: 'h1' })).effects).toEqual([])
  })
  it('remove_dependency is allowed for a stack conflict or a failed link', () => {
    for (const reason of ['stack_conflict', 'link_failed'] as const) {
      const s = state({ phase: 'running' }, [task({ id: 't1', status: 'needs_you', dependsOn: ['up/t3'], needsYou: { reason, detail: 'x', retry: 'link' } })])
      const r = step(s, act({ type: 'remove_dependency', taskId: 't1', ref: 'up/t3' }), ctx({ head: 'h1' }))
      expect(r.error).toBeUndefined()
      expect(r.state.tasks[0]).toMatchObject({ status: 'implementing', dependsOn: [] })
      expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    }
  })
  it('request_changes is refused for a task that has not been linked', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'needs_you', dependsOn: ['up/t3'], needsYou: { reason: 'link_failed', detail: 'x', retry: 'link' } })])
    const r = step(s, act({ type: 'request_changes', taskId: 't1', note: 'do more' }), ctx({ head: 'h1' }))
    expect(r.error).toBe("Retry or remove the dependency first: this task hasn't been linked to the work it depends on.")
    expect(r.effects).toEqual([])
  })
  it('gates_changed to dependencyStart auto starts a ready blocked task, unless paused', () => {
    const tasks = [task({ id: 't1', status: 'blocked', ready: true, dependsOn: ['up/t3'] })]
    const c = ctx({ deps: { 'up/t3': dep('met') } })
    const r = step(state({ phase: 'running' }, tasks), { type: 'gates_changed' }, c)
    expect(r.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    expect(r.state.feature.linking).toBe('t1')
    expect(step(state({ phase: 'running' }, tasks), { type: 'gates_changed' }, ctx({ gates: askGates, deps: { 'up/t3': dep('met') } })).effects).toEqual([])
    expect(step(state({ phase: 'running', paused: { resume: { kind: 'none' } } }, tasks), { type: 'gates_changed' }, c).effects).toEqual([])
  })
  it('gates_changed does not start a ready task whose external refs were all dropped; the next dependencies_changed does, with HEAD', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', ready: true, dependsOn: [] })])
    const a = step(s, { type: 'gates_changed' }, ctx())
    expect(a.effects).toEqual([])
    expect(a.state).toEqual(s)
    const b = step(a.state, { type: 'dependencies_changed' }, ctx({ head: 'h1' }))
    expect(b.state.tasks[0]).toMatchObject({ status: 'implementing', startCommit: 'h1' })
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('gates_changed leaves a ready task alone while a dependency waits or is lost', () => {
    for (const d of [dep('waiting'), dep('lost')]) {
      const s = state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', ready: true, dependsOn: ['up/t3'] })])
      const r = step(s, { type: 'gates_changed' }, ctx({ deps: { 'up/t3': d } }))
      expect(r.effects).toEqual([])
      expect(r.state).toEqual(s)
    }
  })
  it('a task without external refs starts as before', () => {
    const s = state({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', order: 2, dependsOn: ['t1'] })])
    const r = step(s, act({ type: 'approve', taskId: 't1' }), ctx({ head: 'h1' }))
    expect(r.state.feature.linking).toBeUndefined()
    expect(r.effects).toContainEqual({ kind: 'start_session', session: 'implementer', taskId: 't2' })
  })
})

describe('assessor runs, asks, calls and requests', () => {
  const assessor = (sessionId: string, over: Partial<AssessorRun> = {}): AssessorRun => ({ id: 'a1', status: 'running', sessionId, messageIds: [1], toolCalled: false, ...over })
  const withAssessor = (s: MachineState, sessionId: string, over: Partial<AssessorRun> = {}): MachineState =>
    ({ ...s, feature: { ...s.feature, assessor: assessor(sessionId, over), assessorSessionIds: [sessionId] } })
  const twoTasks = (sessionId: string): MachineState => ({ ...running(sessionId), tasks: [task({ status: 'implementing' }), task({ id: 't2', order: 2 })] })
  const report = (over: Partial<AssessmentReport> = {}): AssessmentReport => ({ result: 'absorbed', calls: [], taskEdits: [], reasoning: '', requests: [], ...over })
  const gates = (over: Partial<Ctx['gates']>): Ctx['gates'] => ({ ...ctx().gates, ...over })
  const reqAsk = (id: string, over: Partial<TaskRequestAsk> = {}): TaskRequestAsk => ({
    id, at: T0, kind: 'task_request', messageId: 7, requestId: 'r1', from: { featureId: 'f9', taskId: 't4', title: 'BHE' },
    task: { title: 'Add option', now: 'n', want: 'w', doneWhen: 'd', areas: [] }, why: 'needed', ...over,
  })
  const pending = (over: Partial<PendingRequest> = {}): PendingRequest => ({ id: 'r1', projectId: 'p2', featureId: 'D', targetTitle: 'DAWGS', title: 'Add option', state: 'pending', ...over })
  const newFeatureAsk = (id: string): NewFeatureAsk => ({
    id, at: T0, kind: 'new_feature', requestId: 'r1', taskId: 't1', projectId: 'p2', projectName: 'DAWGS',
    task: { title: 'Add option', now: 'n', want: 'w', doneWhen: 'd', areas: [] }, why: 'needed',
  })

  it('starts one assessor at a time, beside the live session', () => {
    const s = running('s1')
    const a = step(s, { type: 'assess_due', assessmentId: 'a1', messageIds: [1, 2] }, ctx())
    expect(a.effects).toEqual([{ kind: 'start_assessor' }])
    expect(a.state.feature.assessor).toEqual({ id: 'a1', status: 'starting', messageIds: [1, 2], toolCalled: false })
    expect(a.state.feature.live?.sessionId).toBe('s1')
    expect(step(a.state, { type: 'assess_due', assessmentId: 'a2', messageIds: [3] }, ctx()).state.feature.assessor?.id).toBe('a1')
  })
  it('assess_due with no messages is ignored; a paused feature still gets an assessor', () => {
    expect(step(running('s1'), { type: 'assess_due', assessmentId: 'a1', messageIds: [] }, ctx())).toMatchObject({ effects: [], state: running('s1') })
    const paused = state({ phase: 'running', paused: { resume: { kind: 'none' } } }, [task({ status: 'blocked' })])
    expect(step(paused, { type: 'assess_due', assessmentId: 'a1', messageIds: [1] }, ctx()).effects).toEqual([{ kind: 'start_assessor' }])
    expect(step(state({ phase: 'done' }), { type: 'assess_due', assessmentId: 'a1', messageIds: [1] }, ctx()).effects).toEqual([{ kind: 'start_assessor' }])
  })
  it('assessor_started records its session; assessor_failed fails it; the live session is untouched', () => {
    const a = step(running('s1'), { type: 'assess_due', assessmentId: 'a1', messageIds: [1] }, ctx()).state
    const b = step(a, { type: 'assessor_started', assessmentId: 'a1', sessionId: 'as1' }, ctx())
    expect(b.state.feature.assessor).toMatchObject({ status: 'running', sessionId: 'as1' })
    expect(b.state.feature.assessorSessionIds).toEqual(['as1'])
    expect(b.state.feature.live).toEqual(a.feature.live)
    expect(step(a, { type: 'assessor_started', assessmentId: 'old', sessionId: 'x' }, ctx()).state).toEqual(a)
    const c = step(a, { type: 'assessor_failed', assessmentId: 'a1', error: 'boom' }, ctx())
    expect(c.state.feature.assessor).toMatchObject({ status: 'failed', error: 'boom' })
    expect(c.state.feature.live).toEqual(a.feature.live)
  })
  it('a failed assessor session fails the run, not the live task', () => {
    const s = withAssessor(running('s1'), 'as1')
    const r = step(s, { type: 'session_failed', sessionId: 'as1', error: 'crashed' }, ctx())
    expect(r.state.feature.assessor).toMatchObject({ status: 'failed', error: 'crashed' })
    expect(r.state.tasks[0].status).toBe('implementing')
    expect(r.state.feature.live).toEqual(s.feature.live)
  })
  it('applies an absorbed report under auto, records calls and tells the running session at its turn end', () => {
    const s = withAssessor(twoTasks('s1'), 'as1')
    const edited = [...s.tasks.map((t) => (t.id === 't2' ? { ...t, now: 'uses Execute' } : t))]
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [{ featureId: 'D', title: 'DAWGS' }], tasks: edited, seq: 2,
      report: { result: 'absorbed', calls: [{ text: 'DAWGS renamed Query.Run; used Execute', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'uses Execute' }], reasoning: '', tellRunning: 'Query.Run is now Query.Execute', requests: [] } }, ctx())
    expect(r.reply).toEqual({ ok: true, text: ASSESSED_REPLY })
    expect(r.state.feature.assessor).toBeUndefined()
    expect(r.state.feature.taskSeq).toBe(2)
    expect(r.state.tasks.find((t) => t.id === 't2')?.now).toBe('uses Execute')
    expect(r.state.feature.calls).toEqual([{ id: expect.any(String), text: 'DAWGS renamed Query.Run; used Execute', taskId: 't2', messageIds: [1], sessionId: 'as1', at: NOW }])
    expect(r.effects).toEqual([{ kind: 'send', sessionId: 's1', text: TELL_RUNNING('Query.Run is now Query.Execute'), mode: 'later' }])
  })
  it('an assessment from any other session is refused', () => {
    const s = withAssessor(running('s1'), 'as1')
    const r = step(s, { type: 'assessment_reported', sessionId: 's1', senders: [], report: report() }, ctx())
    expect(r.reply).toEqual({ ok: false, error: NOT_LIVE })
    expect(r.state).toEqual(s)
  })
  it('tellRunning is not sent when the live session has called its tool', () => {
    const s = withAssessor(running('s1', { toolCalled: true }), 'as1')
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [], report: report({ tellRunning: 'x' }) }, ctx())
    expect(r.effects).toEqual([])
  })
  it('sizes the task_request cards the report names', () => {
    const s = withAssessor(state({ phase: 'running', asks: [reqAsk('k1'), reqAsk('k2', { messageId: 8 })] }), 'as1')
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [], report: report({ requests: [{ messageId: 8, size: 'changes_plan', note: 'adds a phase' }] }) }, ctx())
    expect(r.state.feature.asks?.[0]).toEqual(reqAsk('k1'))
    expect(r.state.feature.asks?.[1]).toMatchObject({ size: 'changes_plan', sizeNote: 'adds a phase' })
  })
  it('under absorbChanges ask, an absorbed report becomes a card', () => {
    const s = withAssessor(twoTasks('s1'), 'as1')
    const edited = s.tasks.map((t) => (t.id === 't2' ? { ...t, now: 'uses Execute' } : t))
    const rep = report({ calls: [{ text: 'call', taskId: 't2' }], taskEdits: [{ id: 't2', now: 'uses Execute' }], tellRunning: 'heads up' })
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [{ featureId: 'D', title: 'DAWGS' }], tasks: edited, seq: 2, report: rep }, ctx({ gates: gates({ absorbChanges: 'ask' }) }))
    expect(r.state.feature.asks).toEqual([{
      id: expect.any(String), at: NOW, kind: 'apply_calls', messageIds: [1], sessionId: 'as1', calls: [{ text: 'call', taskId: 't2' }],
      edits: [{ id: 't2', now: 'uses Execute' }], tellRunning: 'heads up',
    }])
    expect(r.state.tasks).toEqual(s.tasks)
    expect(r.state.feature.calls).toBeUndefined()
    expect(r.effects).toEqual([])
    const empty = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [], report: report() }, ctx({ gates: gates({ absorbChanges: 'ask' }) }))
    expect(empty.state.feature.asks).toBeUndefined()
  })
  it('under absorbChanges ask, a report with only tellRunning still becomes a card', () => {
    const s = withAssessor(twoTasks('s1'), 'as1')
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [], report: report({ tellRunning: 'heads up' }) }, ctx({ gates: gates({ absorbChanges: 'ask' }) }))
    expect(r.state.feature.asks).toEqual([{
      id: expect.any(String), at: NOW, kind: 'apply_calls', messageIds: [1], sessionId: 'as1', calls: [], edits: [], tellRunning: 'heads up',
    }])
    expect(r.effects).toEqual([])
  })
  it('an escalation is always a card', () => {
    const s = withAssessor(running('s1'), 'as1')
    const rep = report({ result: 'escalate', reasoning: 'it breaks t1', suggestion: 'replan', taskEdits: [{ id: 't1', want: 'x' }] })
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [{ featureId: 'D', title: 'DAWGS' }], report: rep }, ctx())
    expect(r.state.feature.asks).toEqual([{
      id: expect.any(String), at: NOW, kind: 'escalation', messageIds: [1], senders: ['DAWGS'], from: [{ featureId: 'D', title: 'DAWGS' }], sessionId: 'as1', reasoning: 'it breaks t1', suggestion: 'replan',
      edits: [{ id: 't1', want: 'x' }],
    }])
    expect(r.state.feature.calls).toBeUndefined()
  })
  it('absorbed edits on a running feature recheck a blocked first task', () => {
    const s = withAssessor(state({ phase: 'running' }, [task({ id: 't1', status: 'blocked', dependsOn: ['up/t3'] })]), 'as1')
    const r = step(s, { type: 'assessment_reported', sessionId: 'as1', senders: [], tasks: [task({ id: 't1', status: 'blocked' })], seq: 1, report: report({ taskEdits: [{ id: 't1', now: 'x' }] }) }, ctx({ head: 'h1' }))
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
  })
  it('a session that requests a task parks on finish and resumes once the request is accepted and approved', () => {
    const s = state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId: 's1', startHead: 'h0' }) }, [task({ status: 'implementing', startCommit: 'h0' })])
    const a = step(s, { type: 'task_requested', sessionId: 's1', taskId: 't1', request: pending() }, ctx())
    expect(a.reply).toEqual({ ok: true, text: REQUESTED_REPLY('DAWGS') })
    expect(a.state.tasks[0]).toMatchObject({ parked: 'implementer', requested: [pending()] })
    const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'half done' }, ctx({ head: 'h0', clean: true }))
    expect(b.reply).toEqual({ ok: true, text: PARKED_REPLY })
    expect(b.state.tasks[0].status).toBe('blocked')
    expect(b.state.feature.live).toBeUndefined()
    expect(b.effects).toEqual([])
    const c = step(b.state, { type: 'request_answered', requestId: 'r1', accepted: true, ref: 'D/t9' }, ctx())
    expect(c.state.tasks[0].dependsOn).toContain('D/t9')
    expect(c.state.tasks[0].requested ?? []).toEqual([])
    expect(c.state.tasks[0].status).toBe('blocked')
    const d = step(c.state, { type: 'dependencies_changed' }, ctx({ deps: { 'D/t9': { state: 'met' } } }))
    expect(d.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    const e = step(d.state, { type: 'upstream_linked', taskId: 't1', ok: true, links: [] }, ctx({ head: 'h2' }))
    expect(e.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    expect(e.state.tasks[0].parked).toBeUndefined()
    expect(e.state.tasks[0].startCommit).toBe('h0')
  })
  it('a parked finish still checks for leaks and a dirty tree', () => {
    const s = state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId: 's1', startHead: 'h0' }) }, [task({ status: 'implementing', parked: 'implementer', requested: [pending()] })])
    expect(step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h1', clean: true, leak: '/x' })).reply).toEqual({ ok: false, error: LINK_LEAK('/x') })
    const dirty = step(s, { type: 'task_finished', sessionId: 's1', summary: 'x' }, ctx({ head: 'h0', clean: false }))
    expect(dirty.reply).toEqual({ ok: false, error: DIRTY })
    expect(dirty.state.tasks[0].status).toBe('implementing')
  })
  it('the assessor may request a task for a waiting task, without parking it', () => {
    const s = withAssessor(state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId: 's1' }) }, [task({ status: 'implementing' }), task({ id: 't2', order: 2 })]), 'as1')
    const r = step(s, { type: 'task_requested', sessionId: 'as1', taskId: 't2', request: pending() }, ctx())
    expect(r.reply).toEqual({ ok: true, text: 'Sennit sent the request to DAWGS.' })
    expect(r.state.tasks[1].requested).toEqual([pending()])
    expect(r.state.tasks[1].parked).toBeUndefined()
    const started = step(s, { type: 'task_requested', sessionId: 'as1', taskId: 't1', request: pending() }, ctx())
    expect(started.reply).toEqual({ ok: false, error: 'Task t1 has started; request only for a waiting task.' })
    expect(started.state).toEqual(s)
  })
  it('a new-feature request adds its card; other sessions are refused', () => {
    const s = running('s1')
    const r = step(s, { type: 'task_requested', sessionId: 's1', taskId: 't1', request: pending({ featureId: undefined }), ask: newFeatureAsk('k1') }, ctx())
    expect(r.state.feature.asks).toEqual([newFeatureAsk('k1')])
    const other = step(s, { type: 'task_requested', sessionId: 'zz', taskId: 't1', request: pending() }, ctx())
    expect(other.reply).toEqual({ ok: false, error: NOT_LIVE })
    expect(other.state).toEqual(s)
  })
  it('a received request becomes a card', () => {
    expect(step(state({ phase: 'running' }), { type: 'request_received', ask: reqAsk('k1') }, ctx()).state.feature.asks).toEqual([reqAsk('k1')])
  })
  it('a declined request needs you; Retry runs the task again', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', parked: 'implementer', requested: [pending()] })])
    const a = step(s, { type: 'request_answered', requestId: 'r1', accepted: false, note: 'out of scope' }, ctx())
    expect(a.state.tasks[0]).toMatchObject({
      status: 'needs_you', requested: [pending({ state: 'declined', note: 'out of scope' })],
      needsYou: {
        reason: 'request_declined', detail: 'DAWGS declined "Add option": out of scope', retry: 'link',
        declined: { featureId: 'D', targetTitle: 'DAWGS', title: 'Add option', note: 'out of scope' },
      },
    })
    const b = step(a.state, act({ type: 'retry', taskId: 't1' }), ctx({ head: 'h1' }))
    expect(b.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    expect(b.state.tasks[0].parked).toBeUndefined()
    expect(b.state.tasks[0].requested).toEqual([pending({ state: 'declined', note: 'out of scope' })])
  })
  it('a declined request on a task still live only marks the entry', () => {
    const s = running('s1')
    s.tasks[0].requested = [pending()]
    const r = step(s, { type: 'request_answered', requestId: 'r1', accepted: false, note: 'no' }, ctx())
    expect(r.state.tasks[0].status).toBe('implementing')
    expect(r.state.tasks[0].requested?.[0]).toMatchObject({ state: 'declined', note: 'no' })
  })
  it('a request declined while its task is live sends the task to needs you when it finishes', () => {
    const s = state({ phase: 'running', live: live({ kind: 'implementer', taskId: 't1', sessionId: 's1', startHead: 'h0' }) }, [task({ status: 'implementing', startCommit: 'h0' })])
    const a = step(s, { type: 'task_requested', sessionId: 's1', taskId: 't1', request: pending() }, ctx())
    const b = step(a.state, { type: 'request_answered', requestId: 'r1', accepted: false, note: 'out of scope' }, ctx())
    const c = step(b.state, { type: 'task_finished', sessionId: 's1', summary: 'half done' }, ctx({ head: 'h0', clean: true }))
    expect(c.reply).toEqual({ ok: true, text: HANDED_TO_PERSON })
    expect(c.state.tasks[0]).toMatchObject({
      status: 'needs_you', needsYou: { reason: 'request_declined', detail: 'DAWGS declined "Add option": out of scope', retry: 'link' },
    })
    expect(c.state.feature.live).toBeUndefined()
    expect(c.effects).toEqual([])
  })
  it('a paused feature is never told news: its interrupted session stays stopped', () => {
    const paused = { ...running('s1'), feature: { ...running('s1').feature, paused: { resume: { kind: 'message' as const, sessionId: 's1' } } } }
    const a = withAssessor(paused, 'as1')
    expect(step(a, { type: 'assessment_reported', sessionId: 'as1', senders: [], report: report({ calls: [{ text: 'c' }], tellRunning: 'news' }) }, ctx()).effects).toEqual([])
    const ask: ApplyCallsAsk = { id: 'k1', at: T0, kind: 'apply_calls', messageIds: [4], sessionId: 'as1', calls: [{ text: 'c' }], edits: [], tellRunning: 'news' }
    const b = { ...paused, feature: { ...paused.feature, asks: [ask] } }
    expect(step(b, { type: 'ask_answered', askId: 'k1', accept: true }, ctx()).effects).toEqual([])
  })
  it('a declined request needs you only once no other request is pending', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', parked: 'implementer', requested: [pending(), pending({ id: 'r2', targetTitle: 'BHE' })] })])
    const a = step(s, { type: 'request_answered', requestId: 'r1', accepted: false, note: 'no' }, ctx())
    expect(a.state.tasks[0].status).toBe('blocked')
    expect(a.state.tasks[0].requested?.[0]).toMatchObject({ state: 'declined', note: 'no' })
    const b = step(a.state, { type: 'request_answered', requestId: 'r2', accepted: false, note: 'nope' }, ctx())
    expect(b.state.tasks[0]).toMatchObject({ status: 'needs_you', needsYou: { reason: 'request_declined', detail: 'BHE declined "Add option": nope', retry: 'link' } })
  })
  it('an answer for an unknown request is ignored', () => {
    const s = running('s1')
    expect(step(s, { type: 'request_answered', requestId: 'nope', accepted: true, ref: 'D/t9' }, ctx())).toMatchObject({ state: s, effects: [] })
  })
  it('a parked fixer resumes as a fixer once its request is accepted and linked', () => {
    const s = state({ phase: 'running', live: live({ kind: 'fixer', taskId: 't1', sessionId: 's1', startHead: 'h0' }) }, [task({ status: 'fixing', startCommit: 'h0', round: 1 })])
    const a = step(s, { type: 'task_requested', sessionId: 's1', taskId: 't1', request: pending() }, ctx())
    expect(a.state.tasks[0].parked).toBe('fixer')
    const b = step(a.state, { type: 'task_finished', sessionId: 's1', summary: 'half fixed' }, ctx({ head: 'h0', clean: true }))
    expect(b.reply).toEqual({ ok: true, text: PARKED_REPLY })
    const c = step(b.state, { type: 'request_answered', requestId: 'r1', accepted: true, ref: 'D/t9' }, ctx({ deps: { 'D/t9': { state: 'met' } } }))
    expect(c.effects).toEqual([{ kind: 'link', taskId: 't1' }])
    const d = step(c.state, { type: 'upstream_linked', taskId: 't1', ok: true, links: [] }, ctx({ head: 'h1' }))
    expect(d.effects).toEqual([{ kind: 'start_session', session: 'fixer', taskId: 't1' }])
    expect(d.state.tasks[0]).toMatchObject({ status: 'fixing' })
    expect(d.state.tasks[0].parked).toBeUndefined()
    expect(d.state.feature.live).toMatchObject({ kind: 'fixer', taskId: 't1' })
  })
  it('a parked fixer whose request was declined runs again as a fixer on Retry; an implementer stays one', () => {
    const declined = (parked: 'implementer' | 'fixer') => step(
      state({ phase: 'running' }, [task({ status: 'blocked', parked, requested: [pending()] })]),
      { type: 'request_answered', requestId: 'r1', accepted: false, note: 'no' }, ctx(),
    ).state
    const fixer = step(declined('fixer'), act({ type: 'retry', taskId: 't1' }), ctx({ head: 'h1' }))
    expect(fixer.effects).toEqual([{ kind: 'start_session', session: 'fixer', taskId: 't1' }])
    expect(fixer.state.tasks[0]).toMatchObject({ status: 'fixing' })
    expect(fixer.state.tasks[0].parked).toBeUndefined()
    const impl = step(declined('implementer'), act({ type: 'retry', taskId: 't1' }), ctx({ head: 'h1' }))
    expect(impl.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't1' }])
    expect(impl.state.tasks[0]).toMatchObject({ status: 'implementing' })
  })
  it('a late accept of a request already declined changes nothing', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', parked: 'implementer', requested: [pending()] })])
    const declined = step(s, { type: 'request_answered', requestId: 'r1', accepted: false, note: 'out of scope' }, ctx()).state
    expect(declined.tasks[0].status).toBe('needs_you')
    const late = step(declined, { type: 'request_answered', requestId: 'r1', accepted: true, ref: 'D/t9' }, ctx())
    expect(late).toMatchObject({ state: declined, effects: [] })
  })
  it('request_target_created points the pending request at the new feature', () => {
    const s = state({ phase: 'running' }, [task({ status: 'blocked', requested: [pending({ featureId: undefined })] })])
    expect(step(s, { type: 'request_target_created', requestId: 'r1', featureId: 'N' }, ctx()).state.tasks[0].requested).toEqual([pending({ featureId: 'N' })])
  })
  it('an assessor that stops without reporting fails; Retry starts it again', () => {
    const s = withAssessor(running('s1'), 'as1')
    const a = step(s, { type: 'turn_ended', sessionId: 'as1' }, ctx())
    expect(a.state.feature.assessor).toMatchObject({ status: 'failed', error: ASSESSOR_STOPPED })
    expect(a.state.tasks[0].status).toBe('implementing')
    const b = step(a.state, act({ type: 'retry' }), ctx())
    expect(b.error).toBeUndefined()
    expect(b.effects).toEqual([{ kind: 'start_assessor' }])
    expect(b.state.feature.assessor).toEqual({ id: 'a1', status: 'starting', messageIds: [1], toolCalled: false })
  })
  it('Retry on a blocked preparing feature retries the prepare first, as the attention order shows; the failed assessor waits', () => {
    const blocked = { reason: 'setup_failed' as const, detail: 'x', retry: 'prepare' as const }
    const s = withAssessor(state({ phase: 'preparing', blocked }), 'as1', { status: 'failed', error: 'x' })
    const r = step(s, act({ type: 'retry' }), ctx())
    expect(r.effects).toEqual([{ kind: 'prepare' }])
    expect(r.state.feature.blocked).toBeUndefined()
    expect(r.state.feature.assessor).toEqual(s.feature.assessor)
    const setup = withAssessor(
      state({ phase: 'preparing', blocked: { ...blocked, retry: 'setup' }, setup: { status: 'failed', command: 'npm i', output: 'x' } }), 'as1', { status: 'failed' },
    )
    expect(step(setup, act({ type: 'retry' }), ctx()).effects).toEqual([{ kind: 'run_setup' }])
    expect(step(r.state, act({ type: 'retry' }), ctx()).effects).toEqual([{ kind: 'start_assessor' }])
  })
  it('Retry on a blocked planning feature restarts the planner before a failed assessor', () => {
    const blocked = { reason: 'stopped_without_finishing' as const, detail: 'x', retry: 'planning' as const }
    const s = withAssessor(state({ phase: 'planning', blocked }), 'as1', { status: 'failed', error: 'x' })
    const r = step(s, act({ type: 'retry' }), ctx())
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'planning' }])
    expect(r.state.feature.assessor).toEqual(s.feature.assessor)
  })
  it('dismissing a failed assessor drops it and releases its messages; nothing else changes', () => {
    const s = withAssessor(running('s1'), 'as1', { status: 'failed', error: 'x' })
    const r = step(s, act({ type: 'dismiss_assessor' }), ctx())
    expect(r.error).toBeUndefined()
    expect(r.state.feature.assessor).toBeUndefined()
    expect(r.state.feature.assessorSessionIds).toEqual(['as1'])
    expect(r.effects).toEqual([{ kind: 'release_assessment', assessmentId: 'a1' }])
    expect(r.state.tasks).toEqual(s.tasks)
    expect(r.state.feature.live).toEqual(s.feature.live)
  })
  it('dismiss_assessor is refused unless the assessor failed', () => {
    const s = withAssessor(running('s1'), 'as1')
    expect(step(s, act({ type: 'dismiss_assessor' }), ctx())).toMatchObject({ state: s, effects: [], error: 'No failed assessment to dismiss.' })
    expect(step(running('s1'), act({ type: 'dismiss_assessor' }), ctx()).error).toBe('No failed assessment to dismiss.')
  })
  it('a restart clears a running assessor but keeps a failed one (Review Focus 3)', () => {
    expect(step(withAssessor(state({ phase: 'done' }), 'as1'), { type: 'restarted' }, ctx()).state.feature.assessor).toBeUndefined()
    expect(step(withAssessor(state({ phase: 'done' }), 'as1', { status: 'starting', sessionId: undefined }), { type: 'restarted' }, ctx()).state.feature.assessor).toBeUndefined()
    const failed = withAssessor(state({ phase: 'done' }), 'as1', { status: 'failed', error: 'x' })
    expect(step(failed, { type: 'restarted' }, ctx()).state.feature.assessor).toEqual(failed.feature.assessor)
  })
  it('accepting a requested task on a done feature reopens it', () => {
    const s = state({ phase: 'done', asks: [reqAsk('k1')] }, [task({ id: 't1', status: 'approved' })])
    const r = step(s, { type: 'ask_answered', askId: 'k1', accept: true, tasks: [...s.tasks, task({ id: 't2', order: 2 })], seq: 2 }, ctx({ head: 'h1' }))
    expect(r.state.feature.phase).toBe('running')
    expect(r.effects).toEqual([{ kind: 'start_session', session: 'implementer', taskId: 't2' }])
    expect(r.state.feature.asks).toEqual([])
    expect(r.state.feature.taskSeq).toBe(2)
  })
  it('accepting on a paused running feature takes the tasks and starts nothing', () => {
    const s = state({ phase: 'running', paused: { resume: { kind: 'none' } }, asks: [reqAsk('k1')] }, [task({ id: 't1', status: 'approved' })])
    const r = step(s, { type: 'ask_answered', askId: 'k1', accept: true, tasks: [...s.tasks, task({ id: 't2', order: 2 })], seq: 2 }, ctx({ head: 'h1' }))
    expect(r.state.tasks).toHaveLength(2)
    expect(r.effects).toEqual([])
  })
  it('accepting an apply_calls card records its calls and tells the running session', () => {
    const ask: ApplyCallsAsk = { id: 'k1', at: T0, kind: 'apply_calls', messageIds: [4], sessionId: 'as1', calls: [{ text: 'c' }], edits: [], tellRunning: 'news' }
    const s = { ...running('s1'), feature: { ...running('s1').feature, asks: [ask] } }
    const r = step(s, { type: 'ask_answered', askId: 'k1', accept: true }, ctx())
    expect(r.state.feature.calls).toEqual([{ id: expect.any(String), text: 'c', messageIds: [4], sessionId: 'as1', at: NOW }])
    expect(r.effects).toEqual([{ kind: 'send', sessionId: 's1', text: TELL_RUNNING('news'), mode: 'later' }])
    expect(r.state.feature.asks).toEqual([])
  })
  it('dismissing a card only removes it', () => {
    const ask: ApplyCallsAsk = { id: 'k1', at: T0, kind: 'apply_calls', messageIds: [4], sessionId: 'as1', calls: [{ text: 'c' }], edits: [] }
    const s = { ...running('s1'), feature: { ...running('s1').feature, asks: [ask] } }
    const r = step(s, { type: 'ask_answered', askId: 'k1', accept: false }, ctx())
    expect(r.state.feature.asks).toEqual([])
    expect(r.state.feature.calls).toBeUndefined()
    expect(r.effects).toEqual([])
  })
  it('declining a new-feature card declines the request', () => {
    const s = state({ phase: 'running', asks: [newFeatureAsk('k1')] }, [task({ status: 'blocked', parked: 'implementer', requested: [pending({ featureId: undefined })] })])
    const r = step(s, { type: 'ask_answered', askId: 'k1', accept: false }, ctx())
    expect(r.state.feature.asks).toEqual([])
    expect(r.state.tasks[0]).toMatchObject({
      status: 'needs_you', needsYou: {
        reason: 'request_declined', detail: 'DAWGS declined "Add option": No new feature was started for it.', retry: 'link',
        declined: { targetTitle: 'DAWGS', title: 'Add option', note: 'No new feature was started for it.' },
      },
    })
    expect(r.state.tasks[0].needsYou?.declined).not.toHaveProperty('featureId')
  })
  it('refuses an answer to a card that is gone', () => {
    const s = running('s1')
    const r = step(s, { type: 'ask_answered', askId: 'gone', accept: true }, ctx())
    expect(r.error).toBe('That card is no longer open.')
    expect(r.state).toEqual(s)
  })
  it('asks_withdrawn removes those cards', () => {
    const s = state({ phase: 'running', asks: [reqAsk('k1'), reqAsk('k2')] })
    expect(step(s, { type: 'asks_withdrawn', askIds: ['k1', 'zz'] }, ctx()).state.feature.asks).toEqual([reqAsk('k2')])
  })
})
