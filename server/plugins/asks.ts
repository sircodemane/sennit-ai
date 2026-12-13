import { randomUUID } from 'node:crypto'
import type { PluginAsk } from '../../shared/plugins.ts'
import type { ServerEvent } from '../../shared/types.ts'
import { InboxGone } from '../sessions/inbox.ts'

type Answer = { allow: boolean; always: boolean }
type Entry = { ask: PluginAsk; resolvers: ((a: Answer) => void)[] }

/**
 * Every plugin's open asks. An ask identical to a pending one (same plugin, ability and what) joins it rather than
 * opening another: a rebuilt frame asking again shows one card, and its answer settles every caller. The first
 * answer wins; later ones, and answers to withdrawn asks, get InboxGone.
 */
export class PluginAsks {
  private readonly entries = new Map<string, Entry>()

  private readonly broadcast: (e: ServerEvent) => void

  constructor(broadcast: (e: ServerEvent) => void) {
    this.broadcast = broadcast
  }

  ask(a: Omit<PluginAsk, 'id' | 'createdAt'>): Promise<Answer> {
    const same = [...this.entries.values()].find(
      (e) => e.ask.pluginId === a.pluginId && e.ask.ability === a.ability && e.ask.what === a.what,
    )
    if (same) return new Promise((resolve) => same.resolvers.push(resolve))
    const ask: PluginAsk = { ...a, id: randomUUID(), createdAt: new Date().toISOString() }
    return new Promise((resolve) => {
      this.entries.set(ask.id, { ask, resolvers: [resolve] })
      this.broadcast({ type: 'plugin.ask.opened', ask })
    })
  }

  answer(id: string, a: Answer): void {
    const entry = this.entries.get(id)
    if (!entry) throw new InboxGone()
    this.entries.delete(id)
    for (const resolve of entry.resolvers) resolve(a)
    this.broadcast({ type: 'plugin.ask.closed', id })
  }

  /** Denies and closes every open ask of one plugin. */
  withdrawFor(pluginId: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.ask.pluginId === pluginId) this.answer(entry.ask.id, { allow: false, always: false })
    }
  }

  /** Oldest first. */
  list(): PluginAsk[] {
    return [...this.entries.values()].map((e) => e.ask)
  }
}
