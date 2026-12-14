import { useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import type { Draft } from '../../shared/types.ts'

/** The clock and timer behind a cadence, so tests can move time and fire a wait's end by hand. */
export type CadenceClock = {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const realClock: CadenceClock = {
  now: () => performance.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** The shortest wait between two draft texts shown, in ms. */
export const MIN_WAIT_MS = 50
/** The wait is at least this many times as long as the last draft render, so rendering takes at most 1/3 of the time. */
export const RENDER_FACTOR = 3

const sameBlock = (a: Draft, b: Draft) => a.messageId === b.messageId && a.index === b.index

/**
 * Chooses which draft text to render, so a long draft, whose Markdown render grows slow, does not take the whole main
 * thread. A new draft shows at once; after that the text shown changes at most once every
 * max(MIN_WAIT_MS, RENDER_FACTOR × the last render's duration). A text that arrives sooner is held, and the latest one
 * held is shown when the wait ends (`onChange` asks for a render then). A new draft (another message or block), or the
 * draft going away, starts over.
 */
export class DraftCadence {
  private readonly clock: CadenceClock
  private readonly onChange: () => void
  private shown: Draft | undefined
  private shownAt = 0
  private held: Draft | undefined
  private timer: unknown = undefined
  private lastRenderMs = 0

  constructor(clock: CadenceClock, onChange: () => void) {
    this.clock = clock
    this.onChange = onChange
  }

  /** How long the shown text stays before the next one may replace it. */
  get waitMs(): number {
    return Math.max(MIN_WAIT_MS, RENDER_FACTOR * this.lastRenderMs)
  }

  /** Takes the latest draft and gives the one to render now. Giving the same draft again changes nothing. */
  offer(draft: Draft | undefined): Draft | undefined {
    if (!draft) {
      this.reset()
      return undefined
    }
    const shown = this.shown
    if (draft === shown) return shown
    if (!shown || !sameBlock(shown, draft)) {
      this.reset()
      this.show(draft)
      return draft
    }
    const now = this.clock.now()
    if (this.timer === undefined && now - this.shownAt >= this.waitMs) {
      this.show(draft)
      return draft
    }
    this.held = draft
    if (this.timer === undefined) this.timer = this.clock.set(() => this.waitEnded(), this.shownAt + this.waitMs - now)
    return shown
  }

  /** How long the last shown draft took to render, in ms. */
  rendered(ms: number): void {
    this.lastRenderMs = ms
  }

  /** Forgets the draft and any held text, and cancels the wait. */
  reset(): void {
    if (this.timer !== undefined) this.clock.clear(this.timer)
    this.timer = undefined
    this.shown = undefined
    this.held = undefined
    this.lastRenderMs = 0
  }

  private show(draft: Draft): void {
    this.shown = draft
    this.shownAt = this.clock.now()
  }

  private waitEnded(): void {
    this.timer = undefined
    const held = this.held
    this.held = undefined
    if (!held) return
    this.show(held)
    this.onChange()
  }
}

/**
 * The draft to render for the latest `draft`, at the cadence above. A render's duration is measured from the start of
 * the render that showed a new text to the layout effect after its commit, which covers the draft row's Markdown.
 */
export function useDraftCadence(draft: Draft | undefined, clock: CadenceClock = realClock): Draft | undefined {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const ref = useRef<DraftCadence | null>(null)
  ref.current ??= new DraftCadence(clock, rerender)
  const cadence = ref.current
  const started = clock.now()
  const shown = cadence.offer(draft)
  const measured = useRef<Draft | undefined>(undefined)
  useLayoutEffect(() => {
    if (shown === measured.current) return
    measured.current = shown
    if (shown) cadence.rendered(clock.now() - started)
  })
  useEffect(() => () => cadence.reset(), [cadence])
  return shown
}
