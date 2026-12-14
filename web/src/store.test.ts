import { describe, expect, it } from 'vitest'
import { applyServerEvent, initialState } from './store.ts'
import type { State } from './store.ts'
import type { Decision, EventEnvelope, Health, ServerEvent, SessionSummary, Settings, Snapshot } from '../../shared/types.ts'
import { featureView } from './test/features.ts'
import type { PluginAsk, PluginSummary } from '../../shared/plugins.ts'

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id, projectId: 'p1', title: id, cwd: '/x', model: 'm', permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00Z', lastActiveAt: '2026-01-01T00:00:00Z', state: 'idle', openDecisions: 0, liveTasks: [], ...over,
})
const decision = (id: string, sessionId = 's1'): Decision => ({ id, sessionId, createdAt: '2026-01-01T00:00:00Z', kind: 'permission', toolName: 'Bash', input: {} })
const envelope = (seq: number): EventEnvelope => ({ seq, at: '2026-01-01T00:00:00Z', event: { type: 'state', state: 'idle' } })
const health: Health = { claude: { status: 'ok', message: '' }, account: null, store: { path: 'p', writable: true } }
const settings = { sleepAfterMinutes: 30 } as Settings

const state = (over: Partial<State> = {}): State => ({ ...initialState, ...over })

