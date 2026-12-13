import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb } from '../db/db.ts'
import { migrate } from '../db/migrations.ts'
import type { ToolHost } from '../claude/connection.ts'
import { declareAbilities } from './gates.ts'
import { PLUGIN_GUIDE } from './guide.ts'
import { PluginStore } from './store.ts'
import { pluginTools } from './tools.ts'
import { workDir } from './work.ts'

let home: string
let store: PluginStore
let onChange: ReturnType<typeof vi.fn>

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-ptools-'))
  const db = openDb(':memory:')
  migrate(db, null)
  store = new PluginStore(db)
  onChange = vi.fn()
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const host = (sessionId = 's1'): ToolHost => pluginTools({ home, store, sessionId, onChange: onChange as () => void })
const call = (h: ToolHost, name: string, args: unknown) => h.call(name, args, { toolUseId: undefined })
const manifest = (abilities: string[] = []) => JSON.stringify({ name: 'Demo', description: 'd', abilities })

function writeWork(id: string, files: Record<string, string>) {
  const dir = workDir(home, id)
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), content)
  }
}

async function create(h = host()): Promise<string> {
  const r = await call(h, 'create_plugin', { name: 'Demo', description: 'd' })
  if (!r.ok) throw new Error(r.error)
  return store.list()[0]!.id
}

