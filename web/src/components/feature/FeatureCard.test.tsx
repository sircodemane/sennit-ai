// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { featureAttention } from '../../../../shared/workflow.ts'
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

  it('shows the reason a feature needs you', () => {
    show(featureView({ blocked: { reason: 'review_limit', taskId: 't1' } as never, tasks: [task()] }))
    expect(screen.getByText('Needs you: review limit reached')).toBeTruthy()
  })
})