describe('applyServerEvent', () => {
  it('snapshot replaces data, clears events, keeps an existing selection and the view', () => {
    const snapshot: Snapshot = { projects: [{ id: 'p1', name: 'P', path: '/p' }], sessions: [session('s1')], decisions: [decision('d1')], settings, health, homeDir: '/home/me', features: [], plugins: [], pluginAsks: [], drafts: {} }
    const s = state({ selectedSessionId: 's1', view: 'settings', events: { s1: [envelope(1)] }, sessions: { old: session('old') } })
    const patch = applyServerEvent(s, { type: 'snapshot', snapshot })
    expect(Object.keys(patch.sessions ?? {})).toEqual(['s1'])
    expect(patch.decisions).toHaveLength(1)
    expect(patch.projects).toHaveLength(1)
    expect(patch.settings).toBe(settings)
    expect(patch.health).toBe(health)
    expect(patch.homeDir).toBe('/home/me')
    expect(patch.events).toEqual({})
    expect(patch.selectedSessionId).toBe('s1')
    expect(patch).not.toHaveProperty('view')
  })

  it('snapshot drops a selection whose session is gone', () => {
    const snapshot: Snapshot = { projects: [], sessions: [], decisions: [], settings, health, homeDir: '/home/me', features: [], plugins: [], pluginAsks: [], drafts: {} }
    expect(applyServerEvent(state({ selectedSessionId: 'gone' }), { type: 'snapshot', snapshot }).selectedSessionId).toBeNull()
  })

  it('session.event appends a new seq to a loaded session', () => {
    const s = state({ events: { s1: [envelope(1)] } })
    const patch = applyServerEvent(s, { type: 'session.event', sessionId: 's1', envelope: envelope(2) })
    expect(patch.events?.s1?.map((e) => e.seq)).toEqual([1, 2])
  })

  it('session.event ignores a duplicate seq', () => {
    const s = state({ events: { s1: [envelope(1), envelope(2)] } })
    expect(applyServerEvent(s, { type: 'session.event', sessionId: 's1', envelope: envelope(2) })).toEqual({})
  })

  it('session.event ignores a session whose events are not loaded', () => {
    expect(applyServerEvent(state(), { type: 'session.event', sessionId: 's1', envelope: envelope(1) })).toEqual({})
  })

  describe('drafts', () => {
    const draft = { messageId: 'm1', index: 0, text: 'Hel' }
    const textEnvelope = (seq: number, messageId?: string): EventEnvelope => ({ seq, at: '2026-01-01T00:00:00Z', event: { type: 'assistant.text', id: `t${seq}`, text: 'Hello', ...(messageId ? { messageId } : {}) } })
    const emptySnapshot = (drafts: Snapshot['drafts']): Snapshot => ({ projects: [], sessions: [], decisions: [], settings, health, homeDir: '/h', features: [], plugins: [], pluginAsks: [], drafts })

    it('snapshot sets drafts', () => {
      expect(applyServerEvent(state(), { type: 'snapshot', snapshot: emptySnapshot({ s1: draft }) }).drafts).toEqual({ s1: draft })
    })

    it('session.draft sets and null removes', () => {
      const set = applyServerEvent(state(), { type: 'session.draft', sessionId: 's1', draft })
      expect(set.drafts).toEqual({ s1: draft })
      expect(applyServerEvent(state({ drafts: { s1: draft, s2: draft } }), { type: 'session.draft', sessionId: 's1', draft: null }).drafts).toEqual({ s2: draft })
    })

    it('the finished text removes the matching draft in the same update', () => {
      const s = state({ events: { s1: [envelope(1)] }, drafts: { s1: draft } })
      const next = { ...s, ...applyServerEvent(s, { type: 'session.event', sessionId: 's1', envelope: textEnvelope(2, 'm1') }) }
      expect(next.events.s1?.map((e) => e.seq)).toEqual([1, 2])
      expect(next.drafts).toEqual({})
    })

    it('a finished text from another message leaves the draft', () => {
      const s = state({ events: { s1: [envelope(1)] }, drafts: { s1: draft } })
      const next = { ...s, ...applyServerEvent(s, { type: 'session.event', sessionId: 's1', envelope: textEnvelope(2, 'm0') }) }
      expect(next.drafts).toEqual({ s1: draft })
    })

    it("the finished text removes the draft even when the conversation isn't loaded", () => {
      const s = state({ drafts: { s1: draft } })
      const next = { ...s, ...applyServerEvent(s, { type: 'session.event', sessionId: 's1', envelope: textEnvelope(2, 'm1') }) }
      expect(next.drafts).toEqual({})
      expect(next.events).toEqual({})
    })

    it('session.removed drops its draft', () => {
      const s = state({ sessions: { s1: session('s1') }, drafts: { s1: draft, s2: draft } })
      expect(applyServerEvent(s, { type: 'session.removed', sessionId: 's1' }).drafts).toEqual({ s2: draft })
    })
  })

  it('session.updated upserts', () => {
    const s = state({ sessions: { s1: session('s1') } })
    const patch = applyServerEvent(s, { type: 'session.updated', session: session('s1', { title: 'new' }) })
    expect(patch.sessions?.s1?.title).toBe('new')
    expect(applyServerEvent(s, { type: 'session.updated', session: session('s2') }).sessions).toHaveProperty('s2')
  })

  it('session.removed deletes the session, its events and decisions, and clears the selection', () => {
    const s = state({
      sessions: { s1: session('s1'), s2: session('s2') },
      events: { s1: [envelope(1)], s2: [] },
      decisions: [decision('d1', 's1'), decision('d2', 's2')],
      selectedSessionId: 's1',
    })
    const patch = applyServerEvent(s, { type: 'session.removed', sessionId: 's1' })
    expect(Object.keys(patch.sessions ?? {})).toEqual(['s2'])
    expect(Object.keys(patch.events ?? {})).toEqual(['s2'])
    expect(patch.decisions?.map((d) => d.id)).toEqual(['d2'])
    expect(patch.selectedSessionId).toBeNull()
  })

  it('session.removed keeps another selection', () => {
    const s = state({ sessions: { s1: session('s1') }, selectedSessionId: 's2' })
    expect(applyServerEvent(s, { type: 'session.removed', sessionId: 's1' })).not.toHaveProperty('selectedSessionId')
  })

  it('decision.opened appends once; decision.closed removes the card', () => {
    const opened = applyServerEvent(state(), { type: 'decision.opened', decision: decision('d1') })
    expect(opened.decisions).toHaveLength(1)
    expect(applyServerEvent(state({ decisions: [decision('d1')] }), { type: 'decision.opened', decision: decision('d1') })).toEqual({})
    const closed = applyServerEvent(state({ decisions: [decision('d1'), decision('d2')] }), { type: 'decision.closed', id: 'd1' })
    expect(closed.decisions?.map((d) => d.id)).toEqual(['d2'])
  })

  it('projects, settings and health replace their slice', () => {
    expect(applyServerEvent(state(), { type: 'projects', projects: [] })).toEqual({ projects: [] })
    expect(applyServerEvent(state(), { type: 'settings', settings })).toEqual({ settings })
    expect(applyServerEvent(state(), { type: 'health', health })).toEqual({ health })
  })

  it('loads features from the snapshot and keeps a selected feature that still exists', () => {
    const snapshot: Snapshot = { projects: [], sessions: [], decisions: [], settings, health, homeDir: '/h', features: [featureView(), featureView({ id: 'f2' })], plugins: [], pluginAsks: [], drafts: {} }
    const pane = { kind: 'spec' } as const
    const s = state({ selectedFeatureId: 'f1', featurePane: pane })
    const next = { ...s, ...applyServerEvent(s, { type: 'snapshot', snapshot }) }
    expect(Object.keys(next.features)).toEqual(['f1', 'f2'])
    expect(next.selectedFeatureId).toBe('f1')
    expect(next.featurePane).toBe(pane)
  })

  it('drops the selection when the snapshot no longer has the feature', () => {
    const snapshot: Snapshot = { projects: [], sessions: [], decisions: [], settings, health, homeDir: '/h', features: [featureView({ id: 'f2' })], plugins: [], pluginAsks: [], drafts: {} }
    const s = state({ sessions: { a: session('a') }, selectedFeatureId: 'f1', selectedSessionId: 'a', featurePane: { kind: 'plan' } })
    const patch = applyServerEvent(s, { type: 'snapshot', snapshot: { ...snapshot, sessions: [session('a')] } })
    expect(patch.selectedFeatureId).toBeNull()
    expect(patch.selectedSessionId).toBeNull()
    expect(patch.featurePane).toEqual({ kind: 'live' })
  })

  it('replaces a feature on feature.updated', () => {
    const s = state({ features: { f1: featureView(), f2: featureView({ id: 'f2' }) } })
    const patch = applyServerEvent(s, { type: 'feature.updated', feature: featureView({ title: 'Import CSV' }) })
    expect(patch.features?.f1?.title).toBe('Import CSV')
    expect(patch.features?.f2).toBe(s.features.f2)
  })

  it('ignores a feature.updated older than the stored view, and applies an equal one', () => {
    const s = state({ features: { f1: featureView({ title: 'Now', updatedAt: '2026-01-02T00:00:00Z' }) } })
    const older = applyServerEvent(s, { type: 'feature.updated', feature: featureView({ title: 'Old', updatedAt: '2026-01-01T00:00:00Z' }) })
    expect(older).toEqual({})
    const same = applyServerEvent(s, { type: 'feature.updated', feature: featureView({ title: 'Same', updatedAt: '2026-01-02T00:00:00Z' }) })
    expect(same.features?.f1?.title).toBe('Same')
  })

  it('clears the selection and chat when the selected feature is removed', () => {
    const s = state({ features: { f1: featureView() }, selectedFeatureId: 'f1', selectedSessionId: 'a', featurePane: { kind: 'plan' } })
    const patch = applyServerEvent(s, { type: 'feature.removed', featureId: 'f1' })
    expect(patch.features).toEqual({})
    expect(patch.selectedFeatureId).toBeNull()
    expect(patch.selectedSessionId).toBeNull()
    expect(patch.featurePane).toEqual({ kind: 'live' })
    const other = applyServerEvent(state({ features: { f1: featureView(), f2: featureView({ id: 'f2' }) }, selectedFeatureId: 'f2' }), { type: 'feature.removed', featureId: 'f1' })
    expect(other).not.toHaveProperty('selectedFeatureId')
  })

  it('an unknown type returns {}', () => {
    expect(applyServerEvent(state(), { type: 'nope' } as unknown as ServerEvent)).toEqual({})
  })
})

