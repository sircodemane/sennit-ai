// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Ask, TaskRequestAsk } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import { RequestEditor } from './RequestEditor.tsx'
import { TaskPanel } from './TaskPanel.tsx'

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const path = '/api/features/fd/act'
const posted = () => vi.spyOn(api, 'post').mockImplementation(async () => featureView({ id: 'fd' }))
const ask = (): TaskRequestAsk =>
  ({
    id: 'a1', at: new Date().toISOString(), kind: 'task_request', messageId: 1, requestId: 'r1',
    from: { featureId: 'fb', taskId: 'x', title: 'BHCE' }, why: 'No limit today.',
    task: { title: 'Support a limit', now: 'n', want: 'w', doneWhen: 'd', areas: ['dawgs/query'] },
  }) as TaskRequestAsk
const feature = (a: Ask[]) => featureView({ id: 'fd', title: 'Add it', tasks: [task({ id: 't1' })], asks: a })

describe('RequestEditor', () => {
  it('names the requester by its project when it is in another one', () => {
    useSennit.setState({
      projects: [{ id: 'p1', name: 'DAWGS' }, { id: 'p2', name: 'BHCE' }] as never,
      features: { fb: featureView({ id: 'fb', title: 'Use it', projectId: 'p2' }) },
    })
    const a = { ...ask(), from: { featureId: 'fb', taskId: 'x', title: 'Use it' } }
    render(<RequestEditor feature={featureView({ id: 'fd', projectId: 'p1', asks: [a] })} ask={a} onClose={() => {}} />)
    expect(screen.getByText('Task requested by BHCE')).toBeTruthy()
  })

  it('accepts the request with the edited task', async () => {
    const post = posted()
    const onClose = vi.fn()
    useSennit.setState({ askEdit: { featureId: 'fd', askId: 'a1' } })
    render(<RequestEditor feature={feature([ask()])} ask={ask()} onClose={onClose} />)
    expect(screen.getByText('Task requested by BHCE')).toBeTruthy()
    expect(screen.getByText('No limit today.')).toBeTruthy()
    const title = screen.getByLabelText('Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'Support a page limit')
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(post).toHaveBeenCalledWith(path, {
      type: 'answer_ask', askId: 'a1', answer: 'accept',
      task: { title: 'Support a page limit', now: 'n', want: 'w', doneWhen: 'd', areas: ['dawgs/query'] },
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('trims areas and keeps a typed testFirst', async () => {
    const post = posted()
    render(<RequestEditor feature={feature([ask()])} ask={ask()} onClose={() => {}} />)
    await userEvent.type(screen.getByLabelText('Test first'), 'a test')
    const areas = screen.getByLabelText('Areas')
    await userEvent.clear(areas)
    await userEvent.type(areas, ' a/b {Enter}{Enter}c')
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(post).toHaveBeenCalledWith(path, expect.objectContaining({ task: expect.objectContaining({ testFirst: 'a test', areas: ['a/b', 'c'] }) }))
  })

  it('will not accept with a blank required field', async () => {
    const post = posted()
    render(<RequestEditor feature={feature([ask()])} ask={ask()} onClose={() => {}} />)
    await userEvent.clear(screen.getByLabelText('Want'))
    const accept = screen.getByRole('button', { name: 'Accept' }) as HTMLButtonElement
    expect(accept.disabled).toBe(true)
    await userEvent.click(accept)
    expect(post).not.toHaveBeenCalled()
  })

  it('disables Accept until the feature has a saved plan', () => {
    for (const phase of ['requirements', 'planning'] as const) {
      render(<RequestEditor feature={{ ...feature([ask()]), phase }} ask={ask()} onClose={() => {}} />)
      expect((screen.getByRole('button', { name: 'Accept' }) as HTMLButtonElement).disabled).toBe(true)
      expect(screen.getByText('Accept once its plan is saved')).toBeTruthy()
      cleanup()
    }
  })

  it('stays open and shows the refusal when the server rejects', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(409, 'Out of date.'))
    const onClose = vi.fn()
    render(<RequestEditor feature={feature([ask()])} ask={ask()} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Out of date.')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Title')).toBeTruthy()
  })

  it('Cancel closes without posting', async () => {
    const post = posted()
    const onClose = vi.fn()
    render(<RequestEditor feature={feature([ask()])} ask={ask()} onClose={onClose} />)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('the panel shows it only while the ask exists', () => {
    useSennit.setState({ askEdit: { featureId: 'fd', askId: 'a1' } })
    const { unmount } = render(<TaskPanel feature={feature([ask()])} />)
    expect(screen.getByText('Task requested by BHCE')).toBeTruthy()
    unmount()
    render(<TaskPanel feature={feature([])} />)
    expect(screen.queryByText('Task requested by BHCE')).toBeNull()
    expect(useSennit.getState().askEdit).toBeNull()
  })
})
