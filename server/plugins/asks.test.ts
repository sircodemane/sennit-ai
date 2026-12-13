import { describe, expect, it } from 'vitest'
import type { ServerEvent } from '../../shared/types.ts'
import type { PluginAsk } from '../../shared/plugins.ts'
import { InboxGone } from '../sessions/inbox.ts'
import { PluginAsks } from './asks.ts'

const base: Omit<PluginAsk, 'id' | 'createdAt'> = { pluginId: 'p1', pluginName: 'Diff viewer', ability: 'files.read', what: 'read src/app.ts' }

function make() {
  const events: ServerEvent[] = []
  return { events, asks: new PluginAsks((e) => events.push(e)) }
}

describe('PluginAsks', () => {
  it('broadcasts an opened ask and stays pending', async () => {
    const { asks, events } = make()
    let settled = false
    void asks.ask(base).then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'plugin.ask.opened', ask: { ...base } })
    expect(asks.list()).toHaveLength(1)
  })

  it('answer resolves the ask and broadcasts closed; a second answer throws InboxGone', async () => {
    const { asks, events } = make()
    const p = asks.ask(base)
    const id = asks.list()[0].id
    asks.answer(id, { allow: true, always: false })
    expect(await p).toEqual({ allow: true, always: false })
    expect(events[1]).toEqual({ type: 'plugin.ask.closed', id })
    expect(() => asks.answer(id, { allow: false, always: false })).toThrow(InboxGone)
  })

  it('withdrawFor denies and closes only that plugin', async () => {
    const { asks, events } = make()
    const a = asks.ask(base)
    void asks.ask({ ...base, pluginId: 'p2' })
    asks.withdrawFor('p1')
    expect(await a).toEqual({ allow: false, always: false })
    expect(events.filter((e) => e.type === 'plugin.ask.closed')).toHaveLength(1)
    expect(asks.list().map((x) => x.pluginId)).toEqual(['p2'])
  })

  it('lists oldest first', () => {
    const { asks } = make()
    void asks.ask({ ...base, what: 'one' })
    void asks.ask({ ...base, what: 'two' })
    expect(asks.list().map((x) => x.what)).toEqual(['one', 'two'])
  })
})
