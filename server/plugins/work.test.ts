import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fillWork, pluginsDir, readWork, workDiffers, workDir } from './work.ts'

let dir: string
const manifest = JSON.stringify({ name: 'Demo', description: 'A demo', abilities: ['files.read'] })

function put(rel: string, content: string | Buffer) {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-work-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('paths', () => {
  it('builds the plugin folders', () => {
    expect(pluginsDir(path.join('h'))).toBe(path.join('h', 'plugins'))
    expect(workDir('h', 'p1')).toBe(path.join('h', 'plugins', 'p1', 'work'))
  })
})

describe('readWork', () => {
  it('reads a valid folder with sorted / paths and the manifest', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', '<p>hi</p>')
    put('js/app.js', 'x')
    const r = await readWork(dir)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.manifest.name).toBe('Demo')
    expect(r.files.map((f) => f.path)).toEqual(['index.html', 'js/app.js', 'sennit-plugin.json'])
    expect(Buffer.from(r.files[0].base64, 'base64').toString()).toBe('<p>hi</p>')
  })

  it('reports a missing index.html', async () => {
    put('sennit-plugin.json', manifest)
    const r = await readWork(dir)
    expect(r).toEqual({ ok: false, problems: ['index.html is missing'] })
  })

  it('reports bad JSON', async () => {
    put('sennit-plugin.json', '{nope')
    put('index.html', 'x')
    const r = await readWork(dir)
    expect(r).toEqual({ ok: false, problems: ['sennit-plugin.json is not valid JSON'] })
  })

  it('reports a file over 5 MB', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'x')
    put('big.bin', Buffer.alloc(5 * 1024 * 1024 + 1))
    const r = await readWork(dir)
    expect(r).toEqual({ ok: false, problems: ['big.bin is over 5 MB'] })
  })

  it('reports more than 500 files', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'x')
    for (let i = 0; i < 499; i++) put(`f/${i}.txt`, 'a')
    const r = await readWork(dir)
    expect(r).toEqual({ ok: false, problems: ['more than 500 files'] })
  })

  it('reports every problem at once', async () => {
    put('sennit-plugin.json', '{nope')
    put('big.bin', Buffer.alloc(5 * 1024 * 1024 + 1))
    for (let i = 0; i < 500; i++) put(`f/${i}.txt`, 'a')
    const r = await readWork(dir)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.problems).toHaveLength(4)
    expect(r.problems).toContain('index.html is missing')
    expect(r.problems).toContain('sennit-plugin.json is not valid JSON')
    expect(r.problems).toContain('big.bin is over 5 MB')
    expect(r.problems).toContain('more than 500 files')
  })

  it('reports a link', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'x')
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-target-'))
    try {
      try {
        fs.symlinkSync(target, path.join(dir, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
      } catch {
        return // creating links is not permitted here
      }
      const r = await readWork(dir)
      expect(r).toEqual({ ok: false, problems: ['links are not allowed: out'] })
    } finally {
      fs.rmSync(target, { recursive: true, force: true })
    }
  })
})

describe('readWork limits and failures', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reports a missing work folder', async () => {
    const r = await readWork(path.join(dir, 'nope'))
    expect(r).toEqual({ ok: false, problems: ['the work folder is missing'] })
  })

  it('reads no file contents past the file cap, apart from the manifest', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'x')
    for (let i = 0; i < 500; i++) put(`f/${i}.txt`, 'a')
    put('big.bin', Buffer.alloc(5 * 1024 * 1024 + 1))
    const spy = vi.spyOn(fsp, 'readFile')
    const r = await readWork(dir)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.problems).toContain('more than 500 files')
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('reports a version over 20 MB without reading the other files', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'x')
    for (let i = 0; i < 5; i++) put(`b${i}.bin`, Buffer.alloc(4 * 1024 * 1024 + 1))
    const spy = vi.spyOn(fsp, 'readFile')
    const r = await readWork(dir)
    expect(r).toEqual({ ok: false, problems: ['the plugin is over 20 MB'] })
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1)
  })
})

describe('fillWork and workDiffers', () => {
  it('round-trips and detects edits', async () => {
    put('sennit-plugin.json', manifest)
    put('index.html', 'a')
    put('sub/b.txt', 'b')
    const first = await readWork(dir)
    if (!first.ok) throw new Error('unreadable')
    const other = path.join(dir, 'copy')
    put('stale.txt', 'old')
    await fillWork(other, first.files)
    const second = await readWork(other)
    expect(second).toEqual(first)
    expect(await workDiffers(other, first.files)).toBe(false)
    fs.writeFileSync(path.join(other, 'index.html'), 'changed')
    expect(await workDiffers(other, first.files)).toBe(true)
  })

  it.each(['../x', '/abs.txt', 'C:/abs.txt', 'a/../../x', '\\\\host\\share\\x'])('refuses %s before writing anything', async (bad) => {
    const target = path.join(dir, 'work')
    await expect(
      fillWork(target, [
        { path: 'index.html', base64: 'eA==' },
        { path: bad, base64: 'eA==' },
      ]),
    ).rejects.toThrow('outside the work folder')
    expect(fs.existsSync(path.join(target, 'index.html'))).toBe(false)
  })

  it('empties stale files', async () => {
    put('stale.txt', 'old')
    await fillWork(dir, [{ path: 'index.html', base64: Buffer.from('x').toString('base64') }])
    expect(fs.existsSync(path.join(dir, 'stale.txt'))).toBe(false)
  })
})
