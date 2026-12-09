// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WORKFLOW_GATES, featureAttention } from '../../../../shared/workflow.ts'
import type { FeatureView } from '../../../../shared/workflow.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView, task } from '../../test/features.ts'
import { FeatureCard } from './FeatureCard.tsx'

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const show = (f: FeatureView) => {
  useSennit.setState({ features: { [f.id]: f } })
  render(<FeatureCard feature={f} attention={featureAttention(f)!} />)
}

describe('FeatureCard', () => {
  it('shows plan review and opens the feature with the panel open', async () => {
    show(featureView({ phase: 'plan_review', tasks: [task()] }))
    expect(screen.getByText('Plan review')).toBeTruthy()
    expect(screen.getByText('Export CSV')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    const s = useSennit.getState()
    expect(s.selectedFeatureId).toBe('f1')
    expect(s.featurePane).toEqual({ kind: 'live' })
    expect(s.panelOpen).toBe(true)
  })

  it('shows a task in your review and opens its diff', async () => {
    show(featureView({ tasks: [task({ id: 't1', order: 1 }), task({ id: 't2', order: 2, title: 'Export endpoint', status: 'your_review' })] }))
    expect(screen.getByText('Task review')).toBeTruthy()
    expect(screen.getByText('2 · Export endpoint')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'task', taskId: 't2', tab: 'diff' })
    // The diff comes first: the narrow overlay stays closed.
    expect(useSennit.getState().panelOpen).toBe(false)
  })

  it('opens the panel for a task that needs you', async () => {
    show(featureView({ tasks: [task({ status: 'needs_you', needsYou: { reason: 'review_limit', detail: 'x' } as never })] }))
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(useSennit.getState().panelOpen).toBe(true)
  })

  it('shows a failed push with its error and opens the feature', async () => {
    show(featureView({ push: { target: 'c2', pushed: 'c1', error: 'Your checkout has changes.' }, clone: { branch: 'sennit/export-csv', path: '/c', sessionCwd: '/c', baseCommit: 'a' } }))
    expect(screen.getByText('push failed')).toBeTruthy()
    expect(screen.getByText('Your checkout has changes.')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(useSennit.getState().featurePane).toEqual({ kind: 'live' })
  })

  it('shows work ready to push under the ask gate', () => {
    show(featureView({ gates: { ...DEFAULT_WORKFLOW_GATES, pushBack: 'ask' }, push: { target: 'c2' }, clone: { branch: 'sennit/export-csv', path: '/c', sessionCwd: '/c', baseCommit: 'a' } }))
    expect(screen.getByText('ready to push')).toBeTruthy()
    expect(screen.getByText('Approved work for sennit/export-csv is waiting to go to your project folder.')).toBeTruthy()
  })

  it('shows the reason a feature needs you', () => {
    show(featureView({ blocked: { reason: 'review_limit', taskId: 't1' } as never, tasks: [task()] }))
    expect(screen.getByText('Needs you: review limit reached')).toBeTruthy()
  })
})
