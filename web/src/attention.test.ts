// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision, Settings } from '../../shared/types.ts'
import { attentionCount, titleFor, watchAttention } from './attention.ts'
import { featureView, task } from './test/features.ts'
import { handleServerEvent, initialState, useSennit } from './store.ts'

vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), get: vi.fn(), post: vi.fn(() => Promise.resolve()) }))

const settings = (desktop: boolean) => ({ notifications: { desktop } }) as Settings
const dec = (id: string): Decision => ({ id, sessionId: 's1', createdAt: 't', kind: 'permission', toolName: 'Bash', input: {} })
const snapshot = (decisions: Decision[], desktop = true) =>
  handleServerEvent({
    type: 'snapshot',
    snapshot: { projects: [], sessions: [{ id: 's1', title: 'Sess' } as never], decisions, settings: settings(desktop), health: {} as never, homeDir: '/home/me', features: [], plugins: [], pluginAsks: [], drafts: {} },
  })

const created: { text: string; onclick?: () => void }[] = []
let stop: (() => void) | undefined

function setup(hidden: boolean, permission: NotificationPermission = 'granted') {
  class FakeNotification {
    static permission = permission
    onclick?: () => void
    close = vi.fn()
    text: string
    constructor(text: string) {
      this.text = text
      created.push(this)
    }
  }
  vi.stubGlobal('Notification', FakeNotification)
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
}

beforeEach(() => {
  created.length = 0
  useSennit.setState({ ...initialState })
})
afterEach(() => {
  stop?.()
  vi.unstubAllGlobals()
})

describe('titleFor', () => {
  it('shows the count only when something is open', () => {
    expect(titleFor(0)).toBe('Sennit')
    expect(titleFor(3)).toBe('(3) Sennit')
  })
})

describe('attentionCount', () => {
  it('counts decisions and feature cards, and the title follows feature changes', () => {
    setup(false)
    stop = watchAttention()
    snapshot([dec('a')])
    expect(document.title).toBe('(1) Sennit')
    handleServerEvent({ type: 'feature.updated', feature: featureView({ phase: 'plan_review', tasks: [task()] }) })
    expect(attentionCount(useSennit.getState())).toBe(2)
    expect(document.title).toBe('(2) Sennit')
    expect(created).toHaveLength(0)
  })
})

describe('watchAttention', () => {
  it('keeps document.title current', () => {
    setup(false)
    stop = watchAttention()
    snapshot([dec('a'), dec('b')])
    expect(document.title).toBe('(2) Sennit')
    handleServerEvent({ type: 'decision.closed', id: 'a' })
    handleServerEvent({ type: 'decision.closed', id: 'b' })
    expect(document.title).toBe('Sennit')
  })

  it('notifies for a decision opened after the snapshot while hidden, not for those open at load or reconnect', () => {
    setup(true)
    stop = watchAttention()
    snapshot([dec('old')])
    expect(created).toHaveLength(0)
    handleServerEvent({ type: 'decision.opened', decision: dec('new') })
    expect(created.map((n) => n.text)).toEqual(['Sess: Bash needs you'])
    snapshot([dec('old'), dec('new'), dec('missed')])
    expect(created).toHaveLength(1)
  })

  it('does not notify while visible', () => {
    setup(false)
    stop = watchAttention()
    snapshot([])
    handleServerEvent({ type: 'decision.opened', decision: dec('a') })
    expect(created).toHaveLength(0)
  })

  it('does not notify with the setting off', () => {
    setup(true)
    stop = watchAttention()
    snapshot([], false)
    handleServerEvent({ type: 'decision.opened', decision: dec('b') })
    expect(created).toHaveLength(0)
  })

  it('does not notify without permission', () => {
    setup(true, 'denied')
    stop = watchAttention()
    snapshot([])
    handleServerEvent({ type: 'decision.opened', decision: dec('c') })
    expect(created).toHaveLength(0)
  })

  it('clicking the notification selects the session', () => {
    setup(true)
    stop = watchAttention()
    snapshot([])
    handleServerEvent({ type: 'decision.opened', decision: dec('a') })
    vi.spyOn(window, 'focus').mockImplementation(() => undefined)
    created[0]?.onclick?.()
    expect(useSennit.getState().selectedSessionId).toBe('s1')
  })

  it('tolerates a browser without Notification', () => {
    setup(true)
    vi.stubGlobal('Notification', undefined)
    stop = watchAttention()
    snapshot([])
    expect(() => handleServerEvent({ type: 'decision.opened', decision: dec('b') })).not.toThrow()
  })
})

describe('attentionCount plugin asks', () => {
  it('counts plugin asks with decisions', () => {
    const ask = { id: 'k', pluginId: 'a', pluginName: 'A', ability: 'files.read', what: 'read x', detail: null, allowAlways: true, createdAt: 't' } as const
    expect(attentionCount({ ...initialState, decisions: [dec('d1')], pluginAsks: [ask, { ...ask, id: 'k2' }] })).toBe(3)
  })
})
