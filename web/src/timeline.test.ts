import { describe, expect, it } from 'vitest'
import type { EventEnvelope, NormalizedEvent } from '../../shared/types.ts'
import type { ActionItem, TimelineItem } from './timeline.ts'
import { actionSummary, agentInfo, buildTimeline, draftItem, foldRuns, isAgent, runSummary, splitUpNext } from './timeline.ts'

const log = (...events: NormalizedEvent[]): EventEnvelope[] => events.map((event, i) => ({ seq: i + 1, at: 't', event }))

describe('buildTimeline', () => {
  describe('thoughts', () => {
    const think = (id: string, text: string, parentToolUseId?: string): NormalizedEvent =>
      ({ type: 'assistant.thinking', id, text, ...(parentToolUseId ? { parentToolUseId } : {}) })
    const call = (id: string, parentToolUseId?: string): NormalizedEvent =>
      ({ type: 'tool.call', id, name: 'Grep', input: {}, ...(parentToolUseId ? { parentToolUseId } : {}) })

    it('drops empty and whitespace-only thoughts', () => {
      expect(buildTimeline(log(think('a', ''), think('b', '  \n ')))).toEqual([])
    })

    it('keeps a thought with text', () => {
      expect(buildTimeline(log(think('a', 'hmm')))).toEqual([{ kind: 'thinking', id: 'a', text: 'hmm' }])
    })

    it('a thought that arrives empty and then with text shows once, with the text', () => {
      expect(buildTimeline(log(think('a', ''), think('a', 'later')))).toEqual([{ kind: 'thinking', id: 'a', text: 'later' }])
    })

    it('folds back-to-back thoughts into one, across an empty one', () => {
      expect(buildTimeline(log(think('a', 'one'), think('b', ''), think('c', 'two'))))
        .toEqual([{ kind: 'thinking', id: 'a', text: 'one\n\ntwo' }])
    })

    it('keeps thoughts apart when a tool row is between them', () => {
      const items = buildTimeline(log(think('a', 'one'), call('t1'), think('c', 'two')))
      expect(items.map((i) => i.kind)).toEqual(['thinking', 'action', 'thinking'])
    })

    it('folds back-to-back thoughts inside a subagent too', () => {
      const [agent] = buildTimeline(log(call('ag'), think('a', 'one', 'ag'), think('b', 'two', 'ag')))
      expect(agent.kind === 'action' && agent.children).toEqual([{ kind: 'thinking', id: 'a', text: 'one\n\ntwo' }])
    })
  })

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

  it('turns a settings change into a settings item, in order', () => {
    const t = buildTimeline(
      log(
        { type: 'turn.done', ok: true },
        { type: 'settings.changed', by: 'you', setting: 'model', value: 'sonnet', effortReset: true },
        { type: 'user.message', id: 'm1', text: 'hi', mode: 'next' },
      ),
    )
    expect(t.map((i) => i.kind)).toEqual(['turn', 'settings', 'user'])
    expect(t[1]).toEqual({ kind: 'settings', by: 'you', setting: 'model', value: 'sonnet', effortReset: true })
  })

  describe('skill text', () => {
    const SKILL = 'Base directory for this skill: /x/probe-skill\n\n# Probe skill'
    const skillCall = (id: string): NormalizedEvent[] => [
      { type: 'tool.call', id, name: 'Skill', input: { skill: 'probe-skill' } },
      { type: 'tool.result', id, ok: true, content: 'Launching skill: probe-skill' },
    ]

    it('goes on the Skill call before it', () => {
      const t = buildTimeline(log(...skillCall('k1'), { type: 'skill.loaded', text: SKILL }))
      expect(t).toEqual([expect.objectContaining({ kind: 'action', id: 'k1', skillText: SKILL })])
    })

    it("an older log's info notice carrying it goes on the Skill call too", () => {
      const t = buildTimeline(log(...skillCall('k1'), { type: 'notice', level: 'info', text: SKILL }))
      expect(t).toEqual([expect.objectContaining({ kind: 'action', id: 'k1', skillText: SKILL })])
    })

    it('each Skill call gets its own text', () => {
      const t = buildTimeline(log(...skillCall('k1'), { type: 'skill.loaded', text: 'Base directory for this skill: a' },
        ...skillCall('k2'), { type: 'skill.loaded', text: 'Base directory for this skill: b' }))
      expect(t).toEqual([
        expect.objectContaining({ id: 'k1', skillText: 'Base directory for this skill: a' }),
        expect.objectContaining({ id: 'k2', skillText: 'Base directory for this skill: b' }),
      ])
    })

    it('with no Skill call to go on, stands alone as a skill item', () => {
      expect(buildTimeline(log({ type: 'skill.loaded', text: SKILL }))).toEqual([{ kind: 'skill', text: SKILL }])
    })
  })

  it('keeps a stopped turn marked as stopped', () => {
    const t = buildTimeline(log({ type: 'turn.done', ok: false, error: 'error_during_execution', stopped: true }))
    expect(t).toEqual([{ kind: 'turn', ok: false, error: 'error_during_execution', stopped: true }])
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
      { kind: 'decision', decisionId: 'd1', decisionKind: 'gate', toolName: 'Bash', input: {} },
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

describe('queue, decision and turn fields', () => {
  const msg = (id: string): NormalizedEvent => ({ type: 'user.message', id, text: id, mode: 'next' })

  it('marks a message started once it starts, and keeps that through a later cancel', () => {
    const [m] = buildTimeline(
      log(msg('m1'), { type: 'user.queue', id: 'm1', queue: 'started' }, { type: 'user.queue', id: 'm1', queue: 'cancelled' }),
    )
    expect(m).toMatchObject({ queue: 'cancelled', started: true })
  })

  it('a message cancelled while queued never started', () => {
    const [m] = buildTimeline(log(msg('m1'), { type: 'user.queue', id: 'm1', queue: 'cancelled' }))
    expect(m).toMatchObject({ queue: 'cancelled', started: false })
  })

  const open = (): NormalizedEvent => ({
    type: 'decision.open',
    decision: { id: 'd1', sessionId: 's', createdAt: 't', kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf dist' } },
  })

  it('keeps the decision tool, input and outcome', () => {
    const [d] = buildTimeline(
      log(open(), { type: 'decision.closed', id: 'd1', how: 'answered', outcome: { kind: 'deny', message: 'Use npm run clean' } }),
    )
    expect(d).toMatchObject({
      decisionId: 'd1',
      decisionKind: 'permission',
      toolName: 'Bash',
      input: { command: 'rm -rf dist' },
      closed: { how: 'answered', outcome: { kind: 'deny', message: 'Use npm run clean' } },
    })
  })

  it('an old close without outcome keeps how only', () => {
    const [d] = buildTimeline(log(open(), { type: 'decision.closed', id: 'd1', how: 'answered' }))
    expect(d).toMatchObject({ closed: { how: 'answered' } })
    expect((d as { closed: object }).closed).not.toHaveProperty('outcome')
  })

  it('carries the turn duration', () => {
    const [t] = buildTimeline(log({ type: 'turn.done', ok: true, durationMs: 128000 }))
    expect(t).toMatchObject({ kind: 'turn', durationMs: 128000 })
  })

  it('splitUpNext moves queued messages out, in order', () => {
    const items = buildTimeline(
      log(msg('a'), msg('b'), msg('c'), { type: 'user.queue', id: 'b', queue: 'started' }),
    )
    const { timeline, upNext } = splitUpNext(items)
    expect(upNext.map((u) => u.id)).toEqual(['a', 'c'])
    expect(timeline.map((t) => (t as { id: string }).id)).toEqual(['b'])
  })
})

describe('agents', () => {
  const call = (id: string, name: string, input: unknown = {}, parentToolUseId?: string): NormalizedEvent =>
    ({ type: 'tool.call', id, name, input, ...(parentToolUseId ? { parentToolUseId } : {}) })
  const result = (id: string, ok: boolean): NormalizedEvent => ({ type: 'tool.result', id, ok, content: '' })
  const turnDone: NormalizedEvent = { type: 'turn.done', ok: true }
  const task = (status: string, toolUseId = 'a1'): NormalizedEvent => ({ type: 'task', taskId: `t-${toolUseId}`, toolUseId, kind: 'agent', status } as NormalizedEvent)
  const stoppedTurn: NormalizedEvent = { type: 'turn.done', ok: false, error: 'error_during_execution', stopped: true }
  const exited: NormalizedEvent = { type: 'session.exited', code: null, reason: 'gone' }
  const agentOf = (...events: NormalizedEvent[]) => {
    const a = buildTimeline(log(...events)).find((i) => i.kind === 'action')
    if (!a || !isAgent(a)) throw new Error('expected agent')
    return a
  }
  const statusOf = (id: string, ...events: NormalizedEvent[]) => {
    const find = (items: TimelineItem[]): ActionItem | undefined => {
      for (const i of items) {
        if (i.kind !== 'action') continue
        if (i.id === id) return i
        const hit = find(i.children)
        if (hit) return hit
      }
      return undefined
    }
    const a = find(buildTimeline(log(...events)))
    if (!a) throw new Error(`no action ${id}`)
    return agentInfo(a).status
  }

  it('isAgent is true for Agent and Task only', () => {
    const items = buildTimeline(log(call('a', 'Agent'), call('t', 'Task'), call('r', 'Read'), { type: 'assistant.text', id: 'x', text: 'hi' }))
    expect(items.map(isAgent)).toEqual([true, true, false, false])
  })

  it('counts calls at any depth', () => {
    const a = agentOf(call('a1', 'Agent'), call('c1', 'Read', {}, 'a1'), call('c2', 'Bash', {}, 'a1'), call('n', 'Agent', {}, 'a1'), call('d1', 'Read', {}, 'n'), call('d2', 'Read', {}, 'n'))
    expect(agentInfo(a).calls).toBe(5)
  })

  it('counts calls and finds the latest one inside folded runs too', () => {
    // The page reads agents from the folded timeline, where an agent's back-to-back calls sit inside run items.
    const input = { command: 'npm test' }
    const [a] = foldRuns([agentOf(
      call('a1', 'Agent'), call('c1', 'Read', {}, 'a1'), result('c1', true), call('c2', 'Read', {}, 'a1'), result('c2', true),
      call('n', 'Agent', {}, 'a1'), call('d1', 'Read', {}, 'n'), result('d1', true), call('d2', 'Grep', {}, 'n'), result('d2', true), result('n', true),
      call('c3', 'Grep', {}, 'a1'), result('c3', true), call('c4', 'Bash', input, 'a1'),
    )])
    expect(agentInfo(a as ActionItem)).toMatchObject({ status: 'running', calls: 7, now: actionSummary('Bash', input) })
  })

  it('running shows the latest unfinished call', () => {
    const input = { file_path: 'a.ts' }
    const a = agentOf(call('a1', 'Agent', { description: 'dig' }), call('c0', 'Bash', { command: 'ls' }, 'a1'), result('c0', true), call('c1', 'Read', input, 'a1'))
    expect(agentInfo(a)).toMatchObject({ status: 'running', now: actionSummary('Read', input), calls: 2 })
  })

  it('done and failed carry no now', () => {
    const ev = [call('a1', 'Agent'), call('c1', 'Read', { file_path: 'a.ts' }, 'a1')]
    const done = agentInfo(agentOf(...ev, result('a1', true)))
    expect(done.status).toBe('done')
    expect(done).not.toHaveProperty('now')
    expect(agentInfo(agentOf(...ev, result('a1', false))).status).toBe('failed')
  })

  it('an agent with no result at turn end is stopped', () => {
    expect(agentInfo(agentOf(call('a1', 'Agent'), turnDone)).status).toBe('stopped')
  })

  it('a background agent keeps running past the turn, then completes', () => {
    const base = [call('a1', 'Agent'), result('a1', true), task('progress'), turnDone]
    expect(agentInfo(agentOf(...base)).status).toBe('running')
    expect(agentInfo(agentOf(...base, task('completed'))).status).toBe('done')
  })

  it('a background agent is stopped when the session exits', () => {
    expect(agentInfo(agentOf(call('a1', 'Agent'), result('a1', true), task('progress'), exited)).status).toBe('stopped')
  })

  // Real logs: every Agent call, foreground or background, gets task frames naming its tool_use_id (FINDINGS #2).
  it('a foreground agent cut off by the turn ending is stopped, task frames or not', () => {
    expect(statusOf('a1', call('a1', 'Agent'), task('started'), task('progress'), turnDone)).toBe('stopped')
  })

  it('an agent interrupted by a stop is stopped, not failed', () => {
    for (const ok of [false, true]) {
      const end: NormalizedEvent = { type: 'turn.done', ok, stopped: true }
      expect(statusOf('a1', call('a1', 'Agent'), task('started'), result('a1', false), end)).toBe('stopped')
    }
  })

  it('an agent whose result is an error, with no stop, failed', () => {
    expect(statusOf('a1', call('a1', 'Agent'), task('started'), result('a1', false), turnDone)).toBe('failed')
    expect(statusOf('a1', call('a1', 'Agent'), task('started'), result('a1', false))).toBe('failed')
  })

  it('a rejection from an earlier turn stays failed when a later turn is stopped', () => {
    expect(statusOf('a1', call('a1', 'Agent'), result('a1', false), turnDone, stoppedTurn)).toBe('failed')
  })

  it('a background agent and its nested agent keep running past the turn, then finish', () => {
    const base = [call('a1', 'Agent'), result('a1', true), task('started'), task('progress'), call('n1', 'Agent', {}, 'a1'), task('started', 'n1'), turnDone]
    expect(statusOf('a1', ...base)).toBe('running')
    expect(statusOf('n1', ...base)).toBe('running')
    const later = [...base, task('completed', 'n1'), result('n1', true), task('completed')]
    expect(statusOf('a1', ...later)).toBe('done')
    expect(statusOf('n1', ...later)).toBe('done')
  })

  it('a final task status wins over the result', () => {
    expect(statusOf('a1', call('a1', 'Agent'), result('a1', true), task('failed'))).toBe('failed')
    expect(statusOf('a1', call('a1', 'Agent'), result('a1', true), task('killed'))).toBe('stopped')
    expect(statusOf('a1', call('a1', 'Agent'), result('a1', false), task('completed'))).toBe('done')
  })

  it('an agent with no task and no result is stopped when the session exits', () => {
    expect(statusOf('a1', call('a1', 'Agent'), exited)).toBe('stopped')
  })

  it('labels a decision with the agent its call sits under', () => {
    const open = (toolUseId?: string): NormalizedEvent =>
      ({ type: 'decision.open', decision: { id: 'd', sessionId: 's', createdAt: 't', kind: 'permission', toolName: 'Bash', input: {}, ...(toolUseId ? { toolUseId } : {}) } })
    const base = [call('a1', 'Agent', { description: 'Review task 3' }), call('c1', 'Bash', {}, 'a1'), call('top', 'Bash')]
    const d1 = buildTimeline(log(...base, open('c1'))).find((i) => i.kind === 'decision')
    expect(d1).toMatchObject({ agentLabel: 'Review task 3' })
    for (const id of [undefined, 'top']) {
      const d = buildTimeline(log(...base, open(id))).find((i) => i.kind === 'decision')
      expect(d?.kind).toBe('decision')
      expect(d).not.toHaveProperty('agentLabel')
    }
  })

  it('a decision asked by an Agent call itself names no agent; a nested agent names the nearest', () => {
    const open = (toolUseId: string): NormalizedEvent =>
      ({ type: 'decision.open', decision: { id: 'd', sessionId: 's', createdAt: 't', kind: 'permission', toolName: 'Agent', input: {}, toolUseId } })
    const base = [call('a1', 'Agent', { description: 'Outer' }), call('a2', 'Agent', { description: 'Inner' }, 'a1'), call('c2', 'Bash', {}, 'a2')]
    const label = (id: string) => buildTimeline(log(...base, open(id))).find((i) => i.kind === 'decision')
    expect(label('a1')).not.toHaveProperty('agentLabel')
    expect(label('a2')).toMatchObject({ agentLabel: 'Outer' })
    expect(label('c2')).toMatchObject({ agentLabel: 'Inner' })
  })
})

describe('foldRuns', () => {
  type Act = Extract<TimelineItem, { kind: 'action' }>
  const act = (id: string, name: string, over: Partial<Act> = {}): Act => ({ kind: 'action', id, name, input: {}, children: [], ...over })
  const failed = (id: string) => act(id, 'Read', { result: { ok: false, content: '' } })
  const kinds = (items: TimelineItem[]) => items.map((i) => (i.kind === 'run' ? `run${i.actions.length}` : i.kind === 'action' ? i.id : i.kind))

  it('folds Read, Read, Grep into one run', () => {
    const out = foldRuns([act('a', 'Read'), act('b', 'Read'), act('c', 'Grep')])
    expect(out).toHaveLength(1)
    const run = out[0]!
    if (run.kind !== 'run') throw new Error('expected run')
    expect(run.actions).toHaveLength(3)
    expect(run.id).toBe('a')
    expect(runSummary(run.actions)).toBe('Read 2 files, searched 1 time')
  })

  it('leaves a single call alone', () => {
    expect(kinds(foldRuns([act('a', 'Read')]))).toEqual(['a'])
  })

  it('a failed call ends a run', () => {
    expect(kinds(foldRuns([act('a', 'Read'), failed('f'), act('b', 'Read'), act('c', 'Read')]))).toEqual(['a', 'f', 'run2'])
  })

  it('never makes a run of one', () => {
    expect(kinds(foldRuns([act('a', 'Read'), failed('f'), act('b', 'Read')]))).toEqual(['a', 'f', 'b'])
  })

  it('keeps an agent out of runs', () => {
    expect(kinds(foldRuns([act('a', 'Read'), act('g', 'Agent'), act('b', 'Read'), act('c', 'Read')]))).toEqual(['a', 'g', 'run2'])
  })

  it('text ends a run', () => {
    expect(kinds(foldRuns([act('a', 'Read'), { kind: 'text', id: 't', text: 'hi' }, act('b', 'Read')]))).toEqual(['a', 'text', 'b'])
  })

  it('folds an agent\x27s children without touching the input', () => {
    const agent = act('g', 'Agent', { children: [act('a', 'Read'), act('b', 'Read')] })
    const out = foldRuns([agent])
    const folded = out[0] as Act
    expect(kinds(folded.children)).toEqual(['run2'])
    expect(agent.children.length).toBe(2)
    expect(agent.children[0]!.kind).toBe('action')
  })

  it('summarises other tools and capitalises the first letter', () => {
    expect(runSummary([act('a', 'Bash'), act('b', 'Edit'), act('c', 'Bash'), act('d', 'WebFetch')])).toBe('Ran 2 commands, edited 1 file, used WebFetch 1 time')
  })
})

describe('answered cards fold into their tool calls', () => {
  const bash = (id: string, ok = true, parentToolUseId?: string): NormalizedEvent[] => [
    { type: 'tool.call', id, name: 'Bash', input: { command: `echo ${id}` }, ...(parentToolUseId ? { parentToolUseId } : {}) },
    { type: 'tool.result', id, ok, content: ok ? 'ok' : 'denied' },
  ]
  const open = (id: string, toolUseId?: string, kind: 'permission' | 'gate' | 'question' = 'permission'): NormalizedEvent =>
    ({ type: 'decision.open', decision: { id, sessionId: 's', createdAt: 't', kind, toolName: 'Bash', input: {}, ...(toolUseId ? { toolUseId } : {}) } })
  const allow = (id: string): NormalizedEvent => ({ type: 'decision.closed', id, how: 'answered', outcome: { kind: 'allow' } })
  const deny = (id: string, message?: string): NormalizedEvent =>
    ({ type: 'decision.closed', id, how: 'answered', outcome: { kind: 'deny', ...(message !== undefined ? { message } : {}) } })

  it('an allowed call folds with the calls around it and carries the verdict', () => {
    const out = foldRuns(buildTimeline(log(...bash('b1'), open('d', 'b2'), allow('d'), ...bash('b2'), ...bash('b3'))))
    expect(out.map((i) => i.kind)).toEqual(['run'])
    const run = out[0]!
    if (run.kind !== 'run') throw new Error('expected run')
    expect(run.actions).toHaveLength(3)
    expect(run.actions[1]).toMatchObject({ id: 'b2', decision: { outcome: 'allow' } })
    expect(runSummary(run.actions)).toBe('Ran 3 commands')
  })

  it('a denied call folds too, the summary counts it, and it carries your note', () => {
    const out = foldRuns(buildTimeline(log(...bash('b1'), open('d', 'b2'), ...bash('b2', false), deny('d', 'Not on main'), ...bash('b3'))))
    expect(out.map((i) => i.kind)).toEqual(['run'])
    const run = out[0]!
    if (run.kind !== 'run') throw new Error('expected run')
    expect(run.actions).toHaveLength(3)
    expect(runSummary(run.actions)).toBe('Ran 3 commands (1 denied)')
    expect(run.actions[1]).toMatchObject({ id: 'b2', decision: { outcome: 'deny', note: 'Not on main' } })
  })

  it('a card whose call is not in the log stays a decision item', () => {
    const t = buildTimeline(log(...bash('b1'), open('d', 'gone'), allow('d')))
    expect(t.map((i) => i.kind)).toEqual(['action', 'decision'])
    expect(t[0]).not.toHaveProperty('decision')
  })

  it('a card with no toolUseId, still open, withdrawn, or a question stays its own row', () => {
    const rows = (...events: NormalizedEvent[]) => buildTimeline(log(...bash('b1'), ...events)).map((i) => i.kind)
    expect(rows(open('d'), allow('d'))).toEqual(['action', 'decision'])
    expect(rows(open('d', 'b1'))).toEqual(['action', 'decision'])
    expect(rows(open('d', 'b1'), { type: 'decision.closed', id: 'd', how: 'withdrawn' })).toEqual(['action', 'decision'])
    expect(rows(open('d', 'b1', 'question'), { type: 'decision.closed', id: 'd', how: 'answered', outcome: { kind: 'answers', answers: {} } }))
      .toEqual(['action', 'decision'])
  })

  it('a gate card folds in like a permission card', () => {
    const t = buildTimeline(log(...bash('b1'), open('d', 'b1', 'gate'), allow('d')))
    expect(t).toEqual([expect.objectContaining({ id: 'b1', decision: { outcome: 'allow' } })])
  })

  it('a denial wins when a call had more than one card', () => {
    const t = buildTimeline(log(...bash('b1', false), open('g', 'b1', 'gate'), allow('g'), open('p', 'b1'), deny('p')))
    expect(t).toEqual([expect.objectContaining({ id: 'b1', decision: { outcome: 'deny' } })])
  })

  it('a call that failed for another reason still stands alone', () => {
    const out = foldRuns(buildTimeline(log(...bash('b1'), ...bash('b2', false), ...bash('b3'))))
    expect(out.map((i) => (i.kind === 'action' ? i.id : i.kind))).toEqual(['b1', 'b2', 'b3'])
  })

  it("a subagent's answered card goes on its call, under the agent", () => {
    const t = buildTimeline(log({ type: 'tool.call', id: 'a1', name: 'Agent', input: {} }, ...bash('c1', true, 'a1'), open('d', 'c1'), allow('d')))
    expect(t.map((i) => i.kind)).toEqual(['action'])
    expect(t[0]).toMatchObject({ children: [{ id: 'c1', decision: { outcome: 'allow' } }] })
  })

  it('a card on an Agent call stays its own row', () => {
    const t = buildTimeline(log({ type: 'tool.call', id: 'a1', name: 'Agent', input: {} }, open('d', 'a1'), allow('d')))
    expect(t.map((i) => i.kind)).toEqual(['action', 'decision'])
  })
})

describe('draft keys', () => {
  const text = (id: string, messageId: string | undefined, body = id, parentToolUseId?: string): NormalizedEvent => ({
    type: 'assistant.text', id, text: body, ...(messageId ? { messageId } : {}), ...(parentToolUseId ? { parentToolUseId } : {}),
  })

  it('keys a finished text by its message', () => {
    expect(buildTimeline(log(text('u:0', 'm1'), text('u:1', 'm1'), text('u:2', 'm2'), text('u:3', undefined)))).toEqual([
      { kind: 'text', id: 'u:0', text: 'u:0', key: 'msg:m1:0' },
      { kind: 'text', id: 'u:1', text: 'u:1', key: 'msg:m1:1' },
      { kind: 'text', id: 'u:2', text: 'u:2', key: 'msg:m2:0' },
      { kind: 'text', id: 'u:3', text: 'u:3' },
    ])
  })

  it('draftItem shares the key of the text that will replace it', () => {
    const items = buildTimeline(log(text('u:0', 'm1')))
    expect(draftItem(items, { messageId: 'm1', index: 1, text: 'so far' }))
      .toEqual({ kind: 'text', id: 'draft', key: 'msg:m1:1', text: 'so far', draft: true })
    const after = buildTimeline(log(text('u:0', 'm1'), text('u:1', 'm1', 'so far and done')))
    expect(after[1]).toMatchObject({ key: 'msg:m1:1' })
  })

  it("draftItem keys a second message's text apart", () => {
    const items = buildTimeline(log(text('u:0', 'm1'), { type: 'tool.call', id: 't1', name: 'Read', input: {} }))
    expect(draftItem(items, { messageId: 'm2', index: 0, text: 'next' })).toMatchObject({ key: 'msg:m2:0' })
  })

  it("a subagent's text gets no key", () => {
    const [agent] = buildTimeline(log({ type: 'tool.call', id: 'a1', name: 'Agent', input: {} }, text('u:0', 'm1', 'deep', 'a1')))
    expect(agent?.kind === 'action' && agent.children).toEqual([{ kind: 'text', id: 'u:0', text: 'deep' }])
  })
})
