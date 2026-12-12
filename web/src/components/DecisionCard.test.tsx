// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision } from '../../../shared/types.ts'
import { ApiError, post } from '../api.ts'
import { initialState, useSennit } from '../store.ts'
import type { DecisionItem } from '../timeline.ts'
import { ageLabel, DecisionCard, InlineDecision, resetDecisionUi } from './DecisionCard.tsx'
import { featureView, task } from '../test/features.ts'
import { Inbox } from './Inbox.tsx'

vi.mock('../api.ts', async (orig) => ({ ...(await orig<typeof import('../api.ts')>()), get: vi.fn(), post: vi.fn() }))
const mockPost = vi.mocked(post)

const decision = (over: Partial<Decision>): Decision => ({
  id: 'd1', sessionId: 's1', createdAt: new Date().toISOString(), kind: 'permission', toolName: 'Bash', input: { command: 'npm test' }, ...over,
})
const questionInput = {
  questions: [
    { question: 'Colors?', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }], multiSelect: true },
    { question: 'Size?', header: 'Size', options: [{ label: 'S' }, { label: 'L' }] },
  ],
}
const ANSWER = '/api/decisions/d1/answer'

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue(undefined)
  resetDecisionUi()
  useSennit.setState({ ...initialState })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const open = (d: Decision, compact?: boolean) => {
  useSennit.setState({ decisions: [d] })
  return render(<DecisionCard decision={d} compact={compact} />)
}

