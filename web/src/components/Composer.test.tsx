// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEnvelope, NormalizedEvent, SessionSummary } from '../../../shared/types.ts'
import { post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import { Composer, resetDrafts } from './Composer.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)

const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', projectId: 'p', title: 'T', cwd: '/a', model: 'opus', permissionMode: 'default',
  createdAt: 't', lastActiveAt: 't', state: 'idle', openDecisions: 0, liveTasks: [], ...over,
})
const envelopes = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))

function show(over: Partial<SessionSummary> = {}, events: NormalizedEvent[] = []) {
  useSennit.setState({ sessions: { s1: summary(over) }, selectedSessionId: 's1', events: { s1: envelopes(...events) } })
  return render(<Composer />)
}
const box = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement

beforeEach(() => {
  resetDrafts()
  mockPost.mockReset()
  mockPost.mockResolvedValue({ messageId: 'm1' })
  useSennit.setState({ ...initialState })
})
afterEach(cleanup)

describe('Composer message history', () => {
  const sent = (id: string, text: string): NormalizedEvent => ({ type: 'user.message', id, text, mode: 'next' })
  const twoSent = [sent('a', 'first message'), sent('b', 'second message')]

  it('Up in an empty box recalls newest first; Down goes forward and then to an empty box', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('second message')
    expect(box().selectionStart).toBe('second message'.length)
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('first message')
    await userEvent.keyboard('{ArrowUp}') // nothing older: stays
    expect(box().value).toBe('first message')
    await userEvent.keyboard('{ArrowDown}')
    expect(box().value).toBe('second message')
    await userEvent.keyboard('{ArrowDown}')
    expect(box().value).toBe('')
    await userEvent.keyboard('{ArrowUp}') // still browsing
    expect(box().value).toBe('second message')
  })

  it('in a box with typed text, Up and Down never touch history', async () => {
    show({}, twoSent)
    await userEvent.type(box(), 'my draft')
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('my draft')
    await userEvent.keyboard('{ArrowDown}')
    expect(box().value).toBe('my draft')
  })

  it('any other key ends browsing; then Up moves the cursor instead', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}{ArrowLeft}{ArrowUp}')
    expect(box().value).toBe('second message')
  })

  it('typing ends browsing too', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}!{ArrowUp}')
    expect(box().value).toBe('second message!')
  })

  it('text that arrives without a normal keydown (IME, drop) ends browsing too', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}')
    fireEvent.change(box(), { target: { value: 'second message 日本' } })
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('second message 日本')
  })

  it('Shift alone does not end browsing', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}{Shift}{ArrowUp}')
    expect(box().value).toBe('first message')
  })

  it('a click in the box ends browsing', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}')
    fireEvent.mouseDown(box())
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('second message')
  })

  it('emptying the box makes Up recall again', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}{ArrowLeft}')
    await userEvent.clear(box())
    box().focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('second message')
  })

  it('sending a recalled message sends it, and the next Up starts from the newest again', async () => {
    show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{Enter}')
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/send', { text: 'first message', mode: 'next' })
    await waitFor(() => expect(box().value).toBe(''))
    await userEvent.keyboard('{ArrowDown}')
    expect(box().value).toBe('') // not partway through the history
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('second message')
  })

  it('does nothing with no sent messages', async () => {
    show()
    box().focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(box().value).toBe('')
  })

  it('keeps the place in the history when switching sessions and back', async () => {
    const { unmount } = show({}, twoSent)
    box().focus()
    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    unmount()
    render(<Composer />)
    expect(box().value).toBe('first message')
    box().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(box().value).toBe('second message')
  })
})

