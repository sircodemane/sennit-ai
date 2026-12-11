// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { featureView, task } from '../../test/features.ts'
import { initialState, useSennit } from '../../store.ts'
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
})