describe('DecisionCard', () => {
  it('permission: shows the tool input and reason, Allow once posts allow', async () => {
    open(decision({ reason: 'because' }))
    expect(screen.getByText('npm test')).toBeTruthy()
    expect(screen.getByText('because')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'allow' })
  })

  it('Always allow posts alwaysAllow and names the place', async () => {
    open(decision({ suggestions: [{}], suggestionLabel: 'saved to .claude/settings.local.json' }))
    await userEvent.click(screen.getByRole('button', { name: 'Always allow (saved to .claude/settings.local.json)' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'allow', alwaysAllow: true })
  })

  it('has no Always allow without suggestions', () => {
    open(decision({}))
    expect(screen.queryByRole('button', { name: /Always allow/ })).toBeNull()
  })

  it('Deny posts the note', async () => {
    open(decision({}))
    await userEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    await userEvent.type(screen.getByLabelText('Note for Claude (optional)'), 'no thanks')
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny', message: 'no thanks' })
  })

  it('gate: shows the rule and offers no Always allow', () => {
    open(decision({ kind: 'gate', gateRule: { id: 'r', tool: 'shell', pattern: 'git push', action: 'ask' }, suggestions: [{}], suggestionLabel: 'x' }))
    expect(screen.getByText('Your gate: shell git push')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Always allow/ })).toBeNull()
  })

  describe('an unclear gate', () => {
    const push = { id: 'r1', tool: 'shell', pattern: 'git push', action: 'ask' as const }
    const reset = { id: 'r2', tool: 'shell', pattern: 'git reset --hard', action: 'ask' as const }

    it('with candidates of one program: names the program and lists what it may run', () => {
      open(decision({ kind: 'gate', gateUnclear: true, gateCandidates: [push, reset], input: { command: 'git $X' } }))
      expect(screen.getByText("Sennit couldn't fully read this git command")).toBeTruthy()
      expect(screen.getByText('It may run something your gates ask about: git push, git reset --hard')).toBeTruthy()
      expect(screen.queryByText(/Ask before/)).toBeNull()
      expect(screen.queryByText(/Your gate:/)).toBeNull()
    })

    it('without candidates: names no rule', () => {
      open(decision({ kind: 'gate', gateUnclear: true, input: { command: '& $tool push' } }))
      expect(screen.getByText("Sennit couldn't fully read this command")).toBeTruthy()
      expect(screen.queryByText(/Ask before|Your gate:|may run/)).toBeNull()
    })

    it('compact: says it is unclear in the note line', () => {
      open(decision({ kind: 'gate', gateUnclear: true, gateCandidates: [push], input: { command: 'git $X' } }), true)
      expect(screen.getByText("Sennit couldn't fully read this git command. It may run something your gates ask about: git push")).toBeTruthy()
    })
  })

  it('question: multi-select joins labels, single choice, and requires every answer', async () => {
    open(decision({ kind: 'question', toolName: 'AskUserQuestion', input: questionInput }))
    const submit = screen.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(screen.getByText('warm')).toBeTruthy()
    await userEvent.click(screen.getByRole('checkbox', { name: /Red/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: /Blue/ }))
    expect(submit.disabled).toBe(true)
    await userEvent.click(screen.getByRole('radio', { name: 'L' }))
    expect(submit.disabled).toBe(false)
    await userEvent.click(submit)
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'answers', answers: { 'Colors?': 'Red, Blue', 'Size?': 'L' } })
  })

  it('question: Other needs text and posts it', async () => {
    open(decision({ kind: 'question', toolName: 'AskUserQuestion', input: { questions: [questionInput.questions[1]] } }))
    const submit = screen.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement
    await userEvent.click(screen.getByRole('radio', { name: 'Other' }))
    expect(submit.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Other answer for Size?'), 'XL')
    await userEvent.click(submit)
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'answers', answers: { 'Size?': 'XL' } })
  })

  it('plan: renders markdown, Reject sends feedback, Approve allows', async () => {
    open(decision({ kind: 'plan', toolName: 'ExitPlanMode', input: { plan: '# The plan\n\n- step one' } }))
    expect(screen.getByRole('heading', { name: 'The plan' })).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Feedback for Claude'), 'too big')
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny', message: 'too big' })
    cleanup()
    resetDecisionUi()
    open(decision({ kind: 'plan', toolName: 'ExitPlanMode', input: { plan: 'x' } }))
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'allow' })
  })

  describe('F4: what is being approved', () => {
    const fullInput = async () => {
      await userEvent.click(screen.getByRole('button', { name: /^Show full (input|command)/ }))
      return screen.queryAllByTestId('raw-input').map((p) => p.textContent)
    }
    const longCommand = `git push origin ${'x'.repeat(200)} \\\n  && rm -rf /tmp/build\n  && echo done`

    it('permission: the full command, verbatim with its line breaks, plus the other fields but not the headline description', async () => {
      open(decision({ input: { command: longCommand, description: 'Push it', timeout: 60000 } }))
      expect(screen.queryByTestId('raw-input')).toBeNull()
      const [command, rest] = await fullInput()
      expect(command).toBe(longCommand)
      expect(JSON.parse(rest!)).toEqual({ timeout: 60000 })
      await userEvent.click(screen.getByRole('button', { name: 'Hide full command' }))
      expect(screen.queryByTestId('raw-input')).toBeNull()
    })

    it('gate: the full command too', async () => {
      open(decision({ kind: 'gate', gateRule: { id: 'r', tool: 'shell', pattern: 'git push', action: 'ask' }, input: { command: longCommand } }))
      expect(await fullInput()).toEqual([longCommand])
    })

    it('a tool without a command shows its input as pretty JSON', async () => {
      const input = { file_path: 'notes.txt', content: 'line one\nline two' }
      open(decision({ toolName: 'Write', input }))
      expect(await fullInput()).toEqual([JSON.stringify(input, null, 2)])
    })

    it('plan: the full input as JSON', async () => {
      const input = { plan: '# The plan', allowedPrompts: [{ tool: 'Bash', prompt: 'run tests' }] }
      open(decision({ kind: 'plan', toolName: 'ExitPlanMode', input }))
      expect(await fullInput()).toEqual([JSON.stringify(input, null, 2)])
    })

    it('a question card with no readable questions shows the raw input and can be denied', async () => {
      const input = { questions: 'not a list', extra: 1 }
      open(decision({ kind: 'question', toolName: 'AskUserQuestion', input }))
      expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull()
      expect(screen.queryByTestId('raw-input')?.textContent).toBe(JSON.stringify(input, null, 2))
      await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
      expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny' })
    })

    it('multi-select: Other comes last in the answer, whatever order it was picked in', async () => {
      open(decision({ kind: 'question', toolName: 'AskUserQuestion', input: { questions: [questionInput.questions[0]] } }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Other' }))
      await userEvent.type(screen.getByLabelText('Other answer for Colors?'), 'Green')
      await userEvent.click(screen.getByRole('checkbox', { name: /Blue/ }))
      await userEvent.click(screen.getByRole('checkbox', { name: /Red/ }))
      await userEvent.click(screen.getByRole('button', { name: 'Send answer' }))
      expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'answers', answers: { 'Colors?': 'Red, Blue, Green' } })
    })
  })

  it('other: raw input as text, long input collapses, Decline denies', async () => {
    const input = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]))
    open(decision({ kind: 'other', toolName: 'mcp__x', input }))
    expect(document.querySelector('pre')?.textContent).not.toContain('k39')
    await userEvent.click(screen.getByRole('button', { name: /Show all 42 lines/ }))
    expect(document.querySelector('pre')?.textContent).toContain('k39')
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny' })
  })

  it('disables controls while in flight and re-enables with the error on failure', async () => {
    let reject!: (e: Error) => void
    mockPost.mockReturnValue(new Promise((_, r) => (reject = r)))
    open(decision({}))
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect((screen.getByRole('button', { name: 'Allow once' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Deny' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => reject(new Error('boom')))
    expect(screen.getByRole('alert').textContent).toBe('boom')
    expect((screen.getByRole('button', { name: 'Allow once' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('409 shows "Already answered elsewhere" and drops the decision if no close arrives', async () => {
    mockPost.mockRejectedValue(new ApiError(409, 'already answered or withdrawn'))
    open(decision({}))
    // Plain fake timers. user-event cannot be used here: Testing Library's asyncWrapper waits on a setTimeout(0) that
    // only a jest global would advance, so under vitest's fake timers every userEvent call hangs (even with
    // setup({ advanceTimers: vi.advanceTimersByTime })). A fireEvent inside act() needs no timers.
    vi.useFakeTimers()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Allow once' })))
    expect(screen.getByText('Already answered elsewhere')).toBeTruthy()
    expect(useSennit.getState().decisions).toHaveLength(1)
    await act(async () => void vi.advanceTimersByTime(3100))
    expect(useSennit.getState().decisions).toHaveLength(0)
  })

  it('the inbox and an inline copy share in-flight state', async () => {
    mockPost.mockReturnValue(new Promise(() => undefined))
    const d = decision({})
    useSennit.setState({ decisions: [d] })
    render(
      <>
        <Inbox />
        <DecisionCard decision={d} compact />
      </>,
    )
    await userEvent.click(screen.getAllByRole('button', { name: 'Allow once' })[0] as HTMLElement)
    for (const b of screen.getAllByRole('button', { name: 'Allow once' })) expect((b as HTMLButtonElement).disabled).toBe(true)
  })

  it('the header link selects the session', async () => {
    const d = decision({})
    useSennit.setState({
      projects: [{ id: 'p', name: 'proj', path: '/a' }],
      sessions: { s1: { id: 's1', projectId: 'p', title: 'My session', cwd: '/a', model: 'm', permissionMode: 'default', createdAt: 't', lastActiveAt: 't', state: 'needs_you', openDecisions: 1, liveTasks: [] } },
      decisions: [d],
    })
    render(<DecisionCard decision={d} />)
    await userEvent.click(screen.getByRole('button', { name: 'My session' }))
    expect(useSennit.getState().selectedSessionId).toBe('s1')
  })
})

describe('Inbox', () => {
  it('shows the empty state', () => {
    render(<Inbox />)
    expect(screen.getByText('Nothing needs you right now.')).toBeTruthy()
  })

  it('heads the inbox with a count, and says when nothing needs you', () => {
    const { unmount } = render(<Inbox />)
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeTruthy()
    expect(screen.queryByText('2')).toBeNull()
    unmount()
    useSennit.setState({ decisions: [decision({ id: 'a' }), decision({ id: 'b' })] })
    render(<Inbox />)
    expect(screen.getByRole('heading').textContent).toContain('Needs you')
    expect(screen.getByText('2')).toBeTruthy()
    expect(screen.queryByText('Nothing needs you right now.')).toBeNull()
    expect(screen.getByRole('complementary', { name: 'Needs you' }).getAttribute('data-region')).toBe('inbox')
  })

  it('counts a feature card with the decisions', () => {
    useSennit.setState({ decisions: [decision({ id: 'a' })], features: { f1: featureView({ phase: 'plan_review', tasks: [task()] }) } })
    render(<Inbox />)
    expect(screen.getByRole('heading').textContent).toContain('2')
    expect(screen.queryByText('Nothing needs you right now.')).toBeNull()
    expect(document.querySelector('[data-feature-card]')).toBeTruthy()
  })

  it('lists decisions oldest first', () => {
    useSennit.setState({ decisions: [decision({ id: 'a', input: { command: 'first' } }), decision({ id: 'b', input: { command: 'second' } })] })
    render(<Inbox />)
    expect(screen.getAllByText(/first|second/).map((e) => e.textContent)).toEqual(['first', 'second'])
  })
})

describe('card header and inline copy', () => {
  it('says which feature, task and role a tool card came from', () => {
    const d = decision({ origin: { featureId: 'f1', taskId: 't2', role: 'implementer', kind: 'fixer' } as never })
    useSennit.setState({ features: { f1: featureView({ tasks: [task({ id: 't1', order: 1 }), task({ id: 't2', order: 2 })] }) }, decisions: [d] })
    render(<DecisionCard decision={d} />)
    expect(screen.getByText('Export CSV · task 2 · fixer')).toBeTruthy()
  })

  it('shows the session title and the project path on hover in the card header', () => {
    const d = decision({})
    useSennit.setState({
      projects: [{ id: 'p', name: 'proj', path: '/work/proj' }],
      sessions: { s1: { id: 's1', projectId: 'p', title: 'My session', cwd: '/a', model: 'm', permissionMode: 'default', createdAt: 't', lastActiveAt: 't', state: 'needs_you', openDecisions: 1, liveTasks: [] } },
      decisions: [d],
    })
    render(<DecisionCard decision={d} />)
    const title = screen.getByRole('button', { name: 'My session' })
    expect(title.textContent).toBe('My session')
    expect(title.closest('[title]')?.getAttribute('title')).toBe('/work/proj')
    expect(screen.getByText('just now')).toBeTruthy()
    expect(document.body.textContent).not.toContain('·')
  })

  it('keeps every way of answering inline', async () => {
    open(decision({ kind: 'question', toolName: 'AskUserQuestion', input: questionInput }), true)
    expect(screen.getByRole('checkbox', { name: /Red/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Other' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeTruthy()
    cleanup()
    resetDecisionUi()
    open(decision({ kind: 'plan', toolName: 'ExitPlanMode', input: { plan: 'x' } }), true)
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Feedback for Claude'), 'no')
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny', message: 'no' })
  })

  it('inline permission: Deny sits in the button row and the note opens below', async () => {
    open(decision({}), true)
    expect(screen.queryByLabelText('Note for Claude (optional)')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    await userEvent.type(screen.getByLabelText('Note for Claude (optional)'), 'later')
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny', message: 'later' })
  })

  it('inline permission: Deny without a note posts a plain deny', async () => {
    open(decision({}), true)
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny' })
  })

  it('makes Allow and Send answer the main buttons', () => {
    open(decision({}))
    expect(screen.getByRole('button', { name: 'Allow once' }).getAttribute('data-variant')).toBe('primary')
    expect(screen.getByRole('button', { name: 'Deny' }).getAttribute('data-variant')).toBe('quiet')
    cleanup()
    open(decision({ kind: 'question', toolName: 'AskUserQuestion', input: questionInput }))
    expect(screen.getByRole('button', { name: 'Send answer' }).getAttribute('data-variant')).toBe('primary')
  })
})

describe('permission cards lead with the description and a short command', () => {
  const heredoc = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n')
  const preview = () => screen.getByTestId('command-preview').textContent ?? ''
  const showsExactlyOnce = (text: string) =>
    expect([...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent === text)).toHaveLength(1)

  for (const compact of [false, true]) {
    const layout = compact ? 'inline' : 'inbox'

    it(`${layout}: Claude's description is the headline, labelled as Claude's, above the command`, () => {
      open(decision({ input: { command: 'npm test -w web', description: 'Run the web tests' } }), compact)
      const said = screen.getByTestId('claude-description')
      expect(said.textContent).toBe('Claude says Run the web tests')
      expect(said.compareDocumentPosition(screen.getByTestId('command-preview')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it(`${layout}: a long command shows ${compact ? 'one line' : 'two lines'} until expanded, then the whole of it once`, async () => {
      open(decision({ input: { command: heredoc, description: 'Write the file' } }), compact)
      expect(preview().split('\n').length).toBeLessThanOrEqual(compact ? 1 : 2)
      expect(preview()).toContain('line 1')
      expect(preview()).not.toContain('line 3')
      expect(document.body.textContent).not.toContain('line 40')
      await userEvent.click(screen.getByRole('button', { name: 'Show full command (40 lines)' }))
      expect(screen.queryByTestId('command-preview')).toBeNull()
      showsExactlyOnce(heredoc)
      expect(screen.getAllByText('Write the file')).toHaveLength(1)
      await userEvent.click(screen.getByRole('button', { name: 'Hide full command' }))
      expect(screen.getByTestId('command-preview')).toBeTruthy()
    })

    it(`${layout}: a long single-line command offers the full command too`, async () => {
      const long = `echo ${'x'.repeat(400)}`
      open(decision({ input: { command: long } }), compact)
      await userEvent.click(screen.getByRole('button', { name: 'Show full command' }))
      showsExactlyOnce(long)
    })

    it(`${layout}: without a description the command leads`, () => {
      open(decision({ input: { command: 'npm test' } }), compact)
      expect(screen.queryByTestId('claude-description')).toBeNull()
      expect(preview()).toBe('npm test')
      expect(screen.queryByText(/Allow Bash\?/)).toBeNull()
    })
  }

  it('inbox: Deny sits on the row with Allow once, and the note opens on request', async () => {
    open(decision({}))
    const allow = screen.getByRole('button', { name: 'Allow once' })
    expect(allow.parentElement).toBe(screen.getByRole('button', { name: 'Deny' }).parentElement)
    expect(screen.queryByLabelText('Note for Claude (optional)')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    await userEvent.type(screen.getByLabelText('Note for Claude (optional)'), 'no thanks')
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(mockPost).toHaveBeenLastCalledWith(ANSWER, { kind: 'deny', message: 'no thanks' })
  })

  it('inbox gate: no heading that repeats the gate line', () => {
    open(decision({ kind: 'gate', gateRule: { id: 'r', tool: 'shell', pattern: 'git push', action: 'ask' }, input: { command: 'git push' } }))
    expect(screen.getByText('Your gate: shell git push')).toBeTruthy()
    expect(screen.queryByText(/Ask before/)).toBeNull()
  })

  it('a non-shell tool keeps its path as the summary and has no description headline', () => {
    open(decision({ toolName: 'Edit', input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b', description: 'x' } }))
    expect(preview()).toBe('src/a.ts')
    expect(screen.queryByTestId('claude-description')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show full input' })).toBeTruthy()
  })
})

describe('ageLabel', () => {
  it('is relative', () => {
    const at = Date.parse('2026-01-01T12:00:00Z')
    expect(ageLabel('2026-01-01T11:59:40Z', at)).toBe('just now')
    expect(ageLabel('2026-01-01T11:57:00Z', at)).toBe('3 min')
    expect(ageLabel('2026-01-01T10:00:00Z', at)).toBe('2 h')
  })
})

describe('InlineDecision agent label', () => {
  const item = (over: Partial<DecisionItem>): DecisionItem => ({
    kind: 'decision', decisionId: 'd1', decisionKind: 'permission', toolName: 'Bash', input: {}, ...over,
  })
  it('names the subagent that asked', () => {
    useSennit.setState({ decisions: [decision({})] })
    render(<InlineDecision item={item({ agentLabel: 'Review task 3' })} />)
    expect(screen.getByText('From subagent: Review task 3')).toBeTruthy()
  })
  it('says nothing without a label', () => {
    useSennit.setState({ decisions: [decision({})] })
    render(<InlineDecision item={item({})} />)
    expect(screen.queryByText(/From subagent/)).toBeNull()
  })
})
