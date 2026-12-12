/**
 * Groups pokes per key into batches: a batch fires once its key has been quiet for `quietMs`, and never later than
 * `maxWaitMs` after its first poke. It fires once, on its timer or when `flush()` fires every waiting batch at once
 * (never inside `poke`), and then the key is forgotten.
 */
export class Batcher {
  private readonly o: { quietMs: number; maxWaitMs: number; fire(key: string): void }
  private readonly batches = new Map<string, { first: number; timer: ReturnType<typeof setTimeout> }>()

  constructor(o: { quietMs: number; maxWaitMs: number; fire(key: string): void }) {
    this.o = o
  }

  poke(key: string): void {
    const now = Date.now()
    const b = this.batches.get(key)
    if (b) clearTimeout(b.timer)
    const first = b?.first ?? now
    const wait = Math.max(0, Math.min(this.o.quietMs, this.o.maxWaitMs - (now - first)))
    const timer = setTimeout(() => {
      this.batches.delete(key)
      this.o.fire(key)
    }, wait)
    this.batches.set(key, { first, timer })
  }

  cancel(key: string): void {
    const b = this.batches.get(key)
    if (!b) return
    clearTimeout(b.timer)
    this.batches.delete(key)
  }

  cancelAll(): void {
    for (const key of [...this.batches.keys()]) this.cancel(key)
  }

  /** How many keys have a batch waiting. */
  pending(): number {
    return this.batches.size
  }

  /** Fires every waiting batch now, as if its quiet period were over. */
  flush(): void {
    for (const key of [...this.batches.keys()]) {
      this.cancel(key)
      this.o.fire(key)
    }
  }
}
