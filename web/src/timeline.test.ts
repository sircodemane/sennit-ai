import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import { actionSummary, buildTimeline } from './timeline.ts'

const log = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))

describe('buildTimeline', () => {
  it('nests a subagent tool call under its Agent action, at any depth, with results and task status', () => {
    const t = buildTimeline(
      log(
        { type: 'tool.call', id: 'a1', name: 'Agent', input: { description: 'dig' } },
        { type: 'tool.call', id: 'b1', name: 'Bash', input: { command: 'ls' }, parentToolUseId: 'a1' },
        { type: 'tool.call', id: 'a2', name: 'Agent', input: {}, parentToolUseId: 'a1' },
        { type: 'assistant.text', id: 'u:0', text: 'deep', parentToolUseId: 'a2' },
        { type: 'tool.result', id: 'b1', ok: true, content: 'out' },
        { type: 'task', taskId: 't', toolUseId: 'a1', kind: 'agent', status: 'running', description: 'dig' },
        { type: 'task', taskId: 't', toolUseId: 'a1', kind: 'agent', status: 'completed', summary: 'found it' },
      ),
    )
    expect(t).toHaveLength(1)
    const a1 = t[0]
    if (a1?.kind !== 'action') throw new Error('expected action')
    expect(a1.task).toEqual({ status: 'completed', description: 'dig', summary: 'found it' })
    expect(a1.children.map((c) => c.kind)).toEqual(['action', 'action'])
    const [b1, a2] = a1.children
    expect(b1).toMatchObject({ id: 'b1', result: { ok: true, content: 'out' } })
    expect(a2).toMatchObject({ id: 'a2', children: [{ kind: 'text', text: 'deep' }] })
  })

  it('updates queue state, keeps orphans at top level, and skips info events', () => {
    const t = buildTimeline(
      log(
        { type: 'user.message', id: 'm1', text: 'hi', mode: 'next' },
        { type: 'user.queue', id: 'm1', queue: 'started' },
        { type: 'user.queue', id: 'nope', queue: 'done' },
        { type: 'tool.call', id: 'x', name: 'Read', input: {}, parentToolUseId: 'missing' },
        { type: 'state', state: 'idle' },
        { type: 'background', tasks: [] },
        { type: 'notice', level: 'warning', text: 'careful' },
        { type: 'turn.done', ok: false, error: 'boom' },
      ),
    )
    expect(t.map((i) => i.kind)).toEqual(['user', 'action', 'notice', 'turn'])
    expect(t[0]).toMatchObject({ queue: 'started' })
    expect(t[3]).toEqual({ kind: 'turn', ok: false, error: 'boom' })
  })

  it('replaces a repeated id in place and adds decision items', () => {
    const t = buildTimeline(
      log(
        { type: 'assistant.text', id: 'u:0', text: 'one' },
        { type: 'assistant.text', id: 'u:1', text: 'two' },
        { type: 'assistant.text', id: 'u:0', text: 'one!' },
        { type: 'decision.open', decision: { id: 'd1', sessionId: 's', createdAt: 't', kind: 'gate', toolName: 'Bash', input: {} } },
      ),
    )
    expect(t).toEqual([
      { kind: 'text', id: 'u:0', text: 'one!' },
      { kind: 'text', id: 'u:1', text: 'two' },
      { kind: 'decision', decisionId: 'd1' },
    ])
  })
})

describe('buildTimeline out-of-order and hostile input', () => {
  it('nests a child logged before its parent, in order of first appearance', () => {
    const t = buildTimeline(
      log(
        { type: 'tool.call', id: 'c', name: 'Read', input: {}, parentToolUseId: 'a' },
        { type: 'tool.call', id: 'a', name: 'Agent', input: {} },
      ),
    )
    expect(t.map((i) => ('id' in i ? i.id : i.kind))).toEqual(['a'])
    expect(t[0]).toMatchObject({ children: [{ id: 'c' }] })
  })

  it('attaches a result and a task that precede their call', () => {
    const t = buildTimeline(
      log(
        { type: 'tool.result', id: 'a', ok: false, content: 'bad' },
        { type: 'task', taskId: 't', toolUseId: 'a', kind: 'agent', status: 'failed' },
        { type: 'tool.call', id: 'a', name: 'Agent', input: {} },
      ),
    )
    expect(t[0]).toMatchObject({ id: 'a', result: { ok: false, content: 'bad' }, task: { status: 'failed' } })
  })

  it('keeps a self-parent at top level, once', () => {
    const t = buildTimeline(log({ type: 'tool.call', id: 'a', name: 'Agent', input: {}, parentToolUseId: 'a' }))
    expect(t).toHaveLength(1)
    expect(t[0]).toMatchObject({ id: 'a', children: [] })
  })

  it('cuts a two-item cycle so each item appears exactly once and the tree is finite', () => {
    const t = buildTimeline(
      log(
        { type: 'tool.call', id: 'a', name: 'Agent', input: {}, parentToolUseId: 'b' },
        { type: 'tool.call', id: 'b', name: 'Agent', input: {}, parentToolUseId: 'a' },
      ),
    )
    const ids: string[] = []
    const walk = (items: typeof t) => items.forEach((i) => { if (i.kind === 'action') { ids.push(i.id); walk(i.children) } })
    walk(t)
    expect(ids.sort()).toEqual(['a', 'b'])
    expect(() => JSON.stringify(t)).not.toThrow()
  })

  it('dedupes a repeated decision.open', () => {
    const d = { id: 'd1', sessionId: 's', createdAt: 't', kind: 'gate', toolName: 'Bash', input: {} } as const
    expect(buildTimeline(log({ type: 'decision.open', decision: d }, { type: 'decision.open', decision: d }))).toHaveLength(1)
  })
})

describe('actionSummary', () => {
  it('picks the command, path, description or first string', () => {
    expect(actionSummary('Bash', { command: 'git status' })).toBe('git status')
    expect(actionSummary('Edit', { file_path: 'a.ts', old_string: 'x' })).toBe('a.ts')
    expect(actionSummary('Agent', { prompt: 'p', description: 'd' })).toBe('d')
    expect(actionSummary('Grep', { n: 1, pattern: 'foo' })).toBe('foo')
    expect(actionSummary('Foo', null)).toBe('')
  })
})
