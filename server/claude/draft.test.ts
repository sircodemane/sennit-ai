import { describe, expect, it } from 'vitest'
import { DraftTracker } from './draft.ts'

const ev = (event: Record<string, any>, extra: Record<string, any> = {}) =>
  ({ type: 'stream_event', event, api_message_id: 'm1', parent_tool_use_id: null, ...extra })
const start = (index = 0, extra: Record<string, any> = {}) => ev({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, extra)
const delta = (text: string, index = 0, extra: Record<string, any> = {}) => ev({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }, extra)

describe('DraftTracker', () => {
  it('starts a draft on a text block and grows it on each text delta', () => {
    const t = new DraftTracker()
    expect(t.onFrame(start(1))).toBeUndefined()
    expect(t.onFrame(delta('Hel', 1))).toEqual({ messageId: 'm1', index: 1, text: 'Hel' })
    const last = t.onFrame(delta('lo', 1))
    expect(last).toEqual({ messageId: 'm1', index: 1, text: 'Hello' })
    expect(t.current).toEqual(last)
  })

  it('ignores thinking, tool input and subagent frames', () => {
    const t = new DraftTracker()
    expect(t.onFrame(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } }))).toBeUndefined()
    expect(t.onFrame(ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{' } }))).toBeUndefined()
    expect(t.onFrame(start(0, { parent_tool_use_id: 'toolu_1' }))).toBeUndefined()
    expect(t.onFrame(delta('x', 0, { parent_tool_use_id: 'toolu_1' }))).toBeUndefined()
    expect(t.current).toBeNull()
  })

  it('clears on the finished assistant frame of the same message', () => {
    const t = new DraftTracker()
    t.onFrame(start())
    t.onFrame(delta('Hello'))
    expect(t.onFrame({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Hello' }] }, parent_tool_use_id: null })).toBeNull()
    expect(t.current).toBeNull()
    expect(t.onFrame(ev({ type: 'content_block_stop', index: 0 }))).toBeUndefined()
  })

  it('clears on content_block_stop, result and idle', () => {
    const clears: Record<string, any>[] = [
      ev({ type: 'content_block_stop', index: 0 }),
      { type: 'result', subtype: 'success' },
      { type: 'system', subtype: 'session_state_changed', state: 'idle' },
    ]
    for (const frame of clears) {
      const t = new DraftTracker()
      t.onFrame(start())
      t.onFrame(delta('Hi'))
      expect(t.onFrame(frame)).toBeNull()
    }
  })

  it('a new message starts a new draft', () => {
    const t = new DraftTracker()
    t.onFrame(start())
    t.onFrame(delta('one'))
    t.onFrame(ev({ type: 'content_block_stop', index: 0 }))
    t.onFrame(start(0, { api_message_id: 'm2' }))
    expect(t.onFrame(delta('two', 0, { api_message_id: 'm2' }))).toEqual({ messageId: 'm2', index: 0, text: 'two' })
  })

  it('returns a new object on every change', () => {
    const t = new DraftTracker()
    t.onFrame(start())
    const a = t.onFrame(delta('a'))
    const b = t.onFrame(delta('b'))
    expect(b).not.toBe(a)
  })

  it('ignores a text block whose message id is missing or not a string', () => {
    for (const id of [undefined, null, '', 7]) {
      const t = new DraftTracker()
      expect(t.onFrame(start(0, { api_message_id: id }))).toBeUndefined()
      expect(t.onFrame(delta('Hi', 0, { api_message_id: id }))).toBeUndefined()
      expect(t.current).toBeNull()
    }
  })

  it('strips escape codes from the draft text, even one split across deltas', () => {
    const t = new DraftTracker()
    t.onFrame(start())
    expect(t.onFrame(delta('Hi \u001b[3'))?.text).not.toContain('\u001b')
    expect(t.onFrame(delta('1mred\u001b[0m!'))?.text).toBe('Hi red!')
    expect(t.current?.text).toBe('Hi red!')
  })
})
