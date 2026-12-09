// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../api.ts'
import { handleServerEvent, initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import type { FeatureAction, FeatureView, TaskEdit } from '../../../../shared/workflow.ts'
import { TaskEditor, toEdits } from './TaskEditor.tsx'

const current = () => useSennit.getState().features.f1

/** The editor on the feature as the store has it, the way the panel renders it. */
function Live() {
  const f = useSennit((s) => s.features.f1)
  return <TaskEditor feature={f} />
}

const show = (f: FeatureView) => {
  useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id })
  render(<Live />)
}

/** A server that applies set_tasks and start to the stored feature. */
const server = () =>
  vi.spyOn(api, 'post').mockImplementation(async (_path, body) => {
    const a = body as FeatureAction
    const f = current()
    if (a.type === 'set_tasks') {
      return { ...f, tasksEdited: true, tasks: a.tasks.map((e, i) => task({ ...e, id: e.id ?? `n${i + 1}`, order: i + 1 })) }
    }
    if (a.type === 'start') return { ...f, phase: 'preparing' }
    return f
  })

const cards = () => within(screen.getByRole('list', { name: 'Edit tasks' })).getAllByRole('listitem')
const field = (card: HTMLElement, name: string) => within(card).getByLabelText(name) as HTMLInputElement

const two = () =>
  featureView({
    phase: 'plan_review',
    tasks: [
      task({ id: 't1', order: 1, title: 'First', areas: ['web/'] }),
      task({ id: 't2', order: 2, title: 'Second', dependsOn: ['t1'], testFirst: 'A failing test.' }),
    ],
  })

const edit = (over: Partial<TaskEdit>): TaskEdit => ({
  title: 'Add the button', now: 'No export.', want: 'An export button.', doneWhen: 'It downloads a CSV.', areas: [], dependsOn: [], ...over,
})

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('toEdits', () => {
  it('keeps ids, drops a blank testFirst and splits areas by line', () => {
    expect(
      toEdits([
        { key: 't1', locked: false, id: 't1', title: 'A', now: 'n', want: 'w', doneWhen: 'd', testFirst: '  ', areas: [' web/ ', '', 'server/'], dependsOn: [] },
        { key: 'new-1', locked: false, title: 'B', now: '', want: 'w', doneWhen: 'd', testFirst: 'Test it.', areas: [], dependsOn: ['t1'] },
      ]),
    ).toEqual([
      { id: 't1', title: 'A', now: 'n', want: 'w', doneWhen: 'd', areas: ['web/', 'server/'], dependsOn: [] },
      { title: 'B', now: '', want: 'w', doneWhen: 'd', testFirst: 'Test it.', areas: [], dependsOn: ['t1'] },
    ])
  })
})

