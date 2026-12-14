import { describe, expect, it } from 'vitest'
import type { ServerEvent } from '../../shared/types.ts'
import type { PluginAsk } from '../../shared/plugins.ts'
import { InboxGone } from '../sessions/inbox.ts'
import { AlwaysNotOffered, PluginAsks, type AskRequest } from './asks.ts'

const shown: Omit<PluginAsk, 'id' | 'createdAt'> = {
  pluginId: 'p1',
  pluginName: 'Diff viewer',
  ability: 'files.read',
  what: 'read src/app.ts',
  detail: null,
  allowAlways: true,
}
const base: AskRequest = { ...shown, projectId: 'proj1' }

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
    expect(events[0]).toMatchObject({ type: 'plugin.ask.opened', ask: { ...shown } })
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

  it('an identical pending ask is joined: one opened event, one entry, and the answer resolves both callers', async () => {
    const { asks, events } = make()
    const first = asks.ask(base)
    const second = asks.ask({ ...base })
    expect(events.filter((e) => e.type === 'plugin.ask.opened')).toHaveLength(1)
    expect(asks.list()).toHaveLength(1)
    asks.answer(asks.list()[0].id, { allow: true, always: false })
    expect(await first).toEqual({ allow: true, always: false })
    expect(await second).toEqual({ allow: true, always: false })
    expect(events.filter((e) => e.type === 'plugin.ask.closed')).toHaveLength(1)
    expect(asks.list()).toEqual([])
  })

  it('a different what, ability or plugin still opens its own ask', () => {
    const { asks, events } = make()
    void asks.ask(base)
    void asks.ask({ ...base, what: 'read src/other.ts' })
    void asks.ask({ ...base, ability: 'data' })
    void asks.ask({ ...base, pluginId: 'p2' })
    expect(events.filter((e) => e.type === 'plugin.ask.opened')).toHaveLength(4)
    expect(asks.list()).toHaveLength(4)
  })

  it('two asks differing only in detail do not join', () => {
    const { asks, events } = make()
    void asks.ask({ ...base, detail: 'It changed these since you last allowed it: Makefile' })
    void asks.ask({ ...base, detail: 'It changed these since you last allowed it: Makefile, build.sh' })
    void asks.ask({ ...base })
    expect(events.filter((e) => e.type === 'plugin.ask.opened')).toHaveLength(3)
    expect(asks.list()).toHaveLength(3)
  })

  it('refuses always on an ask that does not offer it, and the ask stays open', async () => {
    const { asks, events } = make()
    let settled = false
    void asks.ask({ ...base, detail: 'This file runs when you commit.', allowAlways: false }).then(() => { settled = true })
    const id = asks.list()[0].id
    expect(() => asks.answer(id, { allow: true, always: true })).toThrow(AlwaysNotOffered)
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(asks.list().map((a) => a.id)).toEqual([id])
    expect(events.filter((e) => e.type === 'plugin.ask.closed')).toHaveLength(0)
    asks.answer(id, { allow: true, always: false })
    expect(asks.list()).toEqual([])
  })

  it('the same ask about another project opens its own card, and one answer settles only its project', async () => {
    const { asks, events } = make()
    const here = asks.ask(base)
    let thereSettled = false
    void asks.ask({ ...base, projectId: 'proj2' }).then(() => { thereSettled = true })
    expect(events.filter((e) => e.type === 'plugin.ask.opened')).toHaveLength(2)
    expect(asks.list()).toHaveLength(2)
    asks.answer(asks.list()[0].id, { allow: true, always: false })
    expect(await here).toEqual({ allow: true, always: false })
    await Promise.resolve()
    expect(thereSettled).toBe(false)
    expect(asks.list()).toHaveLength(1)
  })

  it('the card shows the ask, not the project', () => {
    const { asks } = make()
    void asks.ask(base)
    expect(asks.list()[0]).not.toHaveProperty('projectId')
  })

  it('withdrawFor denies every joined caller', async () => {
    const { asks } = make()
    const first = asks.ask(base)
    const second = asks.ask(base)
    asks.withdrawFor('p1')
    expect(await first).toEqual({ allow: false, always: false })
    expect(await second).toEqual({ allow: false, always: false })
  })

  it('a caller that goes away is denied; the ask stays while another caller waits', async () => {
    const { asks, events } = make()
    const gone = new AbortController()
    const first = asks.ask(base, gone.signal)
    const second = asks.ask(base)
    gone.abort()
    expect(await first).toEqual({ allow: false, always: false })
    expect(asks.list()).toHaveLength(1)
    expect(events.filter((e) => e.type === 'plugin.ask.closed')).toHaveLength(0)
    asks.answer(asks.list()[0].id, { allow: true, always: false })
    expect(await second).toEqual({ allow: true, always: false })
  })

  it('withdraws an ask when its last caller goes away; a late answer gets InboxGone', async () => {
    const { asks, events } = make()
    const one = new AbortController()
    const two = new AbortController()
    const first = asks.ask(base, one.signal)
    const second = asks.ask(base, two.signal)
    const id = asks.list()[0].id
    one.abort()
    two.abort()
    expect(await first).toEqual({ allow: false, always: false })
    expect(await second).toEqual({ allow: false, always: false })
    expect(asks.list()).toEqual([])
    expect(events.filter((e) => e.type === 'plugin.ask.closed')).toEqual([{ type: 'plugin.ask.closed', id }])
    expect(() => asks.answer(id, { allow: true, always: true })).toThrow(InboxGone)
  })

  it('denies a caller already gone without opening an ask', async () => {
    const { asks, events } = make()
    const gone = new AbortController()
    gone.abort()
    expect(await asks.ask(base, gone.signal)).toEqual({ allow: false, always: false })
    expect(asks.list()).toEqual([])
    expect(events).toEqual([])
  })

  it('lists oldest first', () => {
    const { asks } = make()
    void asks.ask({ ...base, what: 'one' })
    void asks.ask({ ...base, what: 'two' })
    expect(asks.list().map((x) => x.what)).toEqual(['one', 'two'])
  })
})
