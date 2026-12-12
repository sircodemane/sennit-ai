import { onTestFinished } from 'vitest'

const POLL_MS = 20

/** True whether the test timed out or failed for another reason while the wait was pending. */
const stillWaiting = (what: string) => `still waiting for ${what} when the test ended`

/**
 * If the current test ends while `isPending()`, `onEnd` runs, and a failing test (one that timed out, or failed for
 * another reason) also fails with `still waiting for ${what} when the test ended`: vitest runs `onTestFinished` after
 * a test times out too, and reports an error thrown there with the test's own. Called from a test or from its
 * `beforeEach`/`afterEach`, it hooks that test. From `beforeAll`/`afterAll` or at import there is no current test: it
 * does nothing, and the wait simply has no end of its own.
 */
function onTestEnd(what: string, isPending: () => boolean, onEnd: () => void): void {
  try {
    onTestFinished((ctx) => {
      if (!isPending()) return
      onEnd()
      if (ctx.task.result?.state === 'fail') throw new Error(stillWaiting(what))
    })
  } catch {
    // no current test
  }
}

/**
 * Polls `get` until it returns a truthy value, and resolves with it. It has no deadline of its own: the test's timeout
 * is the budget, and when the test ends first the wait is given up; a failing test names `what`. A wait still pending
 * when its test ends rejects quietly (marked handled), so one nobody awaits doesn't surface as an unhandled rejection.
 * `signal` gives up early: the wait rejects with the signal's reason when that is an Error, else names `what`.
 */
export function waitFor<T>(
  get: () => T | undefined | false | null | Promise<T | undefined | false | null>,
  what: string,
  opts: { signal?: AbortSignal } = {},
): Promise<T> {
  const ended = new AbortController()
  let pending = true
  let result: Promise<T> | undefined
  onTestEnd(what, () => pending, () => {
    void result?.catch(() => {}) // the test is over: the failure, if any, is the test's own
    ended.abort()
  })
  const gaveUp = (): Error | undefined => {
    if (ended.signal.aborted) return new Error(stillWaiting(what))
    const s = opts.signal
    if (!s?.aborted) return undefined
    return s.reason instanceof Error ? s.reason : new Error(`gave up waiting for ${what}`)
  }
  result = (async () => {
    try {
      for (;;) {
        const stop = gaveUp()
        if (stop) throw stop
        const v = await get()
        if (v) return v
        await new Promise((r) => setTimeout(r, POLL_MS))
      }
    } finally {
      pending = false
    }
  })()
  return result
}

/** `p`, named: if the test fails while `p` is still pending, it fails with `still waiting for ${what} when the test ended`. */
export function named<T>(p: Promise<T>, what: string): Promise<T> {
  let pending = true
  onTestEnd(what, () => pending, () => {})
  return p.finally(() => { pending = false })
}
