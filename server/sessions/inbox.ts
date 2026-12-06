import type { Decision, DecisionAnswer } from '../../shared/types.ts'

export class InboxGone extends Error {
  constructor(message = 'already answered or withdrawn') {
    super(message)
    this.name = 'InboxGone'
  }
}

type Entry = { decision: Decision; answer(a: DecisionAnswer): void }

/** Every session's open decisions. The first answer wins; later ones, and answers to withdrawn decisions, get InboxGone. */
export class Inbox {
  private readonly entries = new Map<string, Entry>()

  open(d: Decision, answer: (a: DecisionAnswer) => void): void {
    this.entries.set(d.id, { decision: d, answer })
  }

  close(id: string): void {
    this.entries.delete(id)
  }

  answer(id: string, a: DecisionAnswer): void {
    const entry = this.entries.get(id)
    if (!entry) throw new InboxGone()
    this.entries.delete(id)
    entry.answer(a)
  }

  /** Oldest first. */
  list(): Decision[] {
    return [...this.entries.values()].map((e) => e.decision).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  countFor(sessionId: string): number {
    let n = 0
    for (const e of this.entries.values()) if (e.decision.sessionId === sessionId) n++
    return n
  }
}
