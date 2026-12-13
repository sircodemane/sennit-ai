import { randomUUID } from 'node:crypto'
import type { PluginAsk } from '../../shared/plugins.ts'
import type { ServerEvent } from '../../shared/types.ts'
import { InboxGone } from '../sessions/inbox.ts'

type Answer = { allow: boolean; always: boolean }
type Entry = { ask: PluginAsk; resolve(a: Answer): void }

/** Every plugin's open asks. The first answer wins; later ones, and answers to withdrawn asks, get InboxGone. */
export class PluginAsks {
  private readonly entries = new Map<string, Entry>()

  private readonly broadcast: (e: ServerEvent) => void

  constructor(broadcast: (e: ServerEvent) => void) {
    this.broadcast = broadcast
  }

  ask(a: Omit<PluginAsk, 'id' | 'createdAt'>): Promise<Answer> {
    const ask: PluginAsk = { ...a, id: randomUUID(), createdAt: new Date().toISOString() }
    return new Promise((resolve) => {
      this.entries.set(ask.id, { ask, resolve })
      this.broadcast({ type: 'plugin.ask.opened', ask })
    })
  }

  answer(id: string, a: Answer): void {
    const entry = this.entries.get(id)
    if (!entry) throw new InboxGone()
    this.entries.delete(id)
    entry.resolve(a)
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
