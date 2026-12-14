// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision, EventEnvelope, NormalizedEvent, SessionSummary } from '../../../shared/types.ts'
import { get } from '../api.ts'
import { handleServerEvent, initialState, useSennit } from '../store.ts'
import { usePanelMode } from '../useWide.ts'
import { openAgentPanel } from '../agentPanel.ts'
import { Composer } from './Composer.tsx'
import { Conversation } from './Conversation.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
vi.mock('../useWide.ts', async (orig) => ({ ...(await orig<typeof import('../useWide.ts')>()), usePanelMode: vi.fn(() => 'inline') }))
const scrollToIndex = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-virtual', async (orig) => {
  const real = await orig<typeof import('@tanstack/react-virtual')>()
  return {
    ...real,
    useVirtualizer: (...args: Parameters<typeof real.useVirtualizer>) => {
      const v = real.useVirtualizer(...args)
      v.scrollToIndex = scrollToIndex
      return v
    },
  }
})
const mockGet = vi.mocked(get)
const mockMode = vi.mocked(usePanelMode)

const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 's1', projectId: 'p', title: 'My session', cwd: '/a', model: 'opus', permissionMode: 'default',
  createdAt: 't', lastActiveAt: 't', state: 'idle', openDecisions: 0, liveTasks: [], ...over,
})
const envelopes = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))

function show(events: NormalizedEvent[], over: Partial<SessionSummary> = {}, decisions: Decision[] = []) {
  useSennit.setState({ sessions: { s1: summary(over) }, selectedSessionId: 's1', events: { s1: envelopes(...events) }, decisions })
  return render(<Conversation />)
}

beforeEach(() => {
  mockGet.mockReset()
  mockMode.mockReturnValue('inline')
  useSennit.setState({ ...initialState })
})
afterEach(cleanup)

