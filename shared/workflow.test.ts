import { describe, expect, it } from 'vitest'
import { DEFAULT_WORKFLOW_GATES, featureAttention, pushPending, workflowGatesFor } from './workflow.ts'
import type { Feature, FeatureView, PushBackGate, PushState, Task } from './workflow.ts'

function view(over: { push?: PushState; pushBack?: PushBackGate; tasks?: Task[] }): FeatureView {
  const f: Feature = {
    id: 'f', projectId: 'p', title: 't', slug: 't', createdAt: '', updatedAt: '',
    phase: 'done', specVersion: 1, tasksEdited: false, planningSessionIds: [], push: over.push,
  }
  return { ...f, tasks: over.tasks ?? [], gates: { ...DEFAULT_WORKFLOW_GATES, pushBack: over.pushBack ?? 'auto' } }
}

describe('featureAttention for a push', () => {
  it('flags a failed push in a done feature under auto', () => {
    expect(featureAttention(view({ push: { target: 'b', pushed: 'a', error: 'x' } }))).toEqual({ kind: 'push' })
  })
  it('flags a pending push with no error under ask', () => {
    expect(featureAttention(view({ pushBack: 'ask', push: { target: 'b', pushed: 'a' } }))).toEqual({ kind: 'push' })
  })
  it('does not flag a pending push with no error under auto', () => {
    expect(featureAttention(view({ push: { target: 'b', pushed: 'a' } }))).toBeUndefined()
  })
  it('does not flag when the target is already pushed', () => {
    expect(featureAttention(view({ pushBack: 'ask', push: { target: 'a', pushed: 'a', error: 'x' } }))).toBeUndefined()
  })
  it('puts a task waiting on your review before the push', () => {
    const task = { id: 't1', order: 1, status: 'your_review' } as Task
    expect(featureAttention(view({ tasks: [task], push: { target: 'b', pushed: 'a', error: 'x' } }))).toEqual({ kind: 'task_review', taskId: 't1' })
  })
})

describe('pushPending', () => {
  it('is true only when a target differs from what was pushed', () => {
    expect(pushPending(view({ push: { target: 'b', pushed: 'a' } }))).toBe(true)
    expect(pushPending(view({ push: { target: 'b' } }))).toBe(true)
    expect(pushPending(view({ push: { target: 'a', pushed: 'a' } }))).toBe(false)
    expect(pushPending(view({ push: {} }))).toBe(false)
    expect(pushPending(view({}))).toBe(false)
  })
})

describe('workflowGatesFor pushBack', () => {
  it('defaults to auto and lets a project override', () => {
    const s = { gates: { ...DEFAULT_WORKFLOW_GATES }, projects: { q: { gates: { pushBack: 'off' as const } } } }
    expect(workflowGatesFor(s, 'p').pushBack).toBe('auto')
    expect(workflowGatesFor(s, 'q').pushBack).toBe('off')
  })
})
