// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionState, SessionSummary } from '../../shared/types.ts'
import { post } from './api.ts'
import { watchViewed } from './sessionActions.ts'
import { initialState, useSennit } from './store.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)

const summary = (id: string, state: SessionState): SessionSummary => ({
  id, projectId: 'p', title: id, cwd: '/x', model: 'm', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', state, openDecisions: 0, backgroundTasks: 0,
})
const setState = (id: string, state: SessionState) =>
  useSennit.setState((s) => ({ sessions: { ...s.sessions, [id]: summary(id, state) } }))

let visibility: DocumentVisibilityState = 'visible'
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
}
let stop: () => void = () => {}

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue(undefined)
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  useSennit.setState({ ...initialState, sessions: { a: summary('a', 'working'), b: summary('b', 'working') }, selectedSessionId: 'a' })
  stop = watchViewed()
})
afterEach(() => {
  stop()
  vi.restoreAllMocks()
})

const viewedPosts = () => mockPost.mock.calls.filter(([p]) => String(p).endsWith('/viewed')).map(([p]) => p)

describe('watchViewed (R20)', () => {
  it('marks the selected session viewed when its turn finishes while the tab is visible', () => {
    setState('a', 'done_unread')
    expect(viewedPosts()).toEqual(['/api/sessions/a/viewed'])
  })

  it('leaves another session, or a hidden tab, unread', () => {
    setState('b', 'done_unread')
    setVisibility('hidden')
    setState('a', 'done_unread')
    expect(viewedPosts()).toEqual([])
  })

  it('marks it viewed when the tab becomes visible again with the selected session unread', () => {
    setVisibility('hidden')
    setState('a', 'done_unread')
    expect(viewedPosts()).toEqual([])
    setVisibility('visible')
    expect(viewedPosts()).toEqual(['/api/sessions/a/viewed'])
    setVisibility('hidden')
    setVisibility('visible')
    expect(viewedPosts()).toHaveLength(2) // still unread on the server's word: ask again
  })

  it('does nothing on becoming visible when the selected session is not unread', () => {
    setVisibility('hidden')
    setVisibility('visible')
    expect(viewedPosts()).toEqual([])
  })

  it('stops watching when stopped', () => {
    stop()
    setState('a', 'done_unread')
    setVisibility('visible')
    expect(viewedPosts()).toEqual([])
  })
})
