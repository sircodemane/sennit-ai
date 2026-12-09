// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReviewRecord } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { ReviewList } from './ReviewList.tsx'

const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({ pass: 1, round: 1, sessionId: 'r1', result: 'clean', issues: [], at: '2026-01-01T00:00:00Z', ...over })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ReviewList', () => {
  it('lists rounds newest first with their issues', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([
      rec({ round: 1, result: 'issues', issues: [{ file: 'src/a.ts', problem: 'Leaks a handle', severity: 'important' }, { file: 'src/b.ts', problem: 'Odd name', severity: 'minor' }] }),
      rec({ round: 2 }),
    ])
    render(<ReviewList featureId="f1" taskId="t1" version="a" />)
    const heads = await screen.findAllByText(/^Pass 1 · round/)
    expect(heads.map((h) => h.textContent)).toEqual(['Pass 1 · round 2', 'Pass 1 · round 1'])
    expect(get).toHaveBeenCalledWith('/api/features/f1/tasks/t1/reviews')
    expect(screen.getByText('Clean')).toBeTruthy()
    expect(screen.getByText('2 issues')).toBeTruthy()
    expect(screen.getByText('important')).toBeTruthy()
    expect(screen.getByText('minor')).toBeTruthy()
    expect(screen.getByText('src/a.ts')).toBeTruthy()
    expect(screen.getByText('Leaks a handle')).toBeTruthy()
  })

  it('says No agent review yet. when there are none', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    render(<ReviewList featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('No agent review yet.')).toBeTruthy()
  })

  it('shows the error and refetches on Try again', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('nope')).mockResolvedValue([])
    render(<ReviewList featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('nope')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No agent review yet.')).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(2)
  })
})
