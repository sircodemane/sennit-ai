// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { featureView, task } from '../../test/features.ts'
import { initialState, useSennit } from '../../store.ts'
import type { ProjectInfo } from '../../../../shared/types.ts'
import { FeatureRow } from './FeatureRow.tsx'

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('FeatureRow', () => {
  it('selects the feature when clicked', async () => {
    const f = featureView()
    useSennit.setState({ features: { [f.id]: f } })
    render(<ul><FeatureRow feature={f} /></ul>)
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(useSennit.getState().selectedFeatureId).toBe('f1')
  })

  it("the title button is the row's only control, named by the feature's title", () => {
    const f = featureView()
    render(<ul><FeatureRow feature={f} /></ul>)
    const row = screen.getByRole('listitem')
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Export CSV'])
    expect(row.getAttribute('role')).toBeNull()
    expect(row.getAttribute('tabindex')).toBeNull()
  })

  it('shows needs you for a feature waiting on plan review', () => {
    const f = featureView({ phase: 'plan_review', tasks: [task()] })
    render(<ul><FeatureRow feature={f} /></ul>)
    expect(screen.getByRole('img', { name: 'needs you' })).toBeTruthy()
    expect(screen.getByText('plan review')).toBeTruthy()
  })

  const blocked = () => {
    const dawgs = featureView({
      id: 'fd', projectId: 'pd', title: 'Add the query option',
      tasks: [task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2 }), task({ id: 't3', order: 3, status: 'agent_review' })],
    })
    const bhce = featureView({
      id: 'fc', projectId: 'pc', title: 'Use the query option',
      tasks: [task({ id: 't1', order: 1, status: 'approved' }), task({ id: 't2', order: 2, status: 'blocked', dependsOn: ['fd/t3'] })],
    })
    useSennit.setState({
      features: { fd: dawgs, fc: bhce },
      projects: [{ id: 'pd', name: 'DAWGS' }, { id: 'pc', name: 'BloodHound CE' }] as ProjectInfo[],
    })
    return bhce
  }

  it('shows a blocked feature as waiting, in amber words', () => {
    const bhce = blocked()
    render(<ul><FeatureRow feature={bhce} /></ul>)
    expect(screen.getByRole('img', { name: 'waiting' })).toBeTruthy()
    expect(screen.getByText('task 2/2 · waiting on DAWGS').hasAttribute('data-waiting')).toBe(true)
  })

  it('a paused blocked feature stays idle and says paused', () => {
    const bhce = { ...blocked(), paused: { resume: { kind: 'none' as const } } }
    render(<ul><FeatureRow feature={bhce} /></ul>)
    expect(screen.getByRole('img', { name: 'idle' })).toBeTruthy()
    expect(screen.getByText('paused · task 2/2 · blocked').hasAttribute('data-waiting')).toBe(false)
  })
})
