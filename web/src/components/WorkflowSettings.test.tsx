// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../../../shared/types.ts'
import type { WorkflowSettings } from '../../../shared/workflow.ts'
import { initialState, useSennit } from '../store.ts'
import { WorkflowSettingsEditor } from './WorkflowSettings.tsx'

const projects: ProjectInfo[] = [{ id: 'p1', name: 'Alpha', path: '/a' }]
const base = (): WorkflowSettings => ({ gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} })

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Holds the value like the Settings page does, and records every change. */
function Harness({ initial, spy }: { initial: WorkflowSettings; spy: (v: WorkflowSettings) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <WorkflowSettingsEditor
      value={value}
      projects={projects}
      onChange={(v) => {
        spy(v)
        setValue(v)
      }}
    />
  )
}
const last = (spy: ReturnType<typeof vi.fn>): WorkflowSettings => spy.mock.calls[spy.mock.calls.length - 1][0]

describe('WorkflowSettingsEditor', () => {
  it('sets the task review gate', async () => {
    const spy = vi.fn()
    render(<Harness initial={base()} spy={spy} />)
    await userEvent.selectOptions(screen.getByLabelText('Task review'), 'Agent only')
    expect(last(spy).gates).toEqual({ planReview: 'ask', taskReview: 'agent', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' })
  })

  it('sets the push-back gate, globally and per project', async () => {
    const spy = vi.fn()
    render(<Harness initial={base()} spy={spy} />)
    await userEvent.selectOptions(screen.getByLabelText('Push approved work to your project folder'), 'Ask me first')
    expect(last(spy).gates.pushBack).toBe('ask')
    await userEvent.selectOptions(screen.getByLabelText('Project for features'), 'p1')
    expect(screen.getByRole('option', { name: 'Use my setting (Ask me first)' })).toBeTruthy()
    await userEvent.selectOptions(screen.getByLabelText('Push approved work to your project folder for Alpha'), 'Never')
    expect(last(spy).projects.p1.gates?.pushBack).toBe('off')
    expect(screen.getByText('Runs once in each new feature clone.')).toBeTruthy()
  })

  it('sets a project plan review and removes the key and the empty entry again', async () => {
    const spy = vi.fn()
    render(<Harness initial={base()} spy={spy} />)
    await userEvent.selectOptions(screen.getByLabelText('Project for features'), 'p1')
    const select = screen.getByLabelText('Plan review for Alpha')
    expect(screen.getByRole('option', { name: 'Use my setting (Ask me)' })).toBeTruthy()
    await userEvent.selectOptions(select, 'Go straight on')
    expect(last(spy).projects.p1.gates?.planReview).toBe('auto')
    await userEvent.selectOptions(select, 'Use my setting (Ask me)')
    expect(last(spy).projects).toEqual({})
  })

  it('sets and clears the setup command', async () => {
    const spy = vi.fn()
    render(<Harness initial={base()} spy={spy} />)
    await userEvent.selectOptions(screen.getByLabelText('Project for features'), 'p1')
    const input = screen.getByLabelText('Setup command')
    await userEvent.type(input, 'npm install')
    expect(last(spy).projects.p1.setupCommand).toBe('npm install')
    await userEvent.clear(input)
    expect(last(spy).projects).toEqual({})
  })
})