describe('Composer suggestion', () => {
  const suggested: NormalizedEvent[] = [{ type: 'state', state: 'idle' }, { type: 'suggestion', text: 'write the ticket' }]

  it('shows the suggestion as the placeholder of an empty box in an idle session', () => {
    show({ state: 'idle' }, suggested)
    expect(box().placeholder).toBe('write the ticket')
  })

  it('Tab leaves the suggestion and moves focus on as usual', async () => {
    show({ state: 'idle' }, suggested)
    box().focus()
    await userEvent.keyboard('{Tab}')
    expect(box().value).toBe('')
    expect(document.activeElement).not.toBe(box())
  })

  it('Right arrow puts the suggestion in the box', async () => {
    show({ state: 'idle' }, suggested)
    box().focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(box().value).toBe('write the ticket')
  })

  it('is not shown while a turn runs', () => {
    show({ state: 'working' }, suggested)
    expect(box().placeholder).toBe('Message Claude')
  })

  it('does not replace typed text', async () => {
    show({ state: 'idle' }, suggested)
    await userEvent.type(box(), 'my own')
    await userEvent.keyboard('{ArrowRight}')
    expect(box().value).toBe('my own')
  })

  it('is not taken while browsing history', async () => {
    show({ state: 'idle' }, [{ type: 'user.message', id: 'a', text: 'sent before', mode: 'next' }, ...suggested])
    box().focus()
    await userEvent.keyboard('{ArrowUp}{ArrowDown}') // browsing, box empty again
    await userEvent.keyboard('{ArrowRight}')
    expect(box().value).toBe('')
  })
})