describe('Conversation subagent panel', () => {
  const agents: NormalizedEvent[] = [
    { type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'the first' } },
    { type: 'tool.call', id: 'r1', name: 'Read', input: { file_path: 'one.ts' }, parentToolUseId: 'a1' },
    { type: 'tool.call', id: 'a2', name: 'Agent', input: { description: 'second' } },
    { type: 'tool.call', id: 'r2', name: 'Read', input: { file_path: 'two.ts' }, parentToolUseId: 'a2' },
  ]
  const wide = (sessions = 1, isWide = true) => {
    mockMode.mockReturnValue(isWide ? 'wide' : 'inline')
    useSennit.setState({
      sessions: { s1: summary(), s2: summary({ id: 's2', title: 'Other' }) },
      selectedSessionId: 's1',
      events: { s1: envelopes(...agents), ...(sessions > 1 ? { s2: envelopes(...agents) } : {}) },
    })
    return render(<Conversation subagentPanel />)
  }
  const panel = () => screen.getByRole('complementary', { name: 'Subagents' })
  const conversation = () => screen.getByRole('main', { name: 'Conversation' })
  const entry = (name: RegExp) => within(panel()).getByRole('button', { name })

  it('lists the subagents beside the chat, the newest running one selected', () => {
    wide()
    expect(entry(/the first/).getAttribute('aria-pressed')).toBe('false')
    expect(entry(/second/).getAttribute('aria-pressed')).toBe('true')
    expect(within(panel()).getByRole('button', { name: /Read two.ts/ })).toBeTruthy()
  })

  it('selects the agent clicked in the conversation instead of opening it in place', async () => {
    wide()
    await userEvent.click(within(conversation()).getByRole('button', { name: /the first/ }))
    expect(entry(/the first/).getAttribute('aria-pressed')).toBe('true')
    expect(within(conversation()).getByRole('button', { name: /the first/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(conversation()).queryByRole('button', { name: /Read one.ts/ })).toBeNull()
    expect(within(panel()).getByRole('button', { name: /Read one.ts/ })).toBeTruthy()
  })

  it('forgets the pick when the session changes', async () => {
    wide(2)
    await userEvent.click(entry(/the first/))
    expect(entry(/the first/).getAttribute('aria-pressed')).toBe('true')
    act(() => useSennit.setState({ selectedSessionId: 's2' }))
    expect(entry(/second/).getAttribute('aria-pressed')).toBe('true')
    expect(entry(/the first/).getAttribute('aria-pressed')).toBe('false')
    // Coming back starts from the rule again: the newest running agent, not the old pick.
    act(() => useSennit.setState({ selectedSessionId: 's1' }))
    expect(entry(/second/).getAttribute('aria-pressed')).toBe('true')
    expect(entry(/the first/).getAttribute('aria-pressed')).toBe('false')
  })

  it('opens agents in place with no panel when narrow', async () => {
    wide(1, false)
    expect(screen.queryByRole('complementary', { name: 'Subagents' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /the first/ }))
    expect(screen.getByRole('button', { name: /Read one.ts/ })).toBeTruthy()
  })

  it('never shows the panel without subagentPanel', () => {
    mockMode.mockReturnValue('wide')
    show(agents)
    expect(screen.queryByRole('complementary', { name: 'Subagents' })).toBeNull()
  })

  it('in wide mode has no × and no heading while nothing is listed', () => {
    mockMode.mockReturnValue('wide')
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1', events: { s1: envelopes() } })
    render(<Conversation subagentPanel />)
    expect(panel()).toBeTruthy()
    expect(within(panel()).queryByRole('heading')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close subagents' })).toBeNull()
  })

  it('in wide mode with agents listed has no ×', () => {
    wide()
    expect(screen.queryByRole('button', { name: 'Close subagents' })).toBeNull()
  })

  describe('in the middle range', () => {
    const middle = (events: NormalizedEvent[] = agents, over: Partial<SessionSummary> = {}, children?: ReactNode) => {
      mockMode.mockReturnValue('middle')
      useSennit.setState({ sessions: { s1: summary(over) }, selectedSessionId: 's1', events: { s1: envelopes(...events) } })
      return render(<Conversation subagentPanel>{children}</Conversation>)
    }
    const noPanel = () => screen.queryByRole('complementary', { name: 'Subagents' })
    const chatRow = (name: RegExp) => within(conversation()).getByRole('button', { name })

    it('an agent row opens the panel', async () => {
      middle()
      expect(noPanel()).toBeNull()
      const row = chatRow(/the first/)
      await userEvent.click(row)
      expect(entry(/the first/).getAttribute('aria-pressed')).toBe('true')
      expect(within(panel()).getByRole('button', { name: /Read one.ts/ })).toBeTruthy()
      expect(within(conversation()).queryByRole('button', { name: /Read one.ts/ })).toBeNull()
      expect(document.activeElement).toBe(row)
      await userEvent.click(screen.getByRole('button', { name: 'Close subagents' }))
      expect(noPanel()).toBeNull()
    })

    it("the tray's agent › opens the panel with that agent selected", () => {
      localStorage.clear()
      middle(
        [
          ...agents,
          { type: 'background', tasks: [{ id: 'bg1', description: 'Do the first', kind: 'local_agent' }] },
          { type: 'task', taskId: 'bg1', toolUseId: 'a1', kind: 'local_agent', status: 'running' },
        ] as NormalizedEvent[],
        { liveTasks: [{ id: 'bg1', ambient: false }] },
      )
      expect(noPanel()).toBeNull()
      fireEvent.click(screen.getByText(/running in the background/))
      fireEvent.click(screen.getByText('Do the first'))
      expect(entry(/the first/).getAttribute('aria-pressed')).toBe('true')
      expect(entry(/second/).getAttribute('aria-pressed')).toBe('false')
    })

    it('× closes the panel and focus returns to the row that opened it', async () => {
      middle()
      const row = chatRow(/the first/)
      await userEvent.click(row)
      await userEvent.click(screen.getByRole('button', { name: 'Close subagents' }))
      expect(noPanel()).toBeNull()
      expect(document.activeElement).toBe(row)
    })

    it('Esc on a panel entry closes it and focus returns to the opener', async () => {
      middle()
      const row = chatRow(/the first/)
      await userEvent.click(row)
      entry(/second/).focus()
      await userEvent.keyboard('{Escape}')
      expect(noPanel()).toBeNull()
      expect(document.activeElement).toBe(row)
    })

    it('focus goes to the message box when the opener is gone', async () => {
      middle(agents, {}, <Composer />)
      const opener = document.body.appendChild(document.createElement('button'))
      act(() => openAgentPanel('s1', opener))
      opener.remove()
      await userEvent.click(screen.getByRole('button', { name: 'Close subagents' }))
      expect(noPanel()).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }))
    })

    it('Esc in the message box leaves the panel open', async () => {
      middle(agents, {}, <Composer />)
      await userEvent.click(chatRow(/the first/))
      screen.getByRole('textbox', { name: 'Message' }).focus()
      await userEvent.keyboard('{Escape}')
      expect(panel()).toBeTruthy()
    })

    it('an Esc already handled (defaultPrevented) leaves the panel open', async () => {
      middle()
      await userEvent.click(chatRow(/the first/))
      const target = entry(/the first/)
      target.addEventListener('keydown', (e) => e.preventDefault())
      fireEvent.keyDown(target, { key: 'Escape' })
      expect(panel()).toBeTruthy()
    })

    it('closes by itself when every agent is cleared', async () => {
      const finished: NormalizedEvent[] = [
        ...agents,
        { type: 'tool.result', id: 'a1', ok: true, content: 'done' },
        { type: 'tool.result', id: 'a2', ok: true, content: 'done' },
      ]
      middle(finished)
      await userEvent.click(chatRow(/the first/))
      expect(panel()).toBeTruthy()
      act(() => useSennit.setState({ events: { s1: envelopes(...finished, { type: 'tasks.cleared', live: [] }) } }))
      expect(noPanel()).toBeNull()
      expect(useSennit.getState().agentPanel).toBeNull()
    })
  })

  it('inline: the tray’s agent › scrolls the chat and opens no panel', () => {
    scrollToIndex.mockClear()
    localStorage.clear()
    useSennit.setState({
      sessions: { s1: summary({ liveTasks: [{ id: 'bg1', ambient: false }] }) },
      selectedSessionId: 's1',
      events: {
        s1: envelopes(
          ...agents,
          { type: 'background', tasks: [{ id: 'bg1', description: 'Do the first', kind: 'local_agent' }] } as NormalizedEvent,
          { type: 'task', taskId: 'bg1', toolUseId: 'a1', kind: 'local_agent', status: 'running' } as NormalizedEvent,
        ),
      },
    })
    render(<Conversation subagentPanel />)
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('Do the first'))
    expect(scrollToIndex).toHaveBeenCalledWith(0, { align: 'center' })
    expect(screen.queryByRole('complementary', { name: 'Subagents' })).toBeNull()
  })
})