const plugin = (id: string, over: Partial<PluginSummary> = {}): PluginSummary => ({
  id, name: id, description: '', currentVersion: null, abilities: [], commands: [], gates: {}, abilitiesChanged: false, work: null, updatedAt: 't', ...over,
})
const pluginAsk = (id: string): PluginAsk => ({ id, pluginId: 'a', pluginName: 'A', ability: 'files.read', what: 'read x', detail: null, allowAlways: true, createdAt: 't' })

describe('applyServerEvent plugins', () => {
  it('snapshot fills plugins and asks, and closes an open plugin that is gone', () => {
    const snapshot: Snapshot = { projects: [], sessions: [], decisions: [], settings, health, homeDir: '/h', features: [], plugins: [plugin('a')], pluginAsks: [pluginAsk('k1')], drafts: {} }
    const open = { pluginId: 'a', projectId: 'p1', besideSessionId: null }
    const kept = applyServerEvent(state({ openPlugin: open }), { type: 'snapshot', snapshot })
    expect(Object.keys(kept.plugins ?? {})).toEqual(['a'])
    expect(kept.pluginAsks).toHaveLength(1)
    expect(kept.openPlugin).toEqual(open)
    expect(applyServerEvent(state({ openPlugin: { ...open, pluginId: 'gone' } }), { type: 'snapshot', snapshot }).openPlugin).toBeNull()
  })

  it('plugins replaces the record and closes a removed open plugin', () => {
    const open = { pluginId: 'a', projectId: 'p1', besideSessionId: 's1' }
    const patch = applyServerEvent(state({ openPlugin: open }), { type: 'plugins', plugins: [plugin('b')] })
    expect(Object.keys(patch.plugins ?? {})).toEqual(['b'])
    expect(patch.openPlugin).toBeNull()
  })

  it('a plugin beside a session that is removed or missing from a snapshot stays open on its own', () => {
    const plugins = { a: plugin('a') }
    const open = { pluginId: 'a', projectId: 'p1', besideSessionId: 's1' }
    const s = state({ plugins, sessions: { s1: session('s1') }, openPlugin: open })
    expect(applyServerEvent(s, { type: 'session.removed', sessionId: 's1' }).openPlugin).toEqual({ ...open, besideSessionId: null })
    expect(applyServerEvent(s, { type: 'session.removed', sessionId: 'other' }).openPlugin).toEqual(open)
    const snapshot: Snapshot = { projects: [], sessions: [], decisions: [], settings, health, homeDir: '/h', features: [], plugins: [plugin('a')], pluginAsks: [], drafts: {} }
    expect(applyServerEvent(s, { type: 'snapshot', snapshot }).openPlugin).toEqual({ ...open, besideSessionId: null })
  })

  it('plugin.ask.opened adds once and plugin.ask.closed removes', () => {
    const s = state({ pluginAsks: [pluginAsk('k1')] })
    expect(applyServerEvent(s, { type: 'plugin.ask.opened', ask: pluginAsk('k1') })).toEqual({})
    expect(applyServerEvent(s, { type: 'plugin.ask.opened', ask: pluginAsk('k2') }).pluginAsks).toHaveLength(2)
    expect(applyServerEvent(s, { type: 'plugin.ask.closed', id: 'k1' }).pluginAsks).toEqual([])
  })

  it('plugin.work records the newest revision and ignores an older one', () => {
    const s = state({ workRevision: { a: 3 } })
    expect(applyServerEvent(s, { type: 'plugin.work', pluginId: 'a', revision: 4 }).workRevision).toEqual({ a: 4 })
    expect(applyServerEvent(s, { type: 'plugin.work', pluginId: 'a', revision: 2 })).toEqual({})
  })
})
