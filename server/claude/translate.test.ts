import { describe, it, expect } from 'vitest'
import { translateFrame, MAX_TOOL_RESULT_CHARS } from './translate.ts'

describe('translateFrame', () => {
  it('assistant text carries the API message id', () => {
    const frame = (message: object) => ({ type: 'assistant', uuid: 'u1', message, parent_tool_use_id: null })
    expect(translateFrame(frame({ id: 'msg_1', content: [{ type: 'text', text: 'hi' }] })))
      .toEqual([{ type: 'assistant.text', id: 'u1:0', text: 'hi', messageId: 'msg_1' }])
    const [bare] = translateFrame(frame({ content: [{ type: 'text', text: 'hi' }] }))
    expect(bare).not.toHaveProperty('messageId')
  })
  it('a stream_event translates to nothing', () => {
    expect(translateFrame({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }, parent_tool_use_id: null })).toEqual([])
  })
  it('system/init -> session.info', () => {
    expect(translateFrame({ type: 'system', subtype: 'init', session_id: 's1', model: 'm', permissionMode: 'default', cwd: '/w' }))
      .toEqual([{ type: 'session.info', claudeSessionId: 's1', model: 'm', permissionMode: 'default', cwd: '/w' }])
  })
  it('session_state_changed -> state', () => {
    expect(translateFrame({ type: 'system', subtype: 'session_state_changed', state: 'running' }))
      .toEqual([{ type: 'state', state: 'running' }])
  })
  it('command_lifecycle -> user.queue, completed maps to done', () => {
    expect(translateFrame({ type: 'command_lifecycle', command_uuid: 'c1', state: 'completed' }))
      .toEqual([{ type: 'user.queue', id: 'c1', queue: 'done' }])
    expect(translateFrame({ type: 'command_lifecycle', command_uuid: 'c1', state: 'queued' }))
      .toEqual([{ type: 'user.queue', id: 'c1', queue: 'queued' }])
  })
  it('assistant blocks in order with ids and parent', () => {
    const out = translateFrame({
      type: 'assistant', uuid: 'u1', parent_tool_use_id: 'p1',
      message: { content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'hi **x**\n\u001b[31mred\u001b[0m' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      ] },
    })
    expect(out).toEqual([
      { type: 'assistant.thinking', id: 'u1:0', text: 'hmm', parentToolUseId: 'p1' },
      { type: 'assistant.text', id: 'u1:1', text: 'hi **x**\nred', parentToolUseId: 'p1' },
      { type: 'tool.call', id: 't1', name: 'Bash', input: { command: 'ls' }, parentToolUseId: 'p1' },
    ])
  })
  it('assistant with null parent omits parentToolUseId; thinking defaults to empty', () => {
    const out = translateFrame({ type: 'assistant', uuid: 'u', parent_tool_use_id: null, message: { content: [{ type: 'thinking' }] } })
    expect(out).toEqual([{ type: 'assistant.thinking', id: 'u:0', text: '' }])
  })
  it('assistant text keeps control characters other than ANSI', () => {
    const out = translateFrame({ type: 'assistant', uuid: 'u', message: { content: [{ type: 'text', text: 'a\tb\u0007' }] } })
    expect(out).toEqual([{ type: 'assistant.text', id: 'u:0', text: 'a\tb\u0007' }])
  })
  it('user tool_result -> tool.result (string, arrays, error)', () => {
    const out = translateFrame({
      type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 't1', content: 'ok\u001b[0m' },
        { type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }, { type: 'doc' }] },
      ] },
    })
    expect(out).toEqual([
      { type: 'tool.result', id: 't1', ok: true, content: 'ok' },
      { type: 'tool.result', id: 't2', ok: false, content: 'a\n[image]\nb\n[doc]' },
    ])
  })
  it('truncates huge tool results', () => {
    const [e] = translateFrame({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(200000) }] } })
    expect(e).toMatchObject({ type: 'tool.result', truncated: true })
    expect((e as { content: string }).content.length).toBe(MAX_TOOL_RESULT_CHARS)
    expect(MAX_TOOL_RESULT_CHARS).toBe(65536)
  })
  it('replayed/synthetic user text -> notice without local-command tags', () => {
    const out = translateFrame({ type: 'user', isReplay: true, message: { content: '<local-command-stdout>done</local-command-stdout>' } })
    expect(out).toEqual([{ type: 'notice', level: 'info', text: 'done' }])
    const out2 = translateFrame({ type: 'user', isSynthetic: true, message: { content: [{ type: 'text', text: 'hello' }] } })
    expect(out2).toEqual([{ type: 'notice', level: 'info', text: 'hello' }])
  })
  it('a skill Claude loaded with its Skill tool -> skill.loaded, not a notice', () => {
    // As 2.1.337 sends it, right after the Skill tool's result (spikes/stream-json/logs/p4-skill.jsonl).
    const text = 'Base directory for this skill: D:\\sandbox\\.claude\\skills\\probe-skill\n\n# Probe skill\n\nReply MANGO.\n'
    const out = translateFrame({ type: 'user', parent_tool_use_id: null, isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text }] } })
    expect(out).toEqual([{ type: 'skill.loaded', text: text.trim() }])
  })
  it('our own echoed user message -> nothing', () => {
    expect(translateFrame({ type: 'user', message: { content: 'hi' } })).toEqual([])
  })
  it('task frames -> task', () => {
    expect(translateFrame({ type: 'system', subtype: 'task_started', task_id: 'k', tool_use_id: 'tu', task_type: 'bash', description: 'd' }))
      .toEqual([{ type: 'task', taskId: 'k', toolUseId: 'tu', kind: 'bash', status: 'started', description: 'd' }])
    expect(translateFrame({ type: 'system', subtype: 'task_progress', task_id: 'k', description: 'd2' }))
      .toEqual([{ type: 'task', taskId: 'k', status: 'progress', description: 'd2' }])
    expect(translateFrame({ type: 'system', subtype: 'task_updated', task_id: 'k', patch: { status: 'completed', end_time: 5 } }))
      .toEqual([{ type: 'task', taskId: 'k', status: 'completed' }])
    expect(translateFrame({ type: 'system', subtype: 'task_notification', task_id: 'k', tool_use_id: 'tu', status: 'completed', summary: 's', output_file: 'f' }))
      .toEqual([{ type: 'task', taskId: 'k', toolUseId: 'tu', status: 'completed', summary: 's' }])
  })
  it('task_notification without task_type has no kind', () => {
    const [ev] = translateFrame({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed', summary: 'ok', output_file: 'f' })
    expect(ev).not.toHaveProperty('kind')
    expect(translateFrame({ type: 'system', subtype: 'task_started', task_id: 'b1', task_type: 'local_bash', description: 'd' }))
      .toEqual([{ type: 'task', taskId: 'b1', kind: 'local_bash', status: 'started', description: 'd' }])
  })
  it('background_tasks_changed keeps kind, subagent type, parent and ambient', () => {
    const frame = {
      type: 'system', subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 'b1', task_type: 'local_bash', description: 'npm run dev' },
        { task_id: 'w1', task_type: 'monitor_mcp', description: 'watch', ambient: true },
        { task_id: 'a2', task_type: 'local_agent', subagent_type: 'general-purpose', parent_task_id: 'a1', description: 'x' },
      ],
    }
    const [ev] = translateFrame(frame)
    expect(ev).toEqual({
      type: 'background',
      tasks: [
        { id: 'b1', description: 'npm run dev', kind: 'local_bash' },
        { id: 'w1', description: 'watch', kind: 'monitor_mcp', ambient: true },
        { id: 'a2', description: 'x', kind: 'local_agent', subagentType: 'general-purpose', parentTaskId: 'a1' },
      ],
    })
    expect(Object.keys((ev as { tasks: object[] }).tasks[0])).toEqual(['id', 'description', 'kind'])
  })
  it('background_tasks_changed -> background', () => {
    expect(translateFrame({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a', description: 'x', other: 1 }] }))
      .toEqual([{ type: 'background', tasks: [{ id: 'a', description: 'x' }] }])
  })
  it('notification -> notice with priority mapping and clean text', () => {
    expect(translateFrame({ type: 'system', subtype: 'notification', key: 'k', text: '\u001b[31mbad\u001b[0m', priority: 'high' }))
      .toEqual([{ type: 'notice', level: 'warning', text: 'bad', key: 'k' }])
    expect(translateFrame({ type: 'system', subtype: 'notification', key: 'k', text: 't', priority: 'low' }))
      .toEqual([{ type: 'notice', level: 'notice', text: 't', key: 'k' }])
  })
  it('prompt_suggestion -> suggestion; an empty or missing one is dropped', () => {
    // As 2.1.339 sends it after a turn (FINDINGS #23).
    expect(translateFrame({ type: 'prompt_suggestion', suggestion: 'open the probe-skill SKILL.md', uuid: 'u', session_id: 's' }))
      .toEqual([{ type: 'suggestion', text: 'open the probe-skill SKILL.md' }])
    expect(translateFrame({ type: 'prompt_suggestion', suggestion: '' })).toEqual([])
    expect(translateFrame({ type: 'prompt_suggestion' })).toEqual([])
  })
  it('informational -> notice with level', () => {
    expect(translateFrame({ type: 'system', subtype: 'informational', content: 'c', level: 'suggestion' }))
      .toEqual([{ type: 'notice', level: 'suggestion', text: 'c' }])
  })
  it('status compacting / compact failure', () => {
    expect(translateFrame({ type: 'system', subtype: 'status', status: 'compacting' }))
      .toEqual([{ type: 'notice', level: 'info', text: 'Compacting the conversation…' }])
    expect(translateFrame({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'boom' }))
      .toEqual([{ type: 'notice', level: 'warning', text: 'boom' }])
    expect(translateFrame({ type: 'system', subtype: 'status', status: null })).toEqual([])
  })
  it('status carries the permission mode as a mode event', () => {
    expect(translateFrame({ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits' }))
      .toEqual([{ type: 'mode', permissionMode: 'acceptEdits' }])
    expect(translateFrame({ type: 'system', subtype: 'status', status: 'compacting' }))
      .toEqual([{ type: 'notice', level: 'info', text: 'Compacting the conversation…' }])
  })
  it('api_retry -> notice', () => {
    expect(translateFrame({ type: 'system', subtype: 'api_retry', attempt: 1 }))
      .toEqual([{ type: 'notice', level: 'info', text: 'Retrying the API request…' }])
  })
  it('plugin_install failed -> warning; other statuses ignored', () => {
    expect(translateFrame({ type: 'system', subtype: 'plugin_install', status: 'failed', name: 'p', error: 'e' }))
      .toEqual([{ type: 'notice', level: 'warning', text: 'Plugin p failed to install: e' }])
    expect(translateFrame({ type: 'system', subtype: 'plugin_install', status: 'installed', name: 'p' })).toEqual([])
  })
  it('result -> turn.done', () => {
    expect(translateFrame({ type: 'result', subtype: 'success', total_cost_usd: 0.5 }))
      .toEqual([{ type: 'turn.done', ok: true, error: undefined, costUsd: 0.5 }])
    expect(translateFrame({ type: 'result', subtype: 'error_during_execution', total_cost_usd: 0.1 }))
      .toEqual([{ type: 'turn.done', ok: false, error: 'error_during_execution', costUsd: 0.1 }])
  })
  it('result copies a numeric duration_ms into durationMs, and only then', () => {
    expect(translateFrame({ type: 'result', subtype: 'success', duration_ms: 128000 }))
      .toEqual([{ type: 'turn.done', ok: true, error: undefined, costUsd: undefined, durationMs: 128000 }])
    expect(translateFrame({ type: 'result', subtype: 'success', duration_ms: '5' })[0]).not.toHaveProperty('durationMs')
    expect(translateFrame({ type: 'result', subtype: 'success' })[0]).not.toHaveProperty('durationMs')
  })
  it('unknown or malformed frames -> []', () => {
    for (const f of [null, undefined, 'x', 1, {}, { type: 'mystery' }, { type: 'system' }, { type: 'system', subtype: 'init' },
      { type: 'assistant' }, { type: 'assistant', uuid: 'u', message: {} }, { type: 'user' }, { type: 'command_lifecycle' },
      { type: 'system', subtype: 'background_tasks_changed' }, { type: 'result' }, { type: 'system', subtype: 'task_updated', task_id: 'k' }]) {
      expect(translateFrame(f)).toEqual([])
    }
  })
})
