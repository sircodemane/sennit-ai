// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ask, FeatureView, ProposedTask } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import { Inbox } from '../Inbox.tsx'
import { AskCard, StartReadyCard } from './AskCard.tsx'

const proposed: ProposedTask = { title: 'Support a limit', now: 'none', want: 'a limit', doneWhen: 'it limits', areas: [] }
const project = (id: string, name: string) => ({ id, name }) as never

beforeEach(() => useSennit.setState({ ...initialState, projects: [project('p1', 'DAWGS'), project('p2', 'BHCE')] }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const posted = () => vi.spyOn(api, 'post').mockImplementation(async () => featureView({ id: 'fd' }))

const requestAsk = (over: Record<string, unknown> = {}): Ask =>
  ({
    id: 'a1', at: new Date().toISOString(), kind: 'task_request', messageId: 1, requestId: 'r1',
    from: { featureId: 'fb', taskId: 'x', title: 'BHCE' }, task: proposed, why: 'No limit today.', ...over,
  }) as Ask

const renderCard = (ask: Ask) => {
  const f = featureView({ id: 'fd', title: 'Add the query option', projectId: 'p1', tasks: [task({ id: 't1' })], asks: [ask] })
  useSennit.setState({ features: { fd: f, fb: featureView({ id: 'fb', title: 'Use it', projectId: 'p2' }) } })
  render(<AskCard feature={f} ask={ask} />)
  return f
}

describe('AskCard', () => {
  it('accepts a task request in the card', async () => {
    const post = posted()
    renderCard(requestAsk({ size: 'small', placement: { position: 2, reason: 'after the schema' } }))
    expect(screen.getByText('small, in scope')).toBeTruthy()
    expect(screen.getByText('DAWGS · Add the query option')).toBeTruthy()
    expect(screen.getByText('Why: No limit today.')).toBeTruthy()
    expect(screen.getByText('Goes in as task 2: after the schema')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(post).toHaveBeenCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a1', answer: 'accept' })
  })

  it('names the requester by its project, not the feature title the server stores', () => {
    renderCard(requestAsk({ from: { featureId: 'fb', taskId: 'x', title: 'Use it' } }))
    expect(screen.getByText('Task requested by BHCE')).toBeTruthy()
    expect(screen.queryByText('Task requested by Use it')).toBeNull()
  })

  it('declines with an optional note', async () => {
    const post = posted()
    renderCard(requestAsk({ size: 'changes_plan' }))
    expect(screen.getByText('changes the plan')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Decline…' }))
    await userEvent.type(screen.getByLabelText('Why? (BHCE sees this)'), '  not now ')
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(post).toHaveBeenCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a1', answer: 'decline', note: 'not now' })
  })

  it('will not decline without a note, and Cancel closes the box', async () => {
    const post = posted()
    renderCard(requestAsk())
    await userEvent.click(screen.getByRole('button', { name: 'Decline…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Why? (BHCE sees this)')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Decline…' }))
    const decline = screen.getByRole('button', { name: 'Decline' }) as HTMLButtonElement
    expect(decline.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Why? (BHCE sees this)'), '   ')
    expect(decline.disabled).toBe(true)
    await userEvent.click(decline)
    expect(post).not.toHaveBeenCalled()
  })

  it('hides Accept and Edit… until the target feature has a saved plan', () => {
    for (const phase of ['requirements', 'planning'] as const) {
      const f = featureView({ id: 'fd', title: 'Add the query option', projectId: 'p1', phase, tasks: [], asks: [requestAsk()] })
      useSennit.setState({ features: { fd: f } })
      render(<AskCard feature={f} ask={requestAsk()} />)
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Edit…' })).toBeNull()
      expect(screen.getByText('Accept once its plan is saved')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Decline…' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
      cleanup()
    }
  })

  it('Edit… opens the feature with the request in the panel', async () => {
    renderCard(requestAsk())
    await userEvent.click(screen.getByRole('button', { name: 'Edit…' }))
    expect(useSennit.getState()).toMatchObject({ askEdit: { featureId: 'fd', askId: 'a1' }, selectedFeatureId: 'fd', panelOpen: true })
  })

  it('offers Apply suggested edits only when there are edits', async () => {
    const esc = (edits: unknown[]) =>
      ({ id: 'a2', at: new Date().toISOString(), kind: 'escalation', messageIds: [1], senders: ['DAWGS'], sessionId: 'as1', reasoning: 'It changed.', suggestion: 'Re-plan task 2.', edits }) as Ask
    const { unmount } = render(<div />)
    unmount()
    renderCard(esc([]))
    expect(screen.queryByRole('button', { name: 'Apply suggested edits' })).toBeNull()
    expect(screen.getByText('It changed.')).toBeTruthy()
    expect(screen.getByText('Re-plan task 2.')).toBeTruthy()
    cleanup()
    const post = posted()
    renderCard(esc([{ id: 't1', want: 'x' }]))
    await userEvent.click(screen.getByRole('button', { name: 'Apply suggested edits' }))
    expect(post).toHaveBeenCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a2', answer: 'accept' })
  })

  it('names escalation senders by their project when elsewhere, by their title in the same project', () => {
    const esc = (over: Record<string, unknown>) =>
      ({ id: 'a2', at: new Date().toISOString(), kind: 'escalation', messageIds: [1], senders: ['Use it'], sessionId: 'as1', reasoning: 'r', suggestion: '', edits: [], ...over }) as Ask
    const f = featureView({ id: 'fd', title: 'Add the query option', projectId: 'p1' })
    const sibling = featureView({ id: 'fs', title: 'Fix ingest', projectId: 'p1' })
    useSennit.setState({ features: { fd: f, fs: sibling, fb: featureView({ id: 'fb', title: 'Use it', projectId: 'p2' }) } })
    render(<AskCard feature={f} ask={esc({ from: [{ featureId: 'fb', title: 'Use it' }, { featureId: 'fs', title: 'Fix ingest' }] })} />)
    expect(screen.getByText('BHCE, Fix ingest changed something this relies on')).toBeTruthy()
    cleanup()
    // Saved before escalations carried ids: the titles it kept.
    render(<AskCard feature={f} ask={esc({})} />)
    expect(screen.getByText('Use it changed something this relies on')).toBeTruthy()
  })

  it('opens the assessment from an escalation', async () => {
    renderCard(
      ({ id: 'a2', at: new Date().toISOString(), kind: 'escalation', messageIds: [1], senders: ['DAWGS'], sessionId: 'as1', reasoning: 'r', suggestion: '', edits: [] }) as Ask,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'as1' })
    expect(useSennit.getState().selectedFeatureId).toBe('fd')
  })

  it('applies or dismisses small changes', async () => {
    const post = posted()
    const ask = ({ id: 'a3', at: new Date().toISOString(), kind: 'apply_calls', messageIds: [1], sessionId: 'as1', calls: [{ text: 'Use Execute' }, { text: 'Rename option' }], edits: [] }) as Ask
    renderCard(ask)
    expect(screen.getByText('Use Execute')).toBeTruthy()
    expect(screen.getByText('Rename option')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a3', answer: 'accept' })
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a3', answer: 'decline' })
  })

  it('offers a new feature for a request with nowhere to go', async () => {
    const post = posted()
    renderCard(
      ({ id: 'a4', at: new Date().toISOString(), kind: 'new_feature', requestId: 'r', taskId: 't1', projectId: 'p2', projectName: 'BHCE', task: proposed, why: 'Need it.' }) as Ask,
    )
    expect(screen.getByText('Task 1 asked for "Support a limit". Why: Need it.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Start a new feature' }))
    expect(post).toHaveBeenCalledWith('/api/features/fd/act', { type: 'answer_ask', askId: 'a4', answer: 'accept' })
  })

  it('keeps the card and shows the server refusal', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(409, 'This card is out of date.'))
    renderCard(
      ({ id: 'a3', at: new Date().toISOString(), kind: 'apply_calls', messageIds: [1], sessionId: 'as1', calls: [{ text: 'x' }], edits: [] }) as Ask,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This card is out of date.')
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('StartReadyCard', () => {
  it('starts a ready task from its card', async () => {
    const post = posted()
    const other: FeatureView = featureView({ id: 'fx', title: 'Graph', projectId: 'p2', tasks: [task({ id: 'a', order: 1 }), task({ id: 'b', order: 2 }), task({ id: 'c', order: 3, status: 'approved' })] })
    const f = featureView({ id: 'fd', projectId: 'p1', tasks: [task({ id: 't1', order: 1 }), task({ id: 't2', order: 2, dependsOn: ['fx/c'] })] })
    useSennit.setState({ features: { fd: f, fx: other } })
    render(<StartReadyCard feature={f} taskId="t2" />)
    expect(screen.getByText('Ready to start task 2')).toBeTruthy()
    expect(screen.getByText('BHCE task 3 → approved')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(post).toHaveBeenCalledWith('/api/features/fd/act', { type: 'start_task', taskId: 't2' })
  })
})

describe('Inbox with asks', () => {
  it('shows two cards for a feature with two asks', () => {
    const a1 = requestAsk()
    const a2 = requestAsk({ id: 'a2' })
    const f = featureView({ id: 'fd', projectId: 'p1', tasks: [task()], asks: [a1, a2] })
    useSennit.setState({ features: { fd: f } })
    const { container } = render(<Inbox />)
    expect(container.querySelectorAll('[data-ask-card]').length).toBe(2)
  })
})
