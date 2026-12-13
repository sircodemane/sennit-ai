import { describe, expect, it } from 'vitest'
import { ABILITY_DEFAULTS, abilityForCall, describeCall, parseManifest } from './plugins.ts'

describe('parseManifest', () => {
  it('reads a valid manifest', () => {
    const r = parseManifest('{"name":"Diff viewer","description":"Shows diffs","abilities":["files.read","data"]}')
    expect(r).toEqual({
      ok: true,
      manifest: { name: 'Diff viewer', description: 'Shows diffs', abilities: ['files.read', 'data'] },
    })
  })

  it('defaults description to empty and abilities to none', () => {
    const r = parseManifest('{"name":"A"}')
    expect(r).toEqual({ ok: true, manifest: { name: 'A', description: '', abilities: [] } })
  })

  it('rejects text that is not JSON', () => {
    const r = parseManifest('nope')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toContain('sennit-plugin.json is not valid JSON')
  })

  it('reports a missing name', () => {
    const r = parseManifest('{"abilities":[]}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toHaveLength(1)
  })

  it('reports an empty name and a name over 60 characters', () => {
    for (const name of ['', 'x'.repeat(61)]) {
      const r = parseManifest(JSON.stringify({ name }))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.problems).toHaveLength(1)
    }
  })

  it('reports an unknown ability, a duplicate and an unknown key together', () => {
    const r = parseManifest('{"name":"A","abilities":["network","data","data"],"x":1}')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.problems).toHaveLength(3)
      expect(r.problems.join('\n')).toContain('unknown key "x"')
    }
  })

  it('reports every problem at once', () => {
    const r = parseManifest('{"abilities":["network","data","data"]}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.problems).toHaveLength(3)
  })
})

describe('abilities', () => {
  it('has the agreed defaults', () => {
    expect(ABILITY_DEFAULTS).toEqual({
      'files.read': 'allow',
      'files.write': 'ask',
      data: 'allow',
      commands: 'ask',
      session: 'allow',
    })
  })

  it('maps calls to abilities and descriptions', () => {
    expect(describeCall({ op: 'files.read', path: 'src/app.ts' })).toBe('read src/app.ts')
    expect(describeCall({ op: 'files.list', path: 'src' })).toBe('list src')
    expect(abilityForCall({ op: 'files.list', path: 'src' })).toBe('files.read')
    expect(abilityForCall({ op: 'data.set', key: 'k', value: 1 })).toBe('data')
  })
})
