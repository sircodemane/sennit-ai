import type { Draft } from '../../shared/types.ts'
import { stripAnsi } from './sanitize.ts'

type Frame = Record<string, any>

const str = (v: unknown): v is string => typeof v === 'string'

/** Follows the top-level text block being written, from the partial-message stream frames. */
export class DraftTracker {
  #draft: Draft | null = null
  /** The draft's text as Claude sent it. An escape code can be split across deltas, so the whole text is stripped. */
  #raw = ''
  /** True once the current draft has been reported with text, so a clear must be reported too. */
  #shown = false

  get current(): Draft | null {
    return this.#draft
  }

  /** A new Draft on change, null when a reported draft ends, undefined when nothing changed. */
  onFrame(frame: Frame): Draft | null | undefined {
    if (str(frame.parent_tool_use_id)) return undefined
    switch (frame.type) {
      case 'stream_event': return this.#onStreamEvent(frame)
      case 'assistant': {
        const content = frame.message?.content
        const d = this.#draft
        if (d && frame.message?.id === d.messageId && Array.isArray(content) && content.some((b: any) => b?.type === 'text')) return this.#clear()
        return undefined
      }
      case 'result': return this.#clear()
      case 'system': return frame.subtype === 'session_state_changed' && frame.state === 'idle' ? this.#clear() : undefined
      default: return undefined
    }
  }

  #onStreamEvent(frame: Frame): Draft | null | undefined {
    const event = frame.event
    if (!event || typeof event !== 'object') return undefined
    const d = this.#draft
    const same = d !== null && d.messageId === frame.api_message_id && d.index === event.index
    if (event.type === 'content_block_start' && event.content_block?.type === 'text') {
      // Without a message id the finished text can't be matched to the draft: show no draft rather than two rows.
      const messageId = frame.api_message_id
      if (!str(messageId) || messageId === '') return undefined
      this.#raw = str(event.content_block.text) ? event.content_block.text : ''
      this.#draft = { messageId, index: event.index, text: stripAnsi(this.#raw) }
      this.#shown = this.#raw !== ''
      return this.#raw !== '' ? this.#draft : undefined
    }
    if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && same && str(event.delta.text)) {
      this.#raw += event.delta.text
      this.#draft = { ...d!, text: stripAnsi(this.#raw) }
      this.#shown = true
      return this.#draft
    }
    if (event.type === 'content_block_stop' && same) return this.#clear()
    return undefined
  }

  #clear(): null | undefined {
    const shown = this.#shown
    this.#draft = null
    this.#raw = ''
    this.#shown = false
    return shown ? null : undefined
  }
}
