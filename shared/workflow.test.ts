import { describe, expect, it } from 'vitest'
import { DEFAULT_WORKFLOW_GATES, featureAttention, formatRef, isExternalRef, parseRef, pushPending, setupCommandFor, workflowGatesFor } from './workflow.ts'
import type { FeatureView, PushBackGate, PushState, Task, WorkflowSettings } from './workflow.ts'

const task = (o: Partial<Task>): Task => ({
  id: 't', order: 0, title: 'T', now: '', want: '', doneWhen: '', areas: [], dependsOn: [],
  status: 'waiting', pass: 1, round: 0, roundBase: 0, sessions: [], reviews: [], ...o,
})
const view = (o: Partial<FeatureView>, tasks: Task[]): FeatureView => ({
  id: 'f', projectId: 'p', title: 'F', slug: 'f', createdAt: '', updatedAt: '', phase: 'running',
  specVersion: 1, tasksEdited: false, planningSessionIds: [], tasks, gates: DEFAULT_WORKFLOW_GATES, landing: [], inbound: [], ...o,
})

describe('workflow settings helpers', () => {
  it('project gates override the person per field', () => {
    const s: WorkflowSettings = { gates: DEFAULT_WORKFLOW_GATES, projects: { p: { gates: { taskReview: 'human' } } } }
    expect(workflowGatesFor(s, 'p')).toEqual({ ...DEFAULT_WORKFLOW_GATES, taskReview: 'human' })
    expect(workflowGatesFor(s, 'other')).toEqual(DEFAULT_WORKFLOW_GATES)
  })
  it('a blank setup command is none', () => {
    expect(setupCommandFor({ gates: DEFAULT_WORKFLOW_GATES, projects: { p: { setupCommand: '  ' } } }, 'p')).toBeUndefined()
    expect(setupCommandFor({ gates: DEFAULT_WORKFLOW_GATES, projects: { p: { setupCommand: ' npm i ' } } }, 'p')).toBe('npm i')
  })
})

describe('featureAttention', () => {
  it('blocked, then plan review, then the first task needing you', () => {
    const v = view({ phase: 'running' }, [task({ id: 't1', status: 'your_review' }), task({ id: 't2', status: 'waiting' })])
    expect(featureAttention(v)).toEqual({ kind: 'task_review', taskId: 't1' })
    expect(featureAttention({ ...v, blocked: { reason: 'setup_failed', detail: 'x', retry: 'setup' } })).toEqual({ kind: 'needs_you', reason: 'setup_failed' })
    expect(featureAttention(view({ phase: 'plan_review' }, []))).toEqual({ kind: 'plan_review' })
    expect(featureAttention(view({ phase: 'running' }, [task({ status: 'approved' })]))).toBeUndefined()
  })
  it('a stuck task outranks a review, by order', () => {
    const v = view({}, [
      task({ id: 'b', order: 2, status: 'needs_you', needsYou: { reason: 'review_limit', detail: '', retry: 'reviewer' } }),
      task({ id: 'a', order: 1, status: 'your_review' }),
    ])
    expect(featureAttention(v)).toEqual({ kind: 'needs_you', taskId: 'b', reason: 'review_limit' })
  })
})

const pushView = (o: { push?: PushState; pushBack?: PushBackGate }, tasks: Task[] = []): FeatureView =>
  view({ phase: 'done', push: o.push, gates: { ...DEFAULT_WORKFLOW_GATES, pushBack: o.pushBack ?? 'auto' } }, tasks)

describe('featureAttention for a push', () => {
  it('flags a failed push in a done feature under auto', () => {
    expect(featureAttention(pushView({ push: { target: 'b', pushed: 'a', error: 'x' } }))).toEqual({ kind: 'push' })
  })
  it('flags a pending push with no error under ask', () => {
    expect(featureAttention(pushView({ pushBack: 'ask', push: { target: 'b', pushed: 'a' } }))).toEqual({ kind: 'push' })
  })
  it('does not flag a pending push with no error under auto', () => {
    expect(featureAttention(pushView({ push: { target: 'b', pushed: 'a' } }))).toBeUndefined()
  })
  it('does not flag when the target is already pushed', () => {
    expect(featureAttention(pushView({ pushBack: 'ask', push: { target: 'a', pushed: 'a', error: 'x' } }))).toBeUndefined()
  })
  it('puts a task waiting on your review before the push', () => {
    const t = task({ id: 't1', order: 1, status: 'your_review' })
    expect(featureAttention(pushView({ push: { target: 'b', pushed: 'a', error: 'x' } }, [t]))).toEqual({ kind: 'task_review', taskId: 't1' })
  })
})

