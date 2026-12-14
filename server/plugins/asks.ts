import { randomUUID } from 'node:crypto'
import type { PluginAsk } from '../../shared/plugins.ts'
import type { ServerEvent } from '../../shared/types.ts'
import { InboxGone } from '../sessions/inbox.ts'

type Answer = { allow: boolean; always: boolean }
type Resolve = (a: Answer) => void
type Entry = { ask: PluginAsk; projectId: string; resolvers: Resolve[] }
/** What a call asks the person, and the project it would act on (part of what makes two asks the same, not shown). */
export type AskRequest = Omit<PluginAsk, 'id' | 'createdAt'> & { projectId: string }

const DENIED: Answer = { allow: false, always: false }

/** An answer of always to an ask that doesn't offer it (a hook write). */
export class AlwaysNotOffered extends Error {
  constructor() {
    super("This ask can't be always allowed.")
  }
}

/**
 * Every plugin's open asks. An ask identical to a pending one (same plugin, project, ability, what and detail) joins it rather than
 * opening another: a rebuilt frame asking again shows one card, and its answer settles every caller. The first
 * answer wins; later ones, and answers to withdrawn asks, get InboxGone. A caller whose signal aborts (its page went
 * away) is denied and leaves; an ask with no caller left is withdrawn.
 */
export class PluginAsks {
  private readonly entries = new Map<string, Entry>()

  private readonly broadcast: (e: ServerEvent) => void

  constructor(broadcast: (e: ServerEvent) => void) {
    this.broadcast = broadcast
  }

  ask(request: AskRequest, signal?: AbortSignal): Promise<Answer> {
    if (signal?.aborted) return Promise.resolve(DENIED)
    const { projectId, ...a } = request
    let entry = [...this.entries.values()].find(
      (e) =>
        e.ask.pluginId === a.pluginId &&
        e.projectId === projectId &&
        e.ask.ability === a.ability &&
        e.ask.what === a.what &&
        e.ask.detail === a.detail,
    )
    const opened = entry === undefined
    if (entry === undefined) {
      const ask: PluginAsk = { ...a, id: randomUUID(), createdAt: new Date().toISOString() }
      entry = { ask, projectId, resolvers: [] }
      this.entries.set(ask.id, entry)
    }
    const joined = entry
    const answer = new Promise<Answer>((resolve) => {
      joined.resolvers.push(resolve)
      signal?.addEventListener('abort', () => this.leave(joined, resolve), { once: true })
    })
    if (opened) this.broadcast({ type: 'plugin.ask.opened', ask: joined.ask })
    return answer
  }

  /** One caller goes away: it is denied, and an ask nobody waits on any more is withdrawn. */
  private leave(entry: Entry, resolve: Resolve): void {
    const i = entry.resolvers.indexOf(resolve)
    if (i === -1 || this.entries.get(entry.ask.id) !== entry) return // already answered
    entry.resolvers.splice(i, 1)
    resolve(DENIED)
    if (entry.resolvers.length > 0) return
    this.entries.delete(entry.ask.id)
    this.broadcast({ type: 'plugin.ask.closed', id: entry.ask.id })
  }

  answer(id: string, a: Answer): void {
    const entry = this.entries.get(id)
    if (!entry) throw new InboxGone()
    if (a.always && !entry.ask.allowAlways) throw new AlwaysNotOffered() // the ask stays open for a proper answer
    this.entries.delete(id)
    for (const resolve of entry.resolvers) resolve(a)
    this.broadcast({ type: 'plugin.ask.closed', id })
  }

  /** Denies and closes every open ask of one plugin. */
  withdrawFor(pluginId: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.ask.pluginId === pluginId) this.answer(entry.ask.id, DENIED)
    }
  }

  /** Oldest first. */
  list(): PluginAsk[] {
    return [...this.entries.values()].map((e) => e.ask)
  }
}