describe('Conversation tray', () => {
  it('"agent ›" asks the timeline to scroll to the agent row by index (it may not be rendered)', () => {
    scrollToIndex.mockClear()
    localStorage.clear()
    show(
      [
        { type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'the first' } },
        { type: 'tool.call', id: 'a2', name: 'Agent', input: { description: 'second' } },
        { type: 'background', tasks: [{ id: 'bg2', description: 'Do the second', kind: 'local_agent' }] },
        { type: 'task', taskId: 'bg2', toolUseId: 'a2', kind: 'local_agent', status: 'running' },
      ] as NormalizedEvent[],
      { liveTasks: [{ id: 'bg2', ambient: false }] },
    )
    fireEvent.click(screen.getByText(/running in the background/))
    fireEvent.click(screen.getByText('Do the second'))
    expect(scrollToIndex).toHaveBeenCalledWith(1, { align: 'center' })
  })
})

describe('Conversation', () => {
  it('says what to do with no session selected', () => {
    render(<Conversation />)
    expect(screen.getByText('Pick a session on the left, or start a new one.')).toBeTruthy()
  })

  const withOpus = () => useSennit.setState({
    settings: { gates: { personal: [], projects: {} }, defaults: {}, notifications: { desktop: false }, sleepAfterMinutes: 30, claudePath: null, cache: { models: [{ value: 'opus', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'high'] }], account: null, cliVersion: null }, appearance: { theme: 'system', accent: 'lagoon' }, launch: { thinkingSummaries: false, promptSuggestions: false }, workflow: { gates: { planReview: 'ask', taskReview: 'agent_then_human', pushBack: 'auto', dependencyStart: 'auto', absorbChanges: 'auto', taskRequests: 'ask' }, projects: {} } },
  })

  it('shows model display name, effort, permission mode and branch chips', () => {
    withOpus()
    show([], { model: 'opus', effort: 'high', permissionMode: 'acceptEdits', branch: 'fix/x' })
    expect(screen.getByRole('button', { name: 'Model: Opus 5.5' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Effort: high effort' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Permission mode: Accept edits' })).toBeTruthy()
    expect(screen.getByText('fix/x')).toBeTruthy()
  })

  it('shows "default effort" and no branch chip when neither is known', () => {
    withOpus()
    show([], { model: 'opus' })
    expect(screen.getByRole('button', { name: 'Effort: default effort' })).toBeTruthy()
    expect(screen.queryByTitle('Branch')).toBeNull()
  })

  it('keeps the message box after the status text while loading and when empty', async () => {
    let resolve!: (v: EventEnvelope[]) => void
    mockGet.mockReturnValue(new Promise((r) => (resolve = r)))
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1' })
    render(<Conversation><Composer /></Conversation>)
    const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const loading = await screen.findByText('Loading…')
    expect(follows(loading, screen.getByRole('textbox', { name: 'Message' }))).toBe(true)
    resolve([])
    const empty = await screen.findByText('Nothing here yet')
    expect(screen.getByText('Send a message to start this session.')).toBeTruthy()
    expect(follows(empty, screen.getByRole('textbox', { name: 'Message' }))).toBe(true)
  })

  it('renders a Bash row with its command and expands it on click', async () => {
    show([
      { type: 'tool.call', id: 't1', name: 'Bash', input: { command: 'git status' } },
      { type: 'tool.result', id: 't1', ok: true, content: 'On branch main' },
    ])
    const row = screen.getByRole('button', { name: /Bash git status/ })
    expect(screen.queryByText('On branch main')).toBeNull()
    await userEvent.click(row)
    expect(screen.getByText('On branch main')).toBeTruthy()
  })

  it('marks error results in text and truncated output', async () => {
    show([
      { type: 'tool.call', id: 't1', name: 'Bash', input: { command: 'x' } },
      { type: 'tool.result', id: 't1', ok: false, content: 'nope', truncated: true },
    ])
    await userEvent.click(screen.getByRole('button', { name: /Bash x/ }))
    expect(screen.getByText('Error')).toBeTruthy()
    expect(screen.getByText(/truncated/)).toBeTruthy()
  })

  it('nests subagent actions under the Agent row, opened by a click, and shows its summary', async () => {
    show([
      { type: 'tool.call', id: 'a', name: 'Agent', input: { description: 'dig' } },
      { type: 'tool.call', id: 'b', name: 'Read', input: { file_path: 'x.ts' }, parentToolUseId: 'a' },
      { type: 'task', taskId: 't', toolUseId: 'a', kind: 'agent', status: 'completed', summary: 'all done' },
    ])
    await userEvent.click(screen.getByRole('button', { name: /dig/ }))
    expect(screen.getByRole('button', { name: /Read x.ts/ })).toBeTruthy()
    expect(screen.getByText(/all done/)).toBeTruthy()
  })

  it('truncates long summaries and keeps the full text in the title', () => {
    const cmd = 'echo ' + 'a'.repeat(200)
    show([{ type: 'tool.call', id: 't1', name: 'Bash', input: { command: cmd } }])
    const row = screen.getByRole('button', { name: /Bash echo/ })
    expect(row.textContent).toContain('…')
    expect(row.textContent!.length).toBeLessThan(120)
    expect(row.getAttribute('title')).toBe(cmd)
  })

  it('renders a notice as a banner', () => {
    show([{ type: 'notice', level: 'warning', text: 'Rate limited' }])
    expect(screen.getByRole('status').textContent).toContain('Rate limited')
  })

  it('highlights code blocks and never renders raw HTML', () => {
    const { container } = show([
      { type: 'assistant.text', id: 'u:0', text: 'Hi <script>window.x=1</script>\n\n```js\nconst a = 1\n```\n\n[l](https://e.com) [bad](javascript:alert(1))' },
    ])
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('code.hljs .hljs-keyword')).toBeTruthy()
    const link = screen.getByRole('link', { name: 'l' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(screen.getByText('bad').closest('a')?.getAttribute('href') ?? '').not.toMatch(/javascript/)
  })

  it('does not load remote images', () => {
    const { container } = show([{ type: 'assistant.text', id: 'u:0', text: '![pic](https://e.com/a.png)' }])
    expect(container.querySelector('img')).toBeNull()
  })

  describe('scroll place', () => {
    // jsdom lays nothing out: give every element a tall content and a short window, so a scroll can be away from the bottom.
    let restore: (() => void) | undefined
    beforeEach(() => {
      const sh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
      const ch = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 5000 })
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
      restore = () => {
        if (sh) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', sh)
        else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
        if (ch) Object.defineProperty(HTMLElement.prototype, 'clientHeight', ch)
        else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
      }
    })
    afterEach(() => restore?.())

    const many = (n: number): NormalizedEvent[] =>
      Array.from({ length: n }, (_, i): NormalizedEvent => ({ type: 'assistant.text', id: `t${i}`, text: `line ${i}` }))
    // The scroll container: a rendered row's grandparent (row → column → scroller). Only some rows are rendered.
    const scroller = () => document.querySelector('[data-index]')!.parentElement!.parentElement! as HTMLElement
    const open = (id: string) => act(() => useSennit.setState({ selectedSessionId: id }))

    function twoSessions() {
      useSennit.setState({
        sessions: { s1: summary({ id: 's1' }), s2: summary({ id: 's2', title: 'Other' }) },
        selectedSessionId: 's1',
        events: { s1: envelopes(...many(60)), s2: envelopes({ type: 'assistant.text', id: 'o', text: 'other session' }) },
      })
      return render(<Conversation />)
    }

    it('a session scrolled up comes back scrolled up, with Jump to latest', () => {
      twoSessions()
      const el = scroller()
      el.scrollTop = 1000
      fireEvent.scroll(el)
      expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy()
      open('s2')
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull()
      open('s1')
      expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy()
      expect(scroller().scrollTop).not.toBe(5000)
    })

    it('a session left at the bottom comes back following the latest', () => {
      twoSessions()
      open('s2')
      open('s1')
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull()
      expect(scroller().scrollTop).toBe(5000)
    })
  })

  it('shows thinking text without a click, labelled Thought', () => {
    show([{ type: 'assistant.thinking', id: 'u:0', text: 'hmm `secret`' }])
    expect(screen.getByText('Thought')).toBeTruthy()
    expect(screen.getByText('secret').tagName).toBe('CODE')
    expect(screen.queryByText('Thought')!.closest('details')).toBeNull()
  })

  it('shows the header with the model', () => {
    show([])
    expect(screen.getByText('My session')).toBeTruthy()
    expect(screen.getByText('opus')).toBeTruthy()
  })

  it('shows the session error in the header', () => {
    show([], { error: 'claude crashed' })
    expect(screen.getByText('claude crashed')).toBeTruthy()
  })

  it('renders decision items live only while the id is in decisions', () => {
    const d = { id: 'd1', sessionId: 's1', createdAt: 't', kind: 'gate', toolName: 'Bash', input: {} } as Decision
    const ev: NormalizedEvent[] = [{ type: 'decision.open', decision: d }]
    const { unmount } = show(ev, {}, [d])
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy()
    unmount()
    show(ev)
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    expect(screen.getByText('Closed')).toBeTruthy()
  })

  it('shows Loading… while the load is in flight and "Nothing here yet" once loaded empty', async () => {
    let resolve!: (v: EventEnvelope[]) => void
    mockGet.mockReturnValue(new Promise((r) => (resolve = r)))
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1' })
    render(<Conversation />)
    expect(await screen.findByText('Loading…')).toBeTruthy()
    expect(screen.queryByText('Nothing here yet')).toBeNull()
    resolve([])
    expect(await screen.findByText('Nothing here yet')).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows a new session\'s waiting prompt in Up next without "Nothing here yet"', () => {
    show([{ type: 'user.message', id: 'm1', text: 'Fix the build', mode: 'next' }], { state: 'starting' })
    expect(screen.getByText('Up next')).toBeTruthy()
    expect(screen.getByText('Fix the build')).toBeTruthy()
    expect(screen.queryByText('Nothing here yet')).toBeNull()
    expect(screen.queryByText('Send a message to start this session.')).toBeNull()
    expect(screen.getByText('Starting…')).toBeTruthy()
  })

  it('shows the subagent summary after its nested rows', async () => {
    show([
      { type: 'tool.call', id: 'a', name: 'Agent', input: { description: 'dig' } },
      { type: 'tool.call', id: 'b', name: 'Read', input: { file_path: 'x.ts' }, parentToolUseId: 'a' },
      { type: 'task', taskId: 't', toolUseId: 'a', kind: 'agent', status: 'completed', summary: 'all done' },
    ])
    await userEvent.click(screen.getByRole('button', { name: /dig/ }))
    const nested = screen.getByRole('button', { name: /Read x.ts/ })
    const after = nested.compareDocumentPosition(screen.getByText('all done')) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(after).toBeTruthy()
  })

  it('folds back-to-back calls into one run row', () => {
    show([
      { type: 'tool.call', id: 'a', name: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool.call', id: 'b', name: 'Read', input: { file_path: 'b.ts' } },
      { type: 'tool.call', id: 'c', name: 'Grep', input: { pattern: 'x' } },
    ])
    expect(screen.getByRole('button', { name: /Read 2 files, searched 1 time/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Read a.ts/ })).toBeNull()
  })

  it('renders a self-parented action without recursing forever', () => {
    show([{ type: 'tool.call', id: 'a', name: 'Agent', input: {}, parentToolUseId: 'a' }])
    expect(screen.getAllByTitle('tool calls')).toHaveLength(1)
  })

  it('shows the load error with a working Try again', async () => {
    mockGet.mockRejectedValueOnce(new Error('boom')).mockResolvedValue([])
    useSennit.setState({ sessions: { s1: summary() }, selectedSessionId: 's1' })
    render(<Conversation />)
    await waitFor(() => expect(screen.getByText(/boom/)).toBeTruthy())
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByText(/boom/)).toBeNull())
  })

  it('marks a message cancelled before it started', () => {
    show([
      { type: 'user.message', id: 'm1', text: 'never ran', mode: 'later' },
      { type: 'user.queue', id: 'm1', queue: 'cancelled' },
    ])
    expect(screen.getByText('Cancelled, never sent')).toBeTruthy()
    expect(screen.getByText('never ran').getAttribute('data-cancelled')).toBe('true')
  })

  it('shows a message cancelled after it ran as sent', () => {
    show([
      { type: 'user.message', id: 'm1', text: 'did run', mode: 'later' },
      { type: 'user.queue', id: 'm1', queue: 'started' },
      { type: 'user.queue', id: 'm1', queue: 'cancelled' },
    ])
    expect(screen.queryByText('Cancelled, never sent')).toBeNull()
    expect(screen.getByText('did run').getAttribute('data-cancelled')).toBeNull()
  })

  it('keeps single newlines as line breaks', () => {
    const { container } = show([{ type: 'assistant.text', id: 'u:0', text: 'Fixed. Changes:\n– one\n– two' }])
    expect(container.querySelectorAll('p br')).toHaveLength(2)
  })

  it('ends a turn with its duration', () => {
    show([{ type: 'turn.done', ok: true, durationMs: 128000 }])
    expect(screen.getByText('Finished in 2m 08s')).toBeTruthy()
  })

  it('ends an old turn without a duration as Finished', () => {
    show([{ type: 'turn.done', ok: true }])
    expect(screen.getByText('Finished')).toBeTruthy()
  })

  it('shows a failed turn', () => {
    show([{ type: 'turn.done', ok: false, error: 'boom' }])
    expect(screen.getByText('Turn failed: boom')).toBeTruthy()
  })

  it('shows a turn you stopped as stopped, not failed', () => {
    show([{ type: 'turn.done', ok: false, error: 'error_during_execution', stopped: true, durationMs: 12000 }])
    expect(screen.getByText('Stopped after 12s')).toBeTruthy()
    expect(screen.queryByText(/Turn failed/)).toBeNull()
  })

  it('shows a stopped turn without a duration as Stopped', () => {
    show([{ type: 'turn.done', ok: false, stopped: true }])
    expect(screen.getByText('Stopped')).toBeTruthy()
  })

  it("keeps a loaded skill's text inside its Skill row until opened", async () => {
    show([
      { type: 'tool.call', id: 'k1', name: 'Skill', input: { skill: 'probe-skill' } },
      { type: 'tool.result', id: 'k1', ok: true, content: 'Launching skill: probe-skill' },
      { type: 'skill.loaded', text: 'Base directory for this skill: /x\n\n# Probe skill body' },
    ])
    expect(screen.queryByText(/Probe skill body/)).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Skill/ }))
    expect(screen.getByText(/Probe skill body/)).toBeTruthy()
  })

  it('shows a skill text with no Skill call as a closed Skill text section', () => {
    show([{ type: 'skill.loaded', text: 'Base directory for this skill: /x\n\n# Lone body' }])
    expect(screen.getByText('Skill text')).toBeTruthy()
  })

  it('draws info notices neutral and warnings in warning colours', () => {
    show([{ type: 'notice', level: 'info', text: 'fyi' }, { type: 'notice', level: 'warning', text: 'careful' }])
    const [info, warning] = screen.getAllByRole('status')
    expect(info.getAttribute('data-level')).toBe('info')
    expect(warning.getAttribute('data-level')).toBe('warning')
  })

  it('labels a notice in sentence case', () => {
    show([{ type: 'notice', level: 'warning', text: 'Rate limited' }])
    expect(screen.getByText('Warning')).toBeTruthy()
  })

  it('shows a failed tool result as a label on the row', () => {
    show([
      { type: 'tool.call', id: 't1', name: 'Bash', input: { command: 'x' } },
      { type: 'tool.result', id: 't1', ok: false, content: 'nope' },
    ])
    expect(screen.getByText('failed')).toBeTruthy()
  })

  it('shows the draft as the last row and replaces it with the finished text', () => {
    const asked: NormalizedEvent[] = [{ type: 'user.message', id: 'q1', text: 'Say hi', mode: 'next' }, { type: 'user.queue', id: 'q1', queue: 'started' }]
    useSennit.setState({ drafts: { s1: { messageId: 'm1', index: 0, text: 'Hello the' } } })
    const { container } = show(asked)
    const rows = () => [...container.querySelectorAll('[data-index]')]
    const row = rows().at(-1)!
    expect(row.textContent).toBe('Hello the')
    act(() => handleServerEvent({
      type: 'session.event', sessionId: 's1',
      envelope: { seq: 3, at: 't', event: { type: 'assistant.text', id: 'u:0', text: 'Hello there', messageId: 'm1' } },
    }))
    expect(screen.getAllByText('Hello there')).toHaveLength(1)
    expect(screen.queryByText('Hello the')).toBeNull()
    expect(rows().at(-1)!.textContent).toBe('Hello there')
    // Kept, not remounted: the finished text shares the draft's key.
    expect(rows().at(-1)).toBe(row)
  })

  it('renders an open code fence in a draft as a code block', () => {
    useSennit.setState({ drafts: { s1: { messageId: 'm1', index: 0, text: 'Run:\n```sh\nnpm test' } } })
    const { container } = show([{ type: 'user.message', id: 'q1', text: 'How?', mode: 'next' }, { type: 'user.queue', id: 'q1', queue: 'started' }])
    expect(container.querySelector('pre')?.textContent).toContain('npm test')
  })
})
