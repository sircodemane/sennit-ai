// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../api.ts'
import { initialState, useSennit } from '../../store.ts'
import { featureView } from '../../test/features.ts'
import type { FeatureView } from '../../../../shared/workflow.ts'
import { DeleteFeature } from './DeleteFeature.tsx'

const clone = { branch: 'sennit/export-csv', path: '/home/me/c/x', sessionCwd: '/home/me/c/x', baseCommit: 'abc' }
const worktree = { branch: 'sennit/export-csv', path: '/home/me/w/x', sessionCwd: '/home/me/w/x', baseCommit: 'abc' }

const show = (f: FeatureView) => {
  useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id, homeDir: '/home/me' })
  render(<DeleteFeature feature={f} />)
}

beforeEach(() => {
  useSennit.setState({ ...initialState })
  vi.spyOn(api, 'get').mockResolvedValue({ count: 0 })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DeleteFeature', () => {
  const ask = async () => userEvent.click(screen.getByRole('button', { name: 'Delete feature…' }))
  const deleteButton = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement
  /** Waits for the unpushed count to load (Delete is enabled from then). */
  const counted = () => vi.waitFor(() => expect(deleteButton().disabled).toBe(false))

  it('names the branch and offers the clone checkbox, ticked, when there is a clone', async () => {
    show(featureView({ clone }))
    await ask()
    expect(screen.getByText('Delete “Export CSV”? Its spec, tasks and reviews are deleted.')).toBeTruthy()
    expect(screen.getByText('The branch sennit/export-csv in your project folder is kept.')).toBeTruthy()
    const box = screen.getByRole('checkbox', { name: 'Also delete its clone at ~/c/x' }) as HTMLInputElement
    expect(box.checked).toBe(true)
  })

  it('offers no checkbox without a clone', async () => {
    show(featureView())
    await ask()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText(/is kept/)).toBeNull()
  })

  it('a feature update counts again without disabling Delete, and shows the new count', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ count: 0 })
    const f = featureView({ clone })
    useSennit.setState({ features: { [f.id]: f }, selectedFeatureId: f.id, homeDir: '/home/me' })
    const { rerender } = render(<DeleteFeature feature={f} />)
    await ask()
    await counted()
    get.mockResolvedValue({ count: 3 }) // an agent committed while the dialog was open
    rerender(<DeleteFeature feature={{ ...f, clone: { ...clone } }} />) // a broadcast brings new, equal objects
    expect(deleteButton().disabled).toBe(false)
    expect(await screen.findByText("3 commits in the clone aren't in your project folder. Deleting the clone loses them.")).toBeTruthy()
    expect(deleteButton().disabled).toBe(false)
  })

  it('shows the worktree line and no checkbox for a legacy feature', async () => {
    show(featureView({ worktree }))
    await ask()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByText('Its worktree at ~/w/x is left as it is; remove it with git worktree remove.')).toBeTruthy()
  })

  it('warns about unpushed commits when the dialog opens', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ count: 2 })
    show(featureView({ clone }))
    await ask()
    expect(await screen.findByText("2 commits in the clone aren't in your project folder. Deleting the clone loses them.")).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/api/features/f1/unpushed')
  })

  it('uses the singular for one unpushed commit', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ count: 1 })
    show(featureView({ clone }))
    await ask()
    expect(await screen.findByText("1 commit in the clone isn't in your project folder. Deleting the clone loses it.")).toBeTruthy()
  })

  it('shows no warning for zero unpushed commits', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ count: 0 })
    show(featureView({ clone }))
    await ask()
    await counted()
    expect(get).toHaveBeenCalledWith('/api/features/f1/unpushed')
    expect(screen.queryByText(/in the clone/)).toBeNull()
    expect(screen.queryByText(/couldn't check/)).toBeNull()
  })

  it('says so when the count could not be fetched, and still lets you delete', async () => {
    vi.spyOn(api, 'get').mockRejectedValue(new api.ApiError(500, 'boom'))
    show(featureView({ clone }))
    await ask()
    expect(await screen.findByText("Sennit couldn't check for commits that aren't in your project folder yet.")).toBeTruthy()
    expect(deleteButton().disabled).toBe(false)
  })

  it('keeps Delete disabled until the count has loaded', async () => {
    let answer: (v: { count: number }) => void = () => {}
    vi.spyOn(api, 'get').mockReturnValue(new Promise((r) => { answer = r }))
    show(featureView({ clone }))
    await ask()
    expect(deleteButton().disabled).toBe(true)
    answer({ count: 0 })
    await counted()
  })

  it('posts removeClone true, and false after unticking', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    show(featureView({ clone }))
    await ask()
    await counted()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/delete', { removeClone: true })
    await userEvent.click(screen.getByRole('checkbox'))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/f1/delete', { removeClone: false })
  })

  it('encodes the feature id in the path', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    show(featureView({ id: 'a/b' }))
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(post).toHaveBeenLastCalledWith('/api/features/a%2Fb/delete', { removeClone: false })
  })

  it('keeps the confirm closed after Cancel', async () => {
    show(featureView())
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Delete feature…' })).toBeTruthy()
  })

  it('shows a refusal in the confirm and leaves the feature selected', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new api.ApiError(400, 'Nope.'))
    show(featureView({ clone }))
    await ask()
    await counted()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Nope.')
    expect(useSennit.getState().selectedFeatureId).toBe('f1')
    expect(useSennit.getState().featureNotice).toBeNull()
  })

  it('shows cloneError as the feature notice', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ cloneError: 'left behind' })
    show(featureView({ clone }))
    await ask()
    await counted()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(useSennit.getState().featureNotice).toBe('left behind'))
  })

  it('disables Delete and Cancel while the post is in flight', async () => {
    let finish: (v: object) => void = () => {}
    vi.spyOn(api, 'post').mockReturnValue(new Promise((r) => { finish = r }))
    show(featureView())
    await ask()
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
    finish({})
  })
})
