// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import type { FeaturePane } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import { FeatureScreen } from './FeatureScreen.tsx'
import type { SessionSummary } from '../../../../shared/types.ts'

const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', projectId: 'p1', title: 'Implementer chat', cwd: '/x', model: 'm', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', state: 'working', openDecisions: 0, backgroundTasks: 0,
  ...over,
})

const feature = featureView({
  tasks: [task({ id: 't1', order: 1, title: 'CSV writer' }), task({ id: 't2', order: 2, title: 'Export endpoint', sessions: [{ sessionId: 's1', kind: 'implementer', round: 0, pass: 1, startHead: 'abc', at: '2026-01-01T00:00:00Z' }] })],
  live: { kind: 'implementer', taskId: 't2', sessionId: 's1', toolCalled: false, followUpSent: false },
  specVersion: 2,
})

const open = (pane: FeaturePane, f = feature) =>
  useSennit.setState({ features: { f1: f }, selectedFeatureId: 'f1', featurePane: pane, sessions: { s1: session() } })

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('FeatureScreen', () => {
  it('shows the live implementer chat with its heading', () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    open({ kind: 'session', sessionId: 's1' })
    useSennit.setState({ selectedSessionId: 's1', sessions: { s1: session({ workflow: { featureId: 'f1', taskId: 't2', role: 'implementer', kind: 'implementer' } }) } })
    render(<FeatureScreen />)
    expect(screen.getByText('Task 2 · Export endpoint · implementer (live)')).toBeTruthy()
  })

  it('marks the heading (live) in a live pane, and not for another session', () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    const tagged = session({ workflow: { featureId: 'f1', taskId: 't2', role: 'implementer', kind: 'implementer' } })
    open({ kind: 'live' })
    useSennit.setState({ selectedSessionId: 's1', sessions: { s1: tagged } })
    render(<FeatureScreen />)
    expect(screen.getByText('Task 2 · Export endpoint · implementer (live)')).toBeTruthy()
    cleanup()
    open({ kind: 'live' }, { ...feature, live: undefined })
    useSennit.setState({ selectedSessionId: 's1', sessions: { s1: tagged } })
    render(<FeatureScreen />)
    expect(screen.getByText('Task 2 · Export endpoint · implementer')).toBeTruthy()
  })

  it('says a picked session is gone, with a way back to following the feature', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    vi.spyOn(api, 'post').mockResolvedValue(undefined)
    open({ kind: 'session', sessionId: 'gone' })
    render(<FeatureScreen />)
    expect(screen.getByText('This session is gone.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Follow the feature' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
    expect(useSennit.getState().selectedSessionId).toBe('s1')
  })

  it('says Starting… while the requirements session has not started', () => {
    open({ kind: 'live' }, featureView({ phase: 'requirements' }))
    render(<FeatureScreen />)
    expect(screen.getByText('Starting…')).toBeTruthy()
  })

  it('toggles the task panel with the Tasks button', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    open({ kind: 'live' })
    render(<FeatureScreen />)
    const panel = screen.getByRole('complementary', { name: 'Tasks' })
    const button = screen.getByRole('button', { name: 'Tasks' })
    expect(panel.getAttribute('data-open')).toBe('false')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(button)
    expect(panel.getAttribute('data-open')).toBe('true')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(button)
    expect(panel.getAttribute('data-open')).toBe('false')
  })

  it('renders the fetched spec under its version', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ version: 2, markdown: '# Export spec' })
    open({ kind: 'spec' })
    render(<FeatureScreen />)
    expect(await screen.findByRole('heading', { name: 'Export spec' })).toBeTruthy()
    expect(screen.getByText('Spec (version 2)')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/features/f1/spec')
  })

  it('says No spec yet. on a 404', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new api.ApiError(404, 'No spec yet.'))
    open({ kind: 'spec' })
    render(<FeatureScreen />)
    expect(await screen.findByText('No spec yet.')).toBeTruthy()
  })

  it('shows other spec errors with Try again', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new api.ApiError(500, 'Disk broke')).mockResolvedValue({ version: 2, markdown: 'ok text' })
    open({ kind: 'spec' })
    render(<FeatureScreen />)
    expect(await screen.findByText('Disk broke')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('ok text')).toBeTruthy())
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('renders the plan from the tasks', () => {
    open({ kind: 'plan' })
    render(<FeatureScreen />)
    expect(screen.getByRole('heading', { name: '1. CSV writer' })).toBeTruthy()
  })

  it("keeps the task editor to its own feature when you switch features", async () => {
    const a = featureView({ phase: 'plan_review', tasks: [task({ id: 't1', order: 1, title: 'A first' })] })
    const b = featureView({ id: 'f2', title: 'Import CSV', phase: 'plan_review', tasks: [task({ id: 't1', order: 1, title: 'B first' })] })
    const post = vi.spyOn(api, 'post').mockImplementation(async () => useSennit.getState().features.f2)
    useSennit.setState({ features: { f1: a, f2: b }, selectedFeatureId: 'f1', featurePane: { kind: 'plan' } })
    render(<FeatureScreen />)
    const title = () => screen.getByLabelText('Title') as HTMLInputElement
    await userEvent.type(title(), ' edited')
    act(() => useSennit.setState({ selectedFeatureId: 'f2' }))
    expect(title().value).toBe('B first')
    await userEvent.type(title(), '!')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(post).toHaveBeenCalledWith('/api/features/f2/act', {
      type: 'set_tasks',
      tasks: [{ id: 't1', title: 'B first!', now: 'No export.', want: 'An export button.', doneWhen: 'It downloads a CSV.', areas: [], dependsOn: [] }],
    })
  })

  it('opens a task on its diff and switches to the agent review tab', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    open({ kind: 'task', taskId: 't2', tab: 'diff' })
    render(<FeatureScreen />)
    expect(screen.getByText('Task 2 · Export endpoint')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Diff' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('No changes')).toBeTruthy()
    await userEvent.click(screen.getByRole('tab', { name: 'Agent review' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't2', tab: 'review' })
    expect(await screen.findByText('No agent review yet.')).toBeTruthy()
  })

  it('shows the implementer chat on its tab, or says there is none', () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    open({ kind: 'task', taskId: 't2', tab: 'implementer' })
    useSennit.setState({ selectedSessionId: 's1', sessions: { s1: session({ workflow: { featureId: 'f1', taskId: 't2', role: 'implementer', kind: 'implementer' } }) } })
    render(<FeatureScreen />)
    expect(screen.getByText('Task 2 · Export endpoint · implementer (live)')).toBeTruthy()
    cleanup()
    open({ kind: 'task', taskId: 't1', tab: 'implementer' })
    render(<FeatureScreen />)
    expect(screen.getByText('No implementer session yet.')).toBeTruthy()
  })

  it('says so when the task no longer exists', () => {
    open({ kind: 'task', taskId: 'gone', tab: 'diff' })
    render(<FeatureScreen />)
    expect(screen.getByText('This task no longer exists.')).toBeTruthy()
  })
})
