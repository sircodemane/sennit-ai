// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiffFile } from '../../../../shared/workflow.ts'
import * as api from '../../api.ts'
import { DiffView } from './DiffView.tsx'

const file = (over: Partial<DiffFile> = {}): DiffFile => ({
  path: 'src/csv.ts', status: 'modified', added: 3, removed: 1, binary: false, tooLarge: false,
  hunks: [{ header: '@@ -1,2 +1,4 @@', lines: [{ kind: ' ', text: 'keep' }, { kind: '-', text: 'old line' }, { kind: '+', text: 'new line' }] }],
  ...over,
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DiffView', () => {
  it('shows a file with its counts and marks added lines', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([file()])
    render(<DiffView featureId="f1" taskId="t1" version="a" />)
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect(await screen.findByText('src/csv.ts')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/features/f1/tasks/t1/diff')
    expect(screen.getByText('+3 −1')).toBeTruthy()
    expect(screen.getByText('@@ -1,2 +1,4 @@')).toBeTruthy()
    const added = screen.getByText('+new line')
    expect(added.className).toContain('add')
    expect(screen.getByText('-old line').className).toContain('del')
    expect(screen.getByText('keep').className).not.toContain('add')
  })

  it('shows a rename as old → new', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([file({ path: 'b.ts', oldPath: 'a.ts', status: 'renamed' })])
    render(<DiffView featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('a.ts → b.ts')).toBeTruthy()
  })

  it('says so for binary and too-large files instead of showing lines', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([file({ path: 'x.png', binary: true, hunks: [] }), file({ path: 'big.ts', tooLarge: true, hunks: [] })])
    render(<DiffView featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('Binary file, not shown')).toBeTruthy()
    expect(screen.getByText('Too large to show here')).toBeTruthy()
  })

  it('says No changes for an empty diff', async () => {
    vi.spyOn(api, 'get').mockResolvedValue([])
    render(<DiffView featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('No changes')).toBeTruthy()
  })

  it('shows the error and refetches on Try again', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('git failed')).mockResolvedValue([file()])
    render(<DiffView featureId="f1" taskId="t1" version="a" />)
    expect(await screen.findByText('git failed')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('src/csv.ts')).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('refetches when the version changes', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue([file()])
    const { rerender } = render(<DiffView featureId="f1" taskId="t1" version="a" />)
    await screen.findByText('src/csv.ts')
    rerender(<DiffView featureId="f1" taskId="t1" version="b" />)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  })
})
