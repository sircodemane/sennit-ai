// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WORKFLOW_GATES } from '../../../../shared/workflow.ts'
import type { ProjectInfo } from '../../../../shared/types.ts'
import type { FeatureView, StreamMessage } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import { TaskPanel } from './TaskPanel.tsx'

const show = (f: FeatureView) => {
  useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id })
  render(<TaskPanel feature={f} />)
}

const posted = () => vi.spyOn(api, 'post').mockImplementation(async (_path, body) => ({ ...featureView(), ...(body as object) }))

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TaskPanel', () => {
  it('shows the title in a heading inside the Tasks aside', () => {
    show(featureView())
    const panel = screen.getByRole('complementary', { name: 'Tasks' })
    expect(within(panel).getByRole('heading', { name: 'Export CSV' })).toBeTruthy()
  })

  it('marks the current stage and greys the stages still to come', () => {
    show(featureView({ phase: 'plan_review', tasks: [task()] }))
    const stages = screen.getByRole('list', { name: 'Stages' })
    expect(within(stages).getByText('Planning').closest('li')!.getAttribute('aria-current')).toBe('step')
    expect(within(stages).getByText('Requirements').closest('li')!.getAttribute('data-state')).toBe('done')
    expect(within(stages).getByText('Running').closest('li')!.getAttribute('data-state')).toBe('later')
    expect(within(stages).getByText('Testing').closest('li')!.getAttribute('title')).toBe('Coming later')
    expect(within(stages).getByText('Finalize').closest('li')!.getAttribute('title')).toBe('Coming later')
  })

  it('marks Running done once the feature is done', () => {
    show(featureView({ phase: 'done', tasks: [task({ status: 'approved' })] }))
    const stages = screen.getByRole('list', { name: 'Stages' })
    expect(within(stages).getByText('Running').closest('li')!.getAttribute('data-state')).toBe('done')
    expect(within(stages).queryByText('Running')!.closest('li')!.getAttribute('aria-current')).toBeNull()
  })

  it('links the spec, the plan, the branch and the review setting', async () => {
    show(featureView({
      tasks: [task()],
      worktree: { branch: 'sennit/export-csv', path: '/w', sessionCwd: '/w', baseCommit: 'abc' },
    }))
    expect(screen.getByText('sennit/export-csv')).toBeTruthy()
    expect(screen.getByText('Review: Agent, then you')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Spec' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'spec' })
    await userEvent.click(screen.getByRole('button', { name: 'Plan' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'plan' })
  })

  it('has no Spec link before a spec and no Plan link before tasks', () => {
    show(featureView({ phase: 'requirements', specVersion: 0 }))
    expect(screen.queryByRole('button', { name: 'Spec' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull()
  })

  it('disables Plan it until Claude saves a spec', () => {
    const post = posted()
    show(featureView({ phase: 'requirements', specVersion: 0 }))
    expect((screen.getByRole('button', { name: 'Plan it' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Claude saves a spec first')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
  })

  it('posts plan_it once there is a spec', async () => {
    const post = posted()
    show(featureView({ phase: 'requirements', specVersion: 1 }))
    await userEvent.click(screen.getByRole('button', { name: 'Plan it' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'plan_it' })
  })

  it('offers Re-plan and Back to requirements in plan review', async () => {
    const post = posted()
    show(featureView({ phase: 'plan_review', tasks: [task()] }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to requirements' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'back_to_requirements' })
    await userEvent.click(screen.getByRole('button', { name: 'Re-plan' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'replan' })
  })

  it('asks before re-planning over edited tasks; Replace confirms', async () => {
    const post = posted()
    show(featureView({ phase: 'plan_review', tasksEdited: true, tasks: [task()] }))
    await userEvent.click(screen.getByRole('button', { name: 'Re-plan' }))
    expect(screen.getByText("You've edited the tasks. Replace them with a new plan?")).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'replan', confirmReplace: true })
  })

  it('Keep mine posts nothing and closes the question', async () => {
    const post = posted()
    show(featureView({ phase: 'plan_review', tasksEdited: true, tasks: [task()] }))
    await userEvent.click(screen.getByRole('button', { name: 'Re-plan' }))
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect(post).not.toHaveBeenCalled()
    expect(screen.queryByText("You've edited the tasks. Replace them with a new plan?")).toBeNull()
  })

  it("shows the server's refusal under the actions", async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'Sennit is starting a session; try again in a moment.'))
    show(featureView({ phase: 'running', tasks: [task({ status: 'implementing' })] }))
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Sennit is starting a session; try again in a moment.')
  })

  it('offers Resume with the line Paused when paused', async () => {
    const post = posted()
    show(featureView({ phase: 'running', paused: { resume: { kind: 'none' } }, tasks: [task()] }))
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.getByText('Paused')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'resume' })
  })

  it('offers no Pause in plan review or when done', () => {
    show(featureView({ phase: 'plan_review', tasks: [task()] }))
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    cleanup()
    show(featureView({ phase: 'done', tasks: [task({ status: 'approved' })] }))
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
  })

  it('blocked by a failed setup offers Retry and Continue anyway', async () => {
    const post = posted()
    show(featureView({
      phase: 'preparing',
      blocked: { reason: 'setup_failed', detail: 'npm ERR! missing script', retry: 'setup' },
      setup: { status: 'failed', command: 'npm install', output: 'npm ERR! missing script' },
    }))
    expect(screen.getByText('Needs you: setup failed')).toBeTruthy()
    expect(screen.getByText('Setup: npm install')).toBeTruthy()
    expect(screen.getByText('failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Nudge' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Continue anyway' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'continue_anyway' })
  })

  it('blocked in planning offers Retry and Nudge when the planner stopped', async () => {
    const post = posted()
    show(featureView({
      phase: 'planning',
      planningSessionIds: ['p1'],
      live: { kind: 'planning', sessionId: 'p1', toolCalled: false, followUpSent: true },
      blocked: { reason: 'stopped_without_finishing', detail: 'The planner stopped.', retry: 'planning' },
    }))
    expect(screen.queryByRole('button', { name: 'Continue anyway' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Nudge' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'nudge' })
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/act', { type: 'retry' })
  })

  it('says the branch has every task approved when done', () => {
    show(featureView({
      phase: 'done',
      worktree: { branch: 'sennit/export-csv', path: '/w/export-csv', sessionCwd: '/w/export-csv', baseCommit: 'abc' },
      tasks: [task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2, status: 'approved' }), task({ id: 't3', order: 3, status: 'approved' })],
    }))
    expect(screen.getByText('Branch sennit/export-csv has all 3 tasks approved.')).toBeTruthy()
    expect(screen.getByText('/w/export-csv')).toBeTruthy()
  })

  const clone = { branch: 'sennit/export-csv', path: '/w/export-csv', sessionCwd: '/w/export-csv', baseCommit: 'abc' }

  it('says the work is in the project folder when nothing is pending', () => {
    show(featureView({ clone, push: { target: 'c1', pushed: 'c1' } }))
    expect(screen.getByText('In your project folder')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Push to project folder' })).toBeNull()
  })

  it('says nothing about the project folder before anything was pushed or is waiting', () => {
    show(featureView({ phase: 'running', clone }))
    expect(screen.queryByText(/project folder/)).toBeNull()
  })

  it('shows the clone path while the feature runs under the off gate, so you can fetch from it', () => {
    const off = { ...DEFAULT_WORKFLOW_GATES, pushBack: 'off' as const }
    const homeClone = { ...clone, path: '/home/me/clones/p/export-csv' }
    useSennit.setState({ homeDir: '/home/me' })
    show(featureView({ phase: 'running', clone: homeClone, gates: off }))
    expect(screen.getByText('~/clones/p/export-csv').getAttribute('title')).toBe(homeClone.path)
    cleanup()
    show(featureView({ phase: 'running', clone: homeClone, gates: off, push: { target: 'c2' } }))
    expect(screen.getByText('~/clones/p/export-csv')).toBeTruthy()
    expect(screen.getByText('Not in your project folder yet')).toBeTruthy()
    cleanup()
    show(featureView({ phase: 'running', clone: homeClone }))
    expect(screen.queryByText('~/clones/p/export-csv')).toBeNull() // auto pushes it for you
  })

  it('offers the push button when a push is pending under ask, and posts push', async () => {
    const post = posted()
    show(featureView({ clone, gates: { ...DEFAULT_WORKFLOW_GATES, pushBack: 'ask' }, push: { target: 'c2', pushed: 'c1' } }))
    expect(screen.getByText('Not in your project folder yet')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Push to project folder' }))
    expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'push' })
  })

  it('shows pushing under auto, and the error with the button after a failure', () => {
    show(featureView({ clone, push: { target: 'c2' } }))
    expect(screen.getByText('Pushing to your project folder…')).toBeTruthy()
    cleanup()
    show(featureView({ clone, push: { target: 'c2', error: 'Checkout is busy.' } }))
    expect(screen.getByText('Not in your project folder yet')).toBeTruthy()
    expect(screen.getByText('Checkout is busy.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Push to project folder' })).toBeTruthy()
  })

  it('warns when done with a push still pending, and shows where the clone is', () => {
    const homeClone = { ...clone, path: '/home/me/clones/p/export-csv' }
    useSennit.setState({ homeDir: '/home/me' })
    show(featureView({ phase: 'done', clone: homeClone, push: { target: 'c2' }, tasks: [task({ status: 'approved' })] }))
    expect(screen.getByText('Branch sennit/export-csv has all 1 tasks approved.')).toBeTruthy()
    expect(screen.getByText('~/clones/p/export-csv').getAttribute('title')).toBe(homeClone.path)
    expect(screen.getByText("The latest approved work is only in Sennit's clone so far.")).toBeTruthy()
  })

  it('offers no Retry for a feature started in a worktree', () => {
    show(featureView({ phase: 'preparing', blocked: { reason: 'started_in_worktree', detail: 'x', retry: 'setup' } }))
    expect(screen.getByText('Needs you: started in a worktree')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('lists the tasks by order', () => {
    show(featureView({ tasks: [task({ id: 't2', order: 2, title: 'Second' }), task({ id: 't1', order: 1, title: 'First' })] }))
    const rows = within(screen.getByRole('list', { name: 'Task list' })).getAllByRole('listitem')
    expect(rows.map((r) => r.querySelector('[data-task-title]')!.textContent)).toEqual(['1 · First', '2 · Second'])
  })

  it('drops the re-plan question once the feature leaves plan review', async () => {
    posted()
    const f = featureView({ phase: 'plan_review', tasksEdited: true, tasks: [task()] })
    useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id })
    const { rerender } = render(<TaskPanel feature={f} />)
    await userEvent.click(screen.getByRole('button', { name: 'Re-plan' }))
    expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy()
    rerender(<TaskPanel feature={{ ...f, phase: 'preparing' }} />)
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull()
    rerender(<TaskPanel feature={f} />)
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Re-plan' })).toBeTruthy()
  })

  it('shows the task editor in place of the list in plan review', () => {
    show(featureView({ phase: 'plan_review', tasks: [task()] }))
    expect(screen.queryByRole('list', { name: 'Task list' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Edit tasks' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  })

  it('opens the editor from Edit tasks while running, and Close returns to the list', async () => {
    show(featureView({ phase: 'running', tasks: [task()] }))
    expect(screen.queryByRole('list', { name: 'Edit tasks' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Edit tasks' }))
    expect(screen.getByRole('list', { name: 'Edit tasks' })).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Task list' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('list', { name: 'Task list' })).toBeTruthy()
  })

  it("Edit task on a stuck task opens the editor at that task's title", async () => {
    show(featureView({
      phase: 'running',
      tasks: [
        task({ id: 't1', order: 1, title: 'First', status: 'approved' }),
        task({ id: 't2', order: 2, title: 'Stuck', status: 'needs_you', needsYou: { reason: 'review_limit', detail: 'Three rounds.', retry: 'fixer' } }),
        task({ id: 't3', order: 3, title: 'Last' }),
      ],
    }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit task' }))
    const cards = within(screen.getByRole('list', { name: 'Edit tasks' })).getAllByRole('listitem')
    expect(document.activeElement).toBe(within(cards[1]).getByLabelText('Title'))
    expect((document.activeElement as HTMLInputElement).value).toBe('Stuck')
  })

  it('offers no Edit tasks outside preparing and running', () => {
    show(featureView({ phase: 'done', tasks: [task({ status: 'approved' })] }))
    expect(screen.queryByRole('button', { name: 'Edit tasks' })).toBeNull()
  })

  it('links the requirements chat and the last planning chat', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    vi.spyOn(api, 'post').mockResolvedValue(undefined)
    show(featureView({ requirementsSessionId: 'r1', planningSessionIds: ['p1', 'p2'] }))
    await userEvent.click(screen.getByRole('button', { name: 'Requirements chat' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'r1' })
    await userEvent.click(screen.getByRole('button', { name: 'Planning chat' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'p2' })
  })

  it('closes the narrow overlay when a link changes the pane', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    vi.spyOn(api, 'post').mockResolvedValue(undefined)
    show(featureView({ tasks: [task()], requirementsSessionId: 'r1' }))
    for (const name of ['Spec', 'Plan', 'Requirements chat']) {
      useSennit.setState({ panelOpen: true })
      await userEvent.click(screen.getByRole('button', { name }))
      expect(useSennit.getState().panelOpen).toBe(false)
    }
  })

  describe('connected features', () => {
    const projects = [{ id: 'pd', name: 'DAWGS' }, { id: 'pc', name: 'BloodHound CE' }] as ProjectInfo[]
    const dawgs = featureView({
      id: 'fd', projectId: 'pd', title: 'Add the query option',
      tasks: [task({ id: 't3', order: 1, status: 'agent_review', title: 'Add the query option' })],
    })
    const showWith = (f: FeatureView) => {
      useSennit.setState({ features: { fd: dawgs, [f.id]: f }, projects, selectedFeatureId: f.id })
      render(<TaskPanel feature={f} />)
    }
    const msg: StreamMessage = {
      id: 1, at: '2026-01-01T00:00:00Z', from: { featureId: 'fd', title: 'DAWGS' }, trail: [],
      body: { kind: 'announce', summary: 'Heads up' },
    }

    it('shows the connection strip, amber while waiting', async () => {
      showWith(featureView({ id: 'fc', projectId: 'pc', title: 'Use the query option', tasks: [task({ id: 't2', status: 'blocked', dependsOn: ['fd/t3'] })] }))
      const nav = screen.getByRole('navigation', { name: 'Connections' })
      const chip = within(nav).getByRole('button', { name: '← waits on DAWGS · Add the query option' })
      expect(chip.hasAttribute('data-waiting')).toBe(true)
      await userEvent.click(chip)
      expect(useSennit.getState().selectedFeatureId).toBe('fd')
      expect(useSennit.getState().panelOpen).toBe(true)
    })

    it('has no strip without connections', () => {
      show(featureView())
      expect(screen.queryByRole('navigation', { name: 'Connections' })).toBeNull()
    })

    it('shows landing notes under Before you land', () => {
      show(featureView({ landing: [{ kind: 'stack', branch: 'sennit/x' }] }))
      expect(screen.getByRole('heading', { name: 'Before you land' })).toBeTruthy()
      expect(screen.getByText('Contains sennit/x; land after it.')).toBeTruthy()
    })

    it('names the upstream of a landing note by its project when elsewhere, by its title in the same project', () => {
      const projects = [{ id: 'pd', name: 'DAWGS' }, { id: 'pc', name: 'BloodHound CE' }] as ProjectInfo[]
      const up = featureView({ id: 'fd', projectId: 'pd', title: 'Add the query option' })
      const sibling = featureView({ id: 'fs', projectId: 'pc', title: 'Fix ingest' })
      const f = featureView({ id: 'fc', projectId: 'pc', landing: [
        { kind: 'snapshot', featureId: 'fd', title: 'Add the query option', branch: 'sennit/q' },
        { kind: 'snapshot', featureId: 'fs', title: 'Fix ingest', branch: 'sennit/i' },
      ] })
      useSennit.setState({ features: { fc: f, fd: up, fs: sibling }, projects, selectedFeatureId: 'fc' })
      render(<TaskPanel feature={f} />)
      expect(screen.getByText('Uses DAWGS work on sennit/q, not in a release yet. Land DAWGS first.')).toBeTruthy()
      expect(screen.getByText('Uses Fix ingest work on sennit/i, not in a release yet. Land Fix ingest first.')).toBeTruthy()
    })

    it('lists calls that belong to no task under Calls made', () => {
      show(featureView({ tasks: [task({ id: 't1' })], calls: [
        { id: 'c1', text: 'on a task', taskId: 't1', sessionId: 's', messageIds: [], at: '' },
        { id: 'c2', text: 'on nothing', sessionId: 's', messageIds: [], at: '' },
        { id: 'c3', text: 'on a gone task', taskId: 'gone', sessionId: 's', messageIds: [], at: '' },
      ] }))
      expect(screen.getByRole('heading', { name: 'Calls made' })).toBeTruthy()
      expect(screen.getAllByText(/Call made:/).map((e) => e.textContent)).toEqual(['Call made: on a task why', 'Call made: on nothing why', 'Call made: on a gone task why'])
    })

    it('lists inbound messages at plan review, not while running', () => {
      show(featureView({ phase: 'plan_review', inbound: [msg] }))
      expect(screen.getByRole('heading', { name: 'From other features' })).toBeTruthy()
      expect(screen.getByText('DAWGS: Heads up')).toBeTruthy()
      expect(screen.getByText('Re-plan if these change the plan.')).toBeTruthy()
      cleanup()
      show(featureView({ phase: 'running', inbound: [msg] }))
      expect(screen.queryByText('DAWGS: Heads up')).toBeNull()
    })

    it('names an inbound sender by its project, not the feature title the server stores', () => {
      const fromTitle = { ...msg, from: { featureId: 'fd', title: 'Add the query option' } }
      showWith(featureView({ id: 'fc', projectId: 'pc', phase: 'plan_review', inbound: [fromTitle] }))
      expect(screen.getByText('DAWGS: Heads up')).toBeTruthy()
    })

    it('says the assessment is running and links it', async () => {
      vi.spyOn(api, 'get').mockResolvedValue([])
      show(featureView({ assessor: { id: 'a', status: 'running', sessionId: 'as1', messageIds: [], toolCalled: false } }))
      expect(screen.getByText(/Checking changes from other features/)).toBeTruthy()
      await userEvent.click(screen.getByRole('button', { name: 'Assessment' }))
      expect(useSennit.getState().featurePane).toEqual({ kind: 'session', sessionId: 'as1' })
    })

    it('a failed assessment needs you and offers Retry', async () => {
      const post = posted()
      show(featureView({ assessor: { id: 'a', status: 'failed', messageIds: [], toolCalled: false, error: 'It stopped.' } }))
      expect(screen.getByText('Needs you: assessment failed')).toBeTruthy()
      expect(screen.getByText('It stopped.')).toBeTruthy()
      await userEvent.click(screen.getByRole('button', { name: 'Retry assessment' }))
      expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'retry' })
    })

    it('a failed assessment offers Dismiss next to Retry', async () => {
      const post = posted()
      show(featureView({ assessor: { id: 'a', status: 'failed', messageIds: [], toolCalled: false, error: 'It stopped.' } }))
      await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      expect(post).toHaveBeenCalledWith('/api/features/f1/act', { type: 'dismiss_assessor' })
    })

    it('a blocked planner comes first: Retry is for it, and the assessment offers only Dismiss until then; none of it for a worktree start', () => {
      const failed = { id: 'a', status: 'failed' as const, messageIds: [], toolCalled: false }
      show(featureView({
        phase: 'planning', assessor: failed,
        blocked: { reason: 'stopped_without_finishing', detail: 'The planner stopped.', retry: 'planning' },
      }))
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Retry assessment' })).toBeNull()
      expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1)
      cleanup()
      show(featureView({ phase: 'planning', assessor: failed, blocked: { reason: 'started_in_worktree', detail: 'x', retry: 'setup' } }))
      expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    })

    it('links each assessment session', () => {
      show(featureView({ assessorSessionIds: ['a1'] }))
      expect(screen.getByRole('button', { name: 'Assessment' })).toBeTruthy()
      cleanup()
      show(featureView({ assessorSessionIds: ['a1', 'a2'] }))
      expect(screen.getByRole('button', { name: 'Assessment 1' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Assessment 2' })).toBeTruthy()
    })
  })
})
