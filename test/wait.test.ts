import { describe, expect, it } from 'vitest'
import { named, waitFor } from './wait.ts'

describe('waitFor', () => {
  // A wait left pending by a test that passes is given up quietly; vitest would report an unhandled rejection otherwise.
  it('a wait nobody awaits, still pending when a passing test ends, is given up quietly', () => {
    void waitFor(() => false, 'something that never comes')
    void named(new Promise(() => {}), 'a promise that never settles')
    expect(true).toBe(true)
  })

  it('a wait given up through its signal rejects with the signal\'s Error, or names what it waited for', async () => {
    await expect(waitFor(() => false, 'x', { signal: AbortSignal.abort(new Error('the session failed')) })).rejects.toThrow('the session failed')
    await expect(waitFor(() => false, 'the card', { signal: AbortSignal.abort('no reason') })).rejects.toThrow('gave up waiting for the card')
  })

  it('resolves with the first truthy value', async () => {
    let n = 0
    await expect(waitFor(() => (++n >= 3 ? n : undefined), 'three polls')).resolves.toBe(3)
  })
})