describe('TaskEditor', () => {
  it('posts set_tasks with the new title and every other task unchanged', async () => {
    const post = server()
    show(two())
    const title = field(cards()[0], 'Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'Renamed')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', {
      type: 'set_tasks',
      tasks: [
        edit({ id: 't1', title: 'Renamed', areas: ['web/'] }),
        edit({ id: 't2', title: 'Second', dependsOn: ['t1'], testFirst: 'A failing test.' }),
      ],
    })
  })

  it('shows each field of a task and its earlier tasks to depend on', () => {
    show(two())
    const second = cards()[1]
    expect(field(second, 'Now').value).toBe('No export.')
    expect(field(second, 'Want').value).toBe('An export button.')
    expect(field(second, 'Done when').value).toBe('It downloads a CSV.')
    expect(field(second, 'Test first').value).toBe('A failing test.')
    expect(field(cards()[0], 'Areas').value).toBe('web/')
    expect(within(second).getByRole('checkbox', { name: '1' })).toHaveProperty('checked', true)
    expect(within(cards()[0]).queryByRole('checkbox')).toBeNull()
  })

  it('keeps a dependency on a task moved below it visible, so it can be unticked', async () => {
    const post = server()
    show(two())
    await userEvent.click(within(cards()[1]).getByRole('button', { name: 'Move up' }))
    const dep = within(cards()[0]).getByRole('checkbox', { name: '2 (comes after this task)' }) as HTMLInputElement
    expect(dep.checked).toBe(true)
    expect(within(cards()[1]).getByRole('checkbox', { name: '1' })).toHaveProperty('checked', false)
    await userEvent.click(dep)
    expect(within(cards()[0]).queryByRole('checkbox')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((post.mock.calls[0][1] as { tasks: TaskEdit[] }).tasks[0]).toMatchObject({ id: 't2', dependsOn: [] })
  })

  it('shows a dependency on a task no longer in the list as removed, and lets it go', async () => {
    const post = server()
    show(featureView({ phase: 'plan_review', tasks: [task({ id: 't1', order: 1, title: 'Only', dependsOn: ['t9'] })] }))
    const dep = within(cards()[0]).getByRole('checkbox', { name: 'a removed task' }) as HTMLInputElement
    expect(dep.checked).toBe(true)
    await userEvent.click(dep)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((post.mock.calls[0][1] as { tasks: TaskEdit[] }).tasks[0]).toMatchObject({ id: 't1', dependsOn: [] })
  })

  it('sends an added task without an id, and Delete removes one', async () => {
    const post = server()
    show(two())
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
    expect(cards()).toHaveLength(3)
    await userEvent.type(field(cards()[2], 'Title'), 'Third')
    await userEvent.click(within(cards()[0]).getByRole('button', { name: 'Delete' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const body = post.mock.calls[0][1] as { tasks: TaskEdit[] }
    expect(body.tasks.map((t) => t.title)).toEqual(['Second', 'Third'])
    expect(body.tasks[0]).toEqual(edit({ id: 't2', title: 'Second', testFirst: 'A failing test.' }))
    expect(body.tasks[1]).not.toHaveProperty('id')
  })

  it('moves a task up and down', async () => {
    const post = server()
    show(two())
    expect((within(cards()[0]).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(cards()[1]).getByRole('button', { name: 'Move down' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(within(cards()[1]).getByRole('button', { name: 'Move up' }))
    expect(field(cards()[0], 'Title').value).toBe('Second')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((post.mock.calls[0][1] as { tasks: TaskEdit[] }).tasks.map((t) => t.id)).toEqual(['t2', 't1'])
  })

  it('locks a started task: no inputs, and the task under it cannot move above it', () => {
    show(featureView({
      phase: 'running',
      tasks: [task({ id: 't1', order: 1, title: 'Done one', status: 'approved' }), task({ id: 't2', order: 2, title: 'Next' })],
    }))
    const [locked, next] = cards()
    expect(within(locked).queryByRole('textbox')).toBeNull()
    expect(within(locked).queryByRole('button')).toBeNull()
    expect(within(locked).getByText('1 · Done one')).toBeTruthy()
    expect((within(next).getByRole('button', { name: 'Move up' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps the draft when the feature updates mid-edit', async () => {
    show(two())
    const title = field(cards()[0], 'Title')
    await userEvent.clear(title)
    await userEvent.type(title, 'Mine')
    act(() => {
      handleServerEvent({ type: 'feature.updated', feature: { ...current(), tasks: [task({ id: 't1', order: 1, title: 'Theirs' })] } })
    })
    expect(field(cards()[0], 'Title').value).toBe('Mine')
    expect(cards()).toHaveLength(2)
  })

  it('Start with a dirty draft saves first, then starts', async () => {
    const post = server()
    show(two())
    await userEvent.type(field(cards()[0], 'Title'), '!')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(post.mock.calls.map((c) => (c[1] as FeatureAction).type)).toEqual(['set_tasks', 'start'])
  })

  it('Start with nothing changed only starts', async () => {
    const post = server()
    show(two())
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(post.mock.calls.map((c) => (c[1] as FeatureAction).type)).toEqual(['start'])
  })

  it('never starts when the save is refused, and shows every line of the refusal', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'Task 1 needs a title.\nTask 2 needs a want.'))
    show(two())
    await userEvent.clear(field(cards()[0], 'Title'))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(post.mock.calls.map((c) => (c[1] as FeatureAction).type)).toEqual(['set_tasks'])
    expect((await screen.findByRole('alert')).textContent).toBe('Task 1 needs a title.\nTask 2 needs a want.')
    expect(field(cards()[0], 'Title').value).toBe('')
  })

  it('sends a locked task exactly as stored, untrimmed areas and blank testFirst included', async () => {
    const post = server()
    const done = task({ id: 't1', order: 1, title: 'Done one', status: 'approved', areas: [' web/ ', ''], testFirst: ' ' })
    show(featureView({ phase: 'running', tasks: [done, task({ id: 't2', order: 2, title: 'Next' })] }))
    await userEvent.type(field(cards()[1], 'Title'), '!')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    const sent = (post.mock.calls[0][1] as { tasks: TaskEdit[] }).tasks[0]
    expect(sent).toEqual({ id: 't1', title: 'Done one', now: 'No export.', want: 'An export button.', doneWhen: 'It downloads a CSV.', testFirst: ' ', areas: [' web/ ', ''], dependsOn: [] })
  })

  it('holds the draft still while a save is in flight', async () => {
    let answer!: (f: FeatureView) => void
    vi.spyOn(api, 'post').mockImplementation(() => new Promise((res) => { answer = res as (f: FeatureView) => void }))
    show(two())
    await userEvent.type(field(cards()[0], 'Title'), '!')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(field(cards()[0], 'Title').disabled).toBe(true)
    expect(field(cards()[1], 'Areas').disabled).toBe(true)
    expect((within(cards()[1]).getByRole('checkbox', { name: '1' }) as HTMLInputElement).disabled).toBe(true)
    for (const name of ['Move up', 'Delete']) expect((within(cards()[1]).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => answer(current()))
    expect(field(cards()[0], 'Title').disabled).toBe(false)
  })

  it('offers no Start outside plan review', () => {
    show({ ...two(), phase: 'running' })
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })
})
