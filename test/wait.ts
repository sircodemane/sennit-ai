import { onTestFinished } from 'vitest'

const POLL_MS = 20

/**
 * If the current test ends while `isPending()`, it fails with `timed out waiting for ${what}` and `onEnd` runs. Vitest
 * runs `onTestFinished` after a test times out too, and an error thrown there is reported with the test's own, so a
 * test that times out names what it was waiting for. Outside a test (a hook, a helper run at import) it does nothing.
 */
function onTestEnd(what: string, isPending: () => boolean, onEnd: () => void): void {
  try {
    onTestFinished((ctx) => {
      if (!isPending()) return
      onEnd()
      if (ctx.task.result?.state === 'fail') throw new Error(`timed out waiting for ${what}`)
    })
  } catch {
    // not inside a running test
  }
}

/**
 * Polls `get` until it returns a truthy value, and resolves with it. It has no deadline of its own: the test's timeout
 * is the budget, and when the test ends first the test fails naming `what`. `signal` gives up early: the wait rejects
 * with the signal's reason when that is an Error, else with `timed out waiting for ${what}`.
 */
export function waitFor<T>(
  get: () => T | undefined | false | null | Promise<T | undefined | false | null>,
  what: string,
  opts: { signal?: AbortSignal } = {},
): Promise<T> {
  const ended = new AbortController()
  let pending = true
  onTestEnd(what, () => pending, () => ended.abort())
  const signals = opts.signal ? [ended.signal, opts.signal] : [ended.signal]
  const gaveUp = (): Error | undefined => {
    const s = signals.find((x) => x.aborted)
    if (!s) return undefined
    return s.reason instanceof Error && s !== ended.signal ? s.reason : new Error(`timed out waiting for ${what}`)
  }
  return (async () => {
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
}

/** `p`, named: if the test ends while `p` is still pending, the test fails with `timed out waiting for ${what}`. */
export function named<T>(p: Promise<T>, what: string): Promise<T> {
  let pending = true
  onTestEnd(what, () => pending, () => {})
  return p.finally(() => { pending = false })
}