describe('Composer', () => {
  it('renders nothing without a session or when stopped', () => {
    const { container } = render(<Composer />)
    expect(container.innerHTML).toBe('')
    cleanup()
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1', stopped: true })
    expect(render(<Composer />).container.innerHTML).toBe('')
  })

  it('Enter posts mode next with the text as typed, then clears', async () => {
    show()
    await userEvent.type(box(), 'hello{Enter}')
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/send', { text: 'hello', mode: 'next' })
    await waitFor(() => expect(box().value).toBe(''))
  })

  it('Shift+Enter adds a newline and does not post', async () => {
    show()
    await userEvent.type(box(), 'a{Shift>}{Enter}{/Shift}b')
    expect(box().value).toBe('a\nb')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('Enter while composing (IME) does not post', async () => {
    show()
    await userEvent.type(box(), 'x')
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('Enter with keyCode 229 (Safari IME) does not post', async () => {
    show()
    await userEvent.type(box(), 'x')
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('a send in flight survives switching away and back: no second post, then only that draft clears', async () => {
    let done!: (v: unknown) => void
    mockPost.mockReturnValue(new Promise((r) => (done = r)))
    useSennit.setState({ sessions: { s1: summary(), s2: summary({ id: 's2' }) }, selectedSessionId: 's1' })
    render(<Composer />)
    await userEvent.type(box(), 'hi{Enter}')
    act(() => useSennit.setState({ selectedSessionId: 's2' }))
    await userEvent.type(box(), 'other')
    act(() => useSennit.setState({ selectedSessionId: 's1' }))
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(box(), '{Enter}')
    expect(mockPost).toHaveBeenCalledTimes(1)
    await act(async () => done({ messageId: 'm' }))
    await waitFor(() => expect(box().value).toBe(''))
    act(() => useSennit.setState({ selectedSessionId: 's2' }))
    expect(box().value).toBe('other')
  })

  it('a send that fails after switching away shows its error and keeps the text on return', async () => {
    let fail!: (e: Error) => void
    mockPost.mockReturnValue(new Promise((_, r) => (fail = r)))
    useSennit.setState({ sessions: { s1: summary(), s2: summary({ id: 's2' }) }, selectedSessionId: 's1' })
    render(<Composer />)
    await userEvent.type(box(), 'hi{Enter}')
    act(() => useSennit.setState({ selectedSessionId: 's2' }))
    await act(async () => fail(new Error('nope')))
    act(() => useSennit.setState({ selectedSessionId: 's1' }))
    expect((await screen.findByRole('alert')).textContent).toContain('nope')
    expect(box().value).toBe('hi')
  })

  it('does not show "waking up…" later if the state changed before the send resolved', async () => {
    let done!: (v: unknown) => void
    mockPost.mockReturnValue(new Promise((r) => (done = r)))
    show({ state: 'asleep' })
    await userEvent.type(box(), 'wake{Enter}')
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'working' }) } }))
    await act(async () => done({ messageId: 'm' }))
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'asleep' }) } }))
    expect(screen.queryByText('waking up…')).toBeNull()
  })

  it('sends in the error and starting states', async () => {
    show({ state: 'error' })
    await userEvent.type(box(), 'a{Enter}')
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'starting' }) } }))
    await userEvent.type(box(), 'b{Enter}')
    expect(mockPost).toHaveBeenCalledTimes(2)
  })

  it('never posts empty or whitespace-only text', async () => {
    show()
    await userEvent.type(box(), '  {Enter}')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('keeps the text and shows the error when the send fails', async () => {
    mockPost.mockRejectedValue(new Error('boom'))
    show()
    await userEvent.type(box(), 'hi{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('boom')
    expect(box().value).toBe('hi')
  })

  it('a failed send can be dismissed, keeping the typed text', async () => {
    mockPost.mockRejectedValue(new Error('boom'))
    show()
    await userEvent.type(box(), 'hi{Enter}')
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(box().value).toBe('hi')
  })

  it('a send that succeeds on retry clears the error', async () => {
    mockPost.mockRejectedValueOnce(new Error('boom'))
    show()
    await userEvent.type(box(), 'hi{Enter}')
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(box().value).toBe('')
  })

  it('blocks a second submit while one is in flight', async () => {
    let done!: (v: unknown) => void
    mockPost.mockReturnValue(new Promise((r) => (done = r)))
    show()
    await userEvent.type(box(), 'hi{Enter}')
    await userEvent.type(box(), 'more{Enter}')
    expect(mockPost).toHaveBeenCalledTimes(1)
    await act(async () => done({ messageId: 'm' }))
  })

  it('keeps one draft per session', async () => {
    useSennit.setState({ sessions: { s1: summary(), s2: summary({ id: 's2' }) }, selectedSessionId: 's1' })
    render(<Composer />)
    await userEvent.type(box(), 'draft one')
    act(() => useSennit.setState({ selectedSessionId: 's2' }))
    await waitFor(() => expect(box().value).toBe(''))
    act(() => useSennit.setState({ selectedSessionId: 's1' }))
    await waitFor(() => expect(box().value).toBe('draft one'))
  })

  it('has no send menu, idle or while a turn runs', async () => {
    show()
    await userEvent.type(box(), 'go')
    expect(screen.queryByRole('button', { name: 'More send options' })).toBeNull()
    cleanup()
    show({ state: 'working' })
    await userEvent.type(box(), 'go')
    expect(screen.queryByRole('button', { name: 'More send options' })).toBeNull()
  })

  it('shows Stop only while working or needs_you and posts /interrupt', async () => {
    show({ state: 'idle' })
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'needs_you' }) } }))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'working' }) } }))
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/interrupt')
  })

  it('Esc stops a running turn once', async () => {
    mockPost.mockReturnValue(new Promise(() => {})) // the interrupt stays in flight
    show({ state: 'working' })
    box().focus()
    await userEvent.keyboard('{Escape}')
    await userEvent.keyboard('{Escape}')
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/s1/interrupt')
  })

  it('Esc with no turn running does nothing and keeps the text', async () => {
    show({ state: 'idle' })
    await userEvent.type(box(), 'hello')
    await userEvent.keyboard('{Escape}')
    expect(mockPost).not.toHaveBeenCalled()
    expect(box().value).toBe('hello')
  })

  it('Esc during an IME composition does not stop', () => {
    show({ state: 'working' })
    fireEvent.keyDown(box(), { key: 'Escape', isComposing: true })
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('Stop says its shortcut', () => {
    show({ state: 'working' })
    expect(screen.getByRole('button', { name: 'Stop' }).title).toBe('Stop (Esc)')
  })

  it('has the Message Claude placeholder', () => {
    show()
    expect(box().placeholder).toBe('Message Claude')
  })

  it('asleep: placeholder, then "waking up…" until the state changes', async () => {
    show({ state: 'asleep' })
    expect(box().placeholder).toBe('Send a message to wake this session')
    await userEvent.type(box(), 'wake{Enter}')
    expect(await screen.findByText('waking up…')).toBeTruthy()
    act(() => useSennit.setState({ sessions: { s1: summary({ state: 'working' }) } }))
    expect(screen.queryByText('waking up…')).toBeNull()
  })
})
