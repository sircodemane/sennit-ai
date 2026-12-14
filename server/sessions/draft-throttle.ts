import type { Draft } from '../../shared/types.ts'

/** The clock behind a throttle, so tests can fire a window's end by hand instead of waiting. */
export type Timers = { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * Limits how often one session's draft is sent. The first `update` goes at once and opens a window of `intervalMs`;
 * later updates in the window only replace the held draft. At the window's end the held draft, if any, is sent and
 * opens a new window; otherwise the window just closes.
 */
export class DraftThrottle {
  private readonly send: (draft: Draft | null) => void
  private readonly intervalMs: number
  private readonly timers: Timers
  private latest: Draft | null = null
  private held: Draft | null = null
  private timer: unknown = undefined
  private windowOpen = false
  private sentSinceClear = false

  constructor(send: (draft: Draft | null) => void, intervalMs = 50, timers: Timers = realTimers) {
    this.send = send
    this.intervalMs = intervalMs
    this.timers = timers
  }

  /** The latest draft given to `update`, `null` after `clear`. */
  get current(): Draft | null {
    return this.latest
  }

  update(draft: Draft): void {
    this.latest = draft
    if (this.windowOpen) {
      this.held = draft
      return
    }
    this.sendNow(draft)
  }

  /** Sends a held draft now and closes the window. */
  flush(): void {
    this.closeWindow()
    const held = this.held
    this.held = null
    if (held) this.send(held)
  }

  /** Forgets the draft; tells the listener (`null`) only if it was sent a draft since the last clear. */
  clear(): void {
    this.closeWindow()
    this.held = null
    this.latest = null
    if (this.sentSinceClear) {
      this.sentSinceClear = false
      this.send(null)
    }
  }

  private sendNow(draft: Draft): void {
    this.sentSinceClear = true
    this.windowOpen = true
    this.timer = this.timers.set(() => this.windowEnded(), this.intervalMs)
    this.send(draft)
  }

  private windowEnded(): void {
    this.timer = undefined
    this.windowOpen = false
    const held = this.held
    this.held = null
    if (held) this.sendNow(held)
  }

  private closeWindow(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer)
    this.timer = undefined
    this.windowOpen = false
  }
}
