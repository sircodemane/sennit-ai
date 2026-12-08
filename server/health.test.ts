import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { computeHealth } from './health.ts'
import { defaultSettings } from './store/settings.ts'
import { MIN_CLI_VERSION } from './claude/version.ts'

const withHome = async (fn: (home: string) => Promise<void>) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-health-'))
  try { await fn(home) } finally { await fs.rm(home, { recursive: true, force: true }) }
}
const ver = (version: string) => async () => ({ command: 'claude.exe', version })

describe('computeHealth', () => {
  it('reports missing with the standard message when nothing is found', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: async () => ({ error: 'Claude Code was not found on PATH. Install it, or set its path in Settings.' }) })
    expect(h.claude.status).toBe('missing')
    expect(h.claude.message).toBe('Claude Code was not found. Install it or set its path in Settings.')
  }))

  it('passes other resolve errors through verbatim', () => withHome(async (home) => {
    const error = 'Found C:\\x\\claude.cmd, but Sennit needs claude.exe. Set its path in Settings.'
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: async () => ({ error }) })
    expect(h.claude).toEqual({ status: 'missing', message: error })
  }))

  it('turns a throwing resolve into missing', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: async () => { throw new Error('boom') } })
    expect(h.claude.status).toBe('missing')
    expect(h.claude.message).toBe('boom')
  }))

  it('passes the configured path to resolve', () => withHome(async (home) => {
    let seen: unknown
    await computeHealth({ home, settings: { ...defaultSettings(), claudePath: 'C:\\c\\claude.exe' }, resolve: async (p) => { seen = p; return { command: 'x', version: MIN_CLI_VERSION } } })
    expect(seen).toBe('C:\\c\\claude.exe')
  }))

  it('too_old names the minimum version', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: ver('2.1.300') })
    expect(h.claude.status).toBe('too_old')
    expect(h.claude.message).toContain(MIN_CLI_VERSION)
    expect(h.claude.version).toBe('2.1.300')
  }))

  it('ok at the tested version, with path', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: ver('2.1.337') })
    expect(h.claude.status).toBe('ok')
    expect(h.claude.path).toBe('claude.exe')
    expect(h.claude.version).toBe('2.1.337')
  }))

  it('names the script too when an npm wrapper runs it with node', () => withHome(async (home) => {
    const resolve = async () => ({ command: 'C:/node/node.exe', prefixArgs: ['C:/npm/claude-code/cli.js'], version: '2.1.337' })
    const h = await computeHealth({ home, settings: defaultSettings(), resolve })
    expect(h.claude).toMatchObject({ path: 'C:/node/node.exe', script: 'C:/npm/claude-code/cli.js' })
  }))

  it('names no script for a native binary', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: ver('2.1.337') })
    expect(h.claude).not.toHaveProperty('script')
  }))

  it('newer than tested', () => withHome(async (home) => {
    const h = await computeHealth({ home, settings: defaultSettings(), resolve: ver('2.2.0') })
    expect(h.claude.status).toBe('newer')
    expect(h.claude.message).toBe('Newer than the version Sennit was tested with (2.1.337).')
  }))

  it('takes the account from the settings cache', () => withHome(async (home) => {
    const account = { email: 'a@b.c' } as never
    const s = defaultSettings()
    s.cache.account = account
    const h = await computeHealth({ home, settings: s, resolve: ver('2.1.337') })
    expect(h.account).toBe(account)
  }))

  it('creates a missing home and reports it writable', () => withHome(async (home) => {
    const sub = path.join(home, 'a', 'b')
    const h = await computeHealth({ home: sub, settings: defaultSettings(), resolve: ver('2.1.337') })
    expect(h.store).toEqual({ path: sub, writable: true })
    expect(await fs.readdir(sub)).toEqual([])
  }))

  it('reports not writable when the home cannot be used', () => withHome(async (home) => {
    const file = path.join(home, 'file')
    await fs.writeFile(file, 'x')
    const h = await computeHealth({ home: file, settings: defaultSettings(), resolve: ver('2.1.337') })
    expect(h.store.writable).toBe(false)
  }))
})
