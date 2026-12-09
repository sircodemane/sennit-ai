// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView } from '../../test/features.ts'
import type { FeatureView } from '../../../../shared/workflow.ts'
import { DeleteFeature } from './DeleteFeature.tsx'

const worktree = { branch: 'sennit/export-csv', path: '/home/me/w/x', sessionCwd: '/home/me/w/x', baseCommit: 'abc' }

const show = (f: FeatureView) => {
  useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id, homeDir: '/home/me' })
  render(<DeleteFeature feature={f} />)
}

beforeEach(() => useSennit.setState({ ...initialState }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DeleteFeature', () => {
  it('names the branch and offers the worktree checkbox only when there is a worktree', async () => {
    show(featureView({ worktree }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    expect(screen.getByText('Delete “Export CSV”? Its spec, tasks and reviews are deleted.')).toBeTruthy()
    expect(screen.getByText('The branch sennit/export-csv is kept: it holds the work.')).toBeTruthy()
    const box = screen.getByRole('checkbox', { name: 'Also remove its worktree at ~/w/x' }) as HTMLInputElement
    expect(box.checked).toBe(true)
  })

  it('offers no checkbox without a worktree', async () => {
    show(featureView())
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText(/is kept/)).toBeNull()
  })

  it('posts removeWorktree true, and false after unticking', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    show(featureView({ worktree }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/delete', { removeWorktree: true })
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/delete', { removeWorktree: false })
  })

  it('encodes the feature id in the path', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    show(featureView({ id: 'a/b' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/a%2Fb/delete', { removeWorktree: false })
  })

  it('keeps the confirm closed after Cancel', async () => {
    show(featureView())
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Delete feature…' })).toBeTruthy()
  })

  it('shows a refusal in the confirm and leaves the feature selected', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, "Sennit can't find this feature's project to remove its worktree."))
    show(featureView({ worktree }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect((await screen.findByRole('alert')).textContent).toBe("Sennit can't find this feature's project to remove its worktree.")
    expect(useSennit.getState().selectedFeatureId).toBe('f1')
    expect(useSennit.getState().featureNotice).toBeNull()
  })

  it('disables Delete and Cancel while the post is in flight', async () => {
    let finish: (v: object) => void = () => {}
    vi.spyOn(api, 'post').mockReturnValue(new Promise((r) => { finish = r }))
    show(featureView())
    await userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
    finish({})
  })
})
