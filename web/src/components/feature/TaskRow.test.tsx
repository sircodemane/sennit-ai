// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import type { ProjectInfo } from '../../../../shared/types.ts'
import type { FeatureView, Task, TaskSession } from '../../../../shared/workflow.ts'
import { TaskRow } from './TaskRow.tsx'

const ses = (sessionId: string, kind: TaskSession['kind'], round: number): TaskSession => ({
  sessionId, kind, round, pass: 1, startHead: 'abc', at: '2026-01-01T00:00:00Z',
})

const show = (t: Task, over: Partial<FeatureView> = {}, onEdit?: (taskId: string) => void) => {
  const f = featureView({ tasks: [t], ...over })
  useSennit.setState({ features: { f1: f }, selectedFeatureId: 'f1' })
  render(<ul><TaskRow feature={f} task={t} index={1} onEdit={onEdit} /></ul>)
}

const posted = () => vi.spyOn(api, 'post').mockResolvedValue(featureView())

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TaskRow', () => {
  it('shows the number, title, status and a dot', () => {
    show(task({ title: 'Add the button', status: 'agent_review' }))
    expect(screen.getByText('1 · Add the button')).toBeTruthy()
    expect(screen.getByText('agent review')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'working' })).toBeTruthy()
  })

  it('has no Diff link before the task has a start commit', () => {
    show(task())
    expect(screen.queryByRole('button', { name: 'Diff' })).toBeNull()
  })

  it('opens the diff tab from Diff', async () => {
    show(task({ id: 't1', status: 'implementing', startCommit: 'abc' }))
    await userEvent.click(screen.getByRole('button', { name: 'Diff' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't1', tab: 'diff' })
  })

  it('links each session by its kind and marks the live one', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    posted()
    show(
      task({ status: 'agent_review', sessions: [ses('a', 'implementer', 0), ses('b', 'reviewer', 1), ses('c', 'fixer', 1), ses('d', 'reviewer', 2)] }),
      { live: { kind: 'reviewer', taskId: 't1', sessionId: 'd', toolCalled: false, followUpSent: false } },
    )
    expect(screen.getByRole('button', { name: 'implementer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'review 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'fixer 1' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'review 1' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'b' })
    // The live one goes back to following the feature.
    await userEvent.click(screen.getByRole('button', { name: 'review 2 ●' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
    expect(useSennit.getState().selectedSessionId).toBe('d')
  })

  it('closes the narrow overlay when a link changes the pane', async () => {
    show(task({ id: 't1', status: 'implementing', startCommit: 'abc' }))
    useSennit.setState({ panelOpen: true })
    await userEvent.click(screen.getByRole('button', { name: 'Diff' }))
    expect(useSennit.getState().panelOpen).toBe(false)
  })

  it('shows the agent review line', () => {
    show(task({ status: 'your_review', reviews: [{ pass: 1, round: 1, result: 'clean', important: 0, minor: 2, file: 'r.json' }] }))
    expect(screen.getByText('Agent review: clean (2 minor noted)')).toBeTruthy()
  })

  it('Approve posts approve for a task in your review', async () => {
    const post = posted()
    show(task({ id: 't1', status: 'your_review' }))
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'approve', taskId: 't1' })
  })

  it('Request changes needs a note and sends it trimmed', async () => {
    const post = posted()
    show(task({ id: 't1', status: 'your_review' }))
    await userEvent.click(screen.getByRole('button', { name: 'Request changes…' }))
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    await userEvent.type(screen.getByRole('textbox', { name: 'What should change?' }), '   ')
    expect(send.disabled).toBe(true)
    await userEvent.type(screen.getByRole('textbox', { name: 'What should change?' }), 'Quote the commas.  ')
    expect(send.disabled).toBe(false)
    await userEvent.click(send)
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'request_changes', taskId: 't1', note: 'Quote the commas.' })
  })

  it('Cancel closes the note without posting', async () => {
    const post = posted()
    show(task({ status: 'your_review' }))
    await userEvent.click(screen.getByRole('button', { name: 'Request changes…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('a stuck task says why and offers its actions, Nudge when it stopped', async () => {
    const post = posted()
    show(
      task({ id: 't1', status: 'needs_you', needsYou: { reason: 'stopped_without_finishing', detail: 'It ended its turn.', retry: 'implementer' } }),
      { live: { kind: 'implementer', taskId: 't1', sessionId: 's1', toolCalled: false, followUpSent: true } },
    )
    expect(screen.getByText('stopped without finishing: It ended its turn.')).toBeTruthy()
    for (const name of ['Retry', 'Request changes…', 'Approve anyway', 'Skip']) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit task' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Nudge' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'nudge' })
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'retry', taskId: 't1' })
    await userEvent.click(screen.getByRole('button', { name: 'Approve anyway' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'approve', taskId: 't1' })
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'skip', taskId: 't1' })
  })

  it('offers no Nudge for other reasons, and Edit task only when given', async () => {
    const onEdit = vi.fn()
    show(task({ id: 't1', status: 'needs_you', needsYou: { reason: 'review_limit', detail: 'Three rounds.', retry: 'reviewer' } }), {}, onEdit)
    expect(screen.queryByRole('button', { name: 'Nudge' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Edit task' }))
    expect(onEdit).toHaveBeenCalledWith('t1')
  })

  it('shows the server refusal for a task action', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'Task t1 is approved; that isn\'t possible now.'))
    show(task({ id: 't1', status: 'your_review' }))
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect((await screen.findByRole('alert')).textContent).toBe("Task t1 is approved; that isn't possible now.")
  })

  it('offers Retry for a task whose link failed, and no Request changes', async () => {
    const post = posted()
    show(task({ id: 't1', status: 'needs_you', dependsOn: ['up/t1'], needsYou: { reason: 'link_failed', detail: 'No clone.', retry: 'link' } }))
    expect(screen.queryByRole('button', { name: 'Request changes…' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'retry', taskId: 't1' })
  })

  it('a ready blocked task offers Start', async () => {
    const post = posted()
    show(task({ id: 't1', status: 'blocked', ready: true, dependsOn: ['up/t1'] }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'start_task', taskId: 't1' })
  })

  it('a blocked task says what it waits on, with no Start until ready', () => {
    const up = featureView({ id: 'up', title: 'Upstream', tasks: [task({ id: 'a', order: 1, status: 'approved' }), task({ id: 'b', order: 2, status: 'implementing' })] })
    const t = task({ id: 't1', status: 'blocked', dependsOn: ['up/a', 'up/b', 'gone/t9'] })
    const f = featureView({ tasks: [t] })
    useSennit.setState({ features: { f1: f, up }, selectedFeatureId: 'f1' })
    render(<ul><TaskRow feature={f} task={t} index={1} /></ul>)
    // "Waiting on" is inside the link, so a wrapping link never leaves it alone on its own line.
    expect(screen.getByRole('button', { name: 'Waiting on Upstream · task 2: Add the button, which is being built' })).toBeTruthy()
    expect(screen.getByText('Waiting on a deleted feature')).toBeTruthy()
    expect(screen.queryByText(/task 1:/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })

  it('offers Remove dependency per external ref on a blocked task', async () => {
    const post = posted()
    const up = featureView({ id: 'up', title: 'Upstream', tasks: [task({ id: 'a' })] })
    const t = task({ id: 't2', status: 'blocked', dependsOn: ['t1', 'up/a', 'gone/t9'] })
    const f = featureView({ tasks: [t] })
    useSennit.setState({ features: { f1: f, up }, selectedFeatureId: 'f1' })
    render(<ul><TaskRow feature={f} task={t} index={1} /></ul>)
    expect(screen.getAllByRole('button', { name: /^Remove dependency/ })).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Remove dependency on Upstream · task 1' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'remove_dependency', taskId: 't2', ref: 'up/a' })
    await userEvent.click(screen.getByRole('button', { name: 'Remove dependency on a deleted feature' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'remove_dependency', taskId: 't2', ref: 'gone/t9' })
  })

  it('tells two dependencies into one feature apart by task number', () => {
    const up = featureView({ id: 'up', title: 'Upstream', tasks: [task({ id: 'a', order: 1 }), task({ id: 'b', order: 2 })] })
    const t = task({ id: 't2', status: 'blocked', dependsOn: ['up/a', 'up/b', 'up/zz'] })
    const f = featureView({ tasks: [t] })
    useSennit.setState({ features: { f1: f, up }, selectedFeatureId: 'f1' })
    render(<ul><TaskRow feature={f} task={t} index={1} /></ul>)
    expect(screen.getByRole('button', { name: 'Remove dependency on Upstream · task 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove dependency on Upstream · task 2' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove dependency on Upstream' })).toBeTruthy()
  })

  it('offers Remove dependency for a lost dependency, a merge conflict or a failed link only', () => {
    for (const reason of ['dependency_lost', 'stack_conflict', 'link_failed'] as const) {
      show(task({ status: 'needs_you', dependsOn: ['up/a'], needsYou: { reason, detail: 'x', retry: 'link' } }))
      expect(screen.getByRole('button', { name: 'Remove dependency on a deleted feature' })).toBeTruthy()
      cleanup()
    }
    show(task({ status: 'needs_you', dependsOn: ['up/a'], needsYou: { reason: 'session_failed', detail: 'x', retry: 'implementer' } }))
    expect(screen.queryByRole('button', { name: /^Remove dependency/ })).toBeNull()
  })

  it('offers no task actions outside the running phase', () => {
    show(task({ status: 'your_review' }), { phase: 'done' })
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  describe('across features', () => {
    const projects = [{ id: 'pd', name: 'DAWGS' }, { id: 'pc', name: 'BloodHound CE' }] as ProjectInfo[]
    const dawgs = () => featureView({
      id: 'fd', projectId: 'pd', title: 'Add the query option',
      tasks: [task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2 }), task({ id: 't3', order: 3, status: 'agent_review', title: 'Add the query option' })],
    })
    const bhceT2 = () => task({ id: 't2', order: 2, status: 'blocked', dependsOn: ['fd/t3'] })
    const bhce = (over: Partial<FeatureView> = {}) => featureView({
      id: 'fc', projectId: 'pc', title: 'Use the query option', tasks: [task({ id: 't1', order: 1, status: 'approved' }), bhceT2()], ...over,
    })
    const showIn = (f: FeatureView, t: Task) => {
      useSennit.setState({ features: { fd: dawgs(), fc: bhce(), [f.id]: f }, projects, selectedFeatureId: f.id })
      render(<ul><TaskRow feature={f} task={t} index={f.tasks.indexOf(t) + 1} /></ul>)
    }

    it('links a blocked task to what it waits on, in any phase', async () => {
      const f = bhce({ phase: 'plan_review' })
      showIn(f, f.tasks[1]!)
      await userEvent.click(screen.getByRole('button', { name: 'Waiting on DAWGS · task 3: Add the query option, which is in agent review' }))
      expect(useSennit.getState().selectedFeatureId).toBe('fd')
      expect(useSennit.getState().panelOpen).toBe(true)
    })

    it('says which tasks elsewhere wait on this one', () => {
      const f = dawgs()
      showIn(f, f.tasks[2]!)
      expect(screen.getByText('BloodHound CE · Use the query option · task 2 waits on this')).toBeTruthy()
    })

    it('lists two features of one other project without repeating a line', () => {
      const f = dawgs()
      const second = featureView({ id: 'fc2', projectId: 'pc', title: 'Show the limit', tasks: [task({ id: 't1', order: 1, status: 'blocked', dependsOn: ['fd/t3'] })] })
      useSennit.setState({ features: { fd: f, fc: bhce(), fc2: second }, projects, selectedFeatureId: 'fd' })
      render(<ul><TaskRow feature={f} task={f.tasks[2]!} index={3} /></ul>)
      expect(screen.getByText('BloodHound CE · Use the query option · task 2 waits on this')).toBeTruthy()
      expect(screen.getByText('BloodHound CE · Show the limit · task 1 waits on this')).toBeTruthy()
    })

    it('shows calls made on the task with a why link to the assessment', async () => {
      const f = bhce({ calls: [{ id: 'c1', text: 'used Query.Execute', taskId: 't1', sessionId: 'as1', messageIds: [1], at: '2026-01-01T00:00:00Z' }] })
      vi.spyOn(api, 'get').mockResolvedValue([])
      showIn(f, f.tasks[0]!)
      expect(screen.getByText(/Call made: used Query.Execute/)).toBeTruthy()
      await userEvent.click(screen.getByRole('button', { name: 'why' }))
      expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'as1' })
    })

    it('shows a pending request, a parked task and who requested a task', () => {
      const t = task({
        id: 't2', order: 2, status: 'waiting', parked: 'implementer',
        requested: [{ id: 'r1', projectId: 'pc', featureId: 'fc', targetTitle: 'Use the query option', title: 'A limit', state: 'pending' }],
        requestedBy: { featureId: 'fc', taskId: 't2', title: 'Use the query option' },
      })
      const f = featureView({ id: 'fd', projectId: 'pd', title: 'Add the query option', tasks: [task({ id: 't1', order: 1 }), t] })
      showIn(f, t)
      expect(screen.getByText('Asked BloodHound CE for "A limit"; waiting for an answer')).toBeTruthy()
      expect(screen.getByText('Finished for now; carries on when its request is done')).toBeTruthy()
      expect(screen.getByText('Requested by BloodHound CE · task 2')).toBeTruthy()
    })

    it('shows two requests with the same words as two lines', () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const r = { projectId: 'pc', featureId: 'fc', targetTitle: 'Use the query option', title: 'A limit', state: 'pending' as const }
      const t = task({ id: 't2', order: 2, status: 'waiting', requested: [{ id: 'r1', ...r }, { id: 'r2', ...r }] })
      const f = featureView({ id: 'fd', projectId: 'pd', title: 'Add the query option', tasks: [task({ id: 't1', order: 1 }), t] })
      showIn(f, t)
      expect(screen.getAllByText('Asked BloodHound CE for "A limit"; waiting for an answer')).toHaveLength(2)
      expect(err.mock.calls.some((c) => String(c[0]).includes('same key'))).toBe(false)
    })

    it('names who declined a request by its project when elsewhere, by its title in the same project', () => {
      const need = (featureId: string, targetTitle: string) => ({
        reason: 'request_declined' as const, detail: `${targetTitle} declined "A limit": no`, retry: 'link' as const,
        declined: { featureId, targetTitle, title: 'A limit', note: 'no' },
      })
      const elsewhere = task({ id: 't2', order: 2, status: 'needs_you', needsYou: need('fd', 'Add the query option') })
      showIn(bhce({ tasks: [task({ id: 't1', order: 1, status: 'approved' }), elsewhere] }), elsewhere)
      expect(screen.getByText('request declined: DAWGS declined "A limit": no')).toBeTruthy()
      cleanup()
      const sibling = featureView({ id: 'fs', projectId: 'pc', title: 'Fix ingest' })
      const same = task({ id: 't2', order: 2, status: 'needs_you', needsYou: need('fs', 'Fix ingest') })
      const f = bhce({ tasks: [task({ id: 't1', order: 1, status: 'approved' }), same] })
      useSennit.setState({ features: { fd: dawgs(), fc: f, fs: sibling }, projects, selectedFeatureId: 'fc' })
      render(<ul><TaskRow feature={f} task={same} index={2} /></ul>)
      expect(screen.getByText('request declined: Fix ingest declined "A limit": no')).toBeTruthy()
    })

    it('shows a declined request saved before it carried an id by its stored detail', () => {
      const t = task({ id: 't2', order: 2, status: 'needs_you', needsYou: { reason: 'request_declined', detail: 'Add the query option declined "A limit": no', retry: 'link' } })
      showIn(bhce({ tasks: [task({ id: 't1', order: 1, status: 'approved' }), t] }), t)
      expect(screen.getByText('request declined: Add the query option declined "A limit": no')).toBeTruthy()
    })

    it('names a requester that is not in the store by the title it left', () => {
      const t = task({ requestedBy: { featureId: 'gone', taskId: 't1', title: 'Old feature' } })
      show(t)
      expect(screen.getByText('Requested by Old feature')).toBeTruthy()
    })
  })
})