describe('pluginTools', () => {
  it('lists the four tools', () => {
    expect(host().tools().map((t) => t.name)).toEqual(['create_plugin', 'edit_plugin', 'save_plugin', 'list_plugins'])
  })

  it('create_plugin makes the folder, holds it for the session, and returns the path and guide', async () => {
    const r = await call(host(), 'create_plugin', { name: 'Demo', description: 'd' })
    expect(r.ok).toBe(true)
    const p = store.list()[0]!
    expect(fs.existsSync(workDir(home, p.id))).toBe(true)
    expect(p.work).toEqual({ holderSessionId: 's1', baseVersion: null })
    if (r.ok) {
      expect(r.text).toContain(p.id)
      expect(r.text).toContain(workDir(home, p.id))
      expect(r.text).toContain(PLUGIN_GUIDE)
    }
  })

  it("refuses another session's edit_plugin, naming the holder", async () => {
    const id = await create()
    const r = await call(host('s2'), 'edit_plugin', { plugin: id })
    expect(r).toEqual({ ok: false, error: 'held by session s1; ask the person to release it' })
  })

  it('accepts the plugin by exact name', async () => {
    await create()
    const r = await call(host(), 'edit_plugin', { plugin: 'Demo' })
    expect(r.ok).toBe(true)
  })

  it('save_plugin with no index.html lists the problem and keeps the version', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest() })
    const r = await call(host(), 'save_plugin', { plugin: id, note: 'n' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('index.html is missing')
    expect(store.get(id)!.currentVersion).toBeNull()
  })

  it('save_plugin refuses a session that does not hold the plugin', async () => {
    const id = await create()
    const r = await call(host('s2'), 'save_plugin', { plugin: id, note: 'n' })
    expect(r.ok).toBe(false)
    expect(r).toEqual({ ok: false, error: 'held by session s1; ask the person to release it' })
  })

  it('a valid save makes version 1, sets the base and calls onChange', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(), 'index.html': '<p>hi</p>' })
    const r = await call(host(), 'save_plugin', { plugin: id, note: 'first' })
    expect(r).toEqual({ ok: true, text: 'saved version 1' })
    const p = store.get(id)!
    expect(p.currentVersion).toBe(1)
    expect(p.work).toEqual({ holderSessionId: 's1', baseVersion: 1 })
    expect(onChange).toHaveBeenCalled()
  })

  it('refuses a save after a rollback', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(), 'index.html': 'one' })
    await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    writeWork(id, { 'index.html': 'two' })
    await call(host(), 'save_plugin', { plugin: id, note: 'b' })
    store.setCurrent(id, 1)
    const r = await call(host(), 'save_plugin', { plugin: id, note: 'c' })
    expect(r).toEqual({ ok: false, error: 'the plugin was rolled back or changed since you started; call edit_plugin with discard' })
    expect(store.get(id)!.currentVersion).toBe(1)
  })

  it('edit_plugin keeping stale edits does not lift the rollback refusal', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(), 'index.html': 'one' })
    await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    writeWork(id, { 'index.html': 'two' })
    await call(host(), 'save_plugin', { plugin: id, note: 'b' })
    store.setCurrent(id, 1)
    writeWork(id, { 'index.html': 'two plus edits' })
    const kept = await call(host(), 'edit_plugin', { plugin: id })
    expect(kept.ok).toBe(true)
    if (kept.ok) expect(kept.text).toContain('rolled back')
    const refused = await call(host(), 'save_plugin', { plugin: id, note: 'c' })
    expect(refused.ok).toBe(false)
    expect(store.get(id)!.currentVersion).toBe(1)
    await call(host(), 'edit_plugin', { plugin: id, discard: true })
    const saved = await call(host(), 'save_plugin', { plugin: id, note: 'c' })
    expect(saved).toEqual({ ok: true, text: 'saved version 3' })
  })

  it('a release after a rollback keeps the edits on their old base, for the next session too', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(), 'index.html': 'one' })
    await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    writeWork(id, { 'index.html': 'two' })
    await call(host(), 'save_plugin', { plugin: id, note: 'b' })
    writeWork(id, { 'index.html': 'two plus edits' })
    store.setCurrent(id, 1)
    store.releaseWork(id)
    const kept = await call(host('s2'), 'edit_plugin', { plugin: id })
    expect(kept.ok).toBe(true)
    if (kept.ok) expect(kept.text).toContain('rolled back')
    expect(fs.readFileSync(path.join(workDir(home, id), 'index.html'), 'utf8')).toBe('two plus edits')
    const refused = await call(host('s2'), 'save_plugin', { plugin: id, note: 'c' })
    expect(refused.ok).toBe(false)
    expect(store.get(id)!.currentVersion).toBe(1)
    await call(host('s2'), 'edit_plugin', { plugin: id, discard: true })
    expect(fs.readFileSync(path.join(workDir(home, id), 'index.html'), 'utf8')).toBe('one')
    const saved = await call(host('s2'), 'save_plugin', { plugin: id, note: 'c' })
    expect(saved).toEqual({ ok: true, text: 'saved version 3' })
  })

  it('edit_plugin keeps unsaved edits, and replaces them with discard', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(), 'index.html': 'saved' })
    await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    writeWork(id, { 'index.html': 'unsaved' })
    const kept = await call(host(), 'edit_plugin', { plugin: id })
    expect(kept.ok).toBe(true)
    if (kept.ok) expect(kept.text).toContain('unsaved edits')
    expect(fs.readFileSync(path.join(workDir(home, id), 'index.html'), 'utf8')).toBe('unsaved')
    const discarded = await call(host(), 'edit_plugin', { plugin: id, discard: true })
    expect(discarded.ok).toBe(true)
    expect(fs.readFileSync(path.join(workDir(home, id), 'index.html'), 'utf8')).toBe('saved')
  })

  it('edit_plugin on a plugin with no version creates its empty folder', async () => {
    const id = await create()
    fs.rmSync(workDir(home, id), { recursive: true })
    const r = await call(host(), 'edit_plugin', { plugin: id })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(workDir(home, id))).toBe(true)
  })

  it('gives a first save its default gates, then reports later abilities as new at ask', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(['files.read', 'data']), 'index.html': 'x' })
    const first = await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    expect(first).toEqual({ ok: true, text: 'saved version 1' })
    expect(store.gate(id, 'files.read')).toBe('allow')
    expect(store.gate(id, 'data')).toBe('allow')
    writeWork(id, { 'sennit-plugin.json': manifest(['files.read', 'data', 'files.write']) })
    const second = await call(host(), 'save_plugin', { plugin: id, note: 'b' })
    expect(second.ok).toBe(true)
    if (second.ok) expect(second.text).toContain('new abilities the person will see: files.write')
    expect(store.gate(id, 'files.write')).toBe('ask')
    expect(store.gate(id, 'files.read')).toBe('allow')
    expect(store.get(id)!.abilitiesChanged).toBe(true)
  })

  it('reports and marks abilities new since the previous version, even when a live reload already stored them', async () => {
    const id = await create()
    writeWork(id, { 'sennit-plugin.json': manifest(['data']), 'index.html': 'x' })
    await call(host(), 'save_plugin', { plugin: id, note: 'a' })
    declareAbilities(store, id, ['data', 'files.read']) // the open plugin called with the work folder's manifest
    store.markAbilitiesChanged(id, false) // and the person looked
    writeWork(id, { 'sennit-plugin.json': manifest(['data', 'files.read']) })
    const second = await call(host(), 'save_plugin', { plugin: id, note: 'b' })
    expect(second).toEqual({ ok: true, text: 'saved version 2\nnew abilities the person will see: files.read' })
    expect(store.get(id)!.abilitiesChanged).toBe(true)
    store.markAbilitiesChanged(id, false)
    writeWork(id, { 'index.html': 'y' })
    expect(await call(host(), 'save_plugin', { plugin: id, note: 'c' })).toEqual({ ok: true, text: 'saved version 3' })
    expect(store.get(id)!.abilitiesChanged).toBe(false)
  })

  it('list_plugins shows each plugin', async () => {
    const id = await create()
    const r = await call(host(), 'list_plugins', {})
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('Demo')
      expect(r.text).toContain(id)
    }
  })

  it('rejects bad arguments and unknown tools', async () => {
    expect((await call(host(), 'create_plugin', { name: '' })).ok).toBe(false)
    expect((await call(host(), 'edit_plugin', {})).ok).toBe(false)
    expect((await call(host(), 'edit_plugin', { plugin: 'nope' })).ok).toBe(false)
    expect((await call(host(), 'nope', {})).ok).toBe(false)
  })
})