describe('pushPending', () => {
  it('is true only when a target differs from what was pushed', () => {
    expect(pushPending(view({ push: { target: 'b', pushed: 'a' } }, []))).toBe(true)
    expect(pushPending(view({ push: { target: 'b' } }, []))).toBe(true)
    expect(pushPending(view({ push: { target: 'a', pushed: 'a' } }, []))).toBe(false)
    expect(pushPending(view({ push: {} }, []))).toBe(false)
    expect(pushPending(view({}, []))).toBe(false)
  })
})

describe('workflowGatesFor pushBack', () => {
  it('defaults to auto and lets a project override', () => {
    const s: WorkflowSettings = { gates: DEFAULT_WORKFLOW_GATES, projects: { q: { gates: { pushBack: 'off' } } } }
    expect(workflowGatesFor(s, 'p').pushBack).toBe('auto')
    expect(workflowGatesFor(s, 'q').pushBack).toBe('off')
  })
})

describe('qualified refs', () => {
  it('parses and formats qualified refs', () => {
    expect(formatRef('f-1', 't3')).toBe('f-1/t3')
    expect(parseRef('f-1/t3')).toEqual({ featureId: 'f-1', taskId: 't3' })
    expect(parseRef('t3')).toBeUndefined()
    expect(parseRef('a/b/c')).toBeUndefined()
    expect(isExternalRef('f-1/t3')).toBe(true)
    expect(isExternalRef('t3')).toBe(false)
  })
})

describe('dependencyStart gate', () => {
  it('defaults to auto and takes project overrides', () => {
    expect(DEFAULT_WORKFLOW_GATES.dependencyStart).toBe('auto')
    const s: WorkflowSettings = { gates: DEFAULT_WORKFLOW_GATES, projects: { p1: { gates: { dependencyStart: 'ask' } } } }
    expect(workflowGatesFor(s, 'p1').dependencyStart).toBe('ask')
    expect(workflowGatesFor(s, 'p2').dependencyStart).toBe('auto')
  })
})

describe('featureAttention for a ready blocked task', () => {
  const ready = task({ id: 't2', order: 2, status: 'blocked', ready: true })
  it('asks for a start, after reviews and before a push', () => {
    const push = { target: 'b', pushed: 'a' }
    const v = view({ phase: 'running', push, gates: { ...DEFAULT_WORKFLOW_GATES, pushBack: 'ask' } }, [task({ id: 't1', order: 1, status: 'approved' }), ready])
    expect(featureAttention(v)).toEqual({ kind: 'start_ready', taskId: 't2' })
    const reviewing = view({ phase: 'running' }, [task({ id: 't1', order: 1, status: 'your_review' }), ready])
    expect(featureAttention(reviewing)).toEqual({ kind: 'task_review', taskId: 't1' })
  })
  it('a blocked task that is not ready asks for nothing', () => {
    expect(featureAttention(view({}, [task({ status: 'blocked' })]))).toBeUndefined()
  })
})

describe('message gates and asks', () => {
  const proposed = { title: 'T', now: '', want: '', doneWhen: '', areas: [] }
  const ask = { id: 'a1', at: '', kind: 'task_request' as const, messageId: 1, requestId: 'r', from: { featureId: 'g', taskId: 't1', title: 'G' }, task: proposed, why: 'w' }
  it('defaults the new gates and takes project overrides', () => {
    expect(DEFAULT_WORKFLOW_GATES).toMatchObject({ absorbChanges: 'auto', taskRequests: 'ask' })
    const s = { gates: DEFAULT_WORKFLOW_GATES, projects: { p1: { gates: { taskRequests: 'auto' as const } } } }
    expect(workflowGatesFor(s, 'p1').taskRequests).toBe('auto')
    expect(workflowGatesFor({ gates: DEFAULT_WORKFLOW_GATES, projects: { p1: { gates: { absorbChanges: 'ask' as const } } } }, 'p1').absorbChanges).toBe('ask')
  })
  it('a failed assessor needs you; an ask comes after task review and before start ready', () => {
    expect(featureAttention(view({ assessor: { id: 'x', status: 'failed', messageIds: [], toolCalled: false } }, []))).toEqual({ kind: 'needs_you', reason: 'assessor_failed' })
    expect(featureAttention(view({ asks: [ask] }, [task({ id: 't1', order: 1, status: 'your_review' })]))).toEqual({ kind: 'task_review', taskId: 't1' })
    const blockedReady = task({ id: 't2', order: 2, status: 'blocked', ready: true })
    expect(featureAttention(view({ asks: [ask] }, [blockedReady]))).toEqual({ kind: 'ask', askId: 'a1' })
  })
  it('a blocked feature comes before a failed assessor', () => {
    const failed = { id: 'x', status: 'failed' as const, messageIds: [], toolCalled: false }
    const blocked = { reason: 'setup_failed' as const, detail: 'x', retry: 'prepare' as const }
    expect(featureAttention(view({ phase: 'preparing', blocked, assessor: failed }, []))).toEqual({ kind: 'needs_you', reason: 'setup_failed' })
  })
})
