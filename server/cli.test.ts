import { createHash } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeLegacyHome } from '../test/legacy-fixture.ts'
import { tmpHome } from '../test/helpers.ts'
import { importCheck, parseArgs, signalHandler } from './cli-main.ts'
import { nodeTooOld } from './node-version.ts'

describe('signalHandler (R21)', () => {
  function setup(working = 0) {
    const calls: string[] = []
    let stopping = false
    let t = 1_000_000
    const handle = signalHandler({
      isStopping: () => stopping,
      workingCount: () => working,
      stop: () => { calls.push('stop'); stopping = true },
      force: () => calls.push('force'),
      log: (m) => calls.push(`log: ${m}`),
      now: () => t,
    })
    return { calls, handle, later: (ms: number) => { t += ms } }
  }

  it('a second SIGINT while stopping forces the exit', () => {
    const s = setup()
    s.handle('SIGINT')
    s.handle('SIGINT')
    expect(s.calls).toEqual(['stop', 'log: Sennit is still stopping; quitting now.', 'force'])
  })

  it('a SIGTERM while stopping forces the exit too', () => {
    const s = setup()
    s.handle('SIGTERM')
    s.handle('SIGTERM')
    expect(s.calls.filter((c) => !c.startsWith('log'))).toEqual(['stop', 'force'])
  })

  it('with sessions working, the first Ctrl+C only warns, a second within 10 s stops, a third forces', () => {
    const s = setup(2)
    s.handle('SIGINT')
    expect(s.calls).toEqual(['log: 2 sessions are working; press Ctrl+C again to stop them.'])
    s.later(11_000)
    s.handle('SIGINT')
    expect(s.calls).toHaveLength(2) // too late: warns again
    s.later(1_000)
    s.handle('SIGINT')
    expect(s.calls[2]).toBe('stop')
    s.handle('SIGINT')
    expect(s.calls.at(-1)).toBe('force')
  })
})

describe('nodeTooOld', () => {
  it('refuses Node below 24.15.0 with a clear message and accepts 24.15.0 and later', () => {
    expect(nodeTooOld('22.12.0')).toBe('Sennit needs Node.js 24.15.0 or later; this is Node.js 22.12.0.')
    expect(nodeTooOld('24.14.9')).toMatch(/needs Node\.js 24\.15\.0/)
    expect(nodeTooOld('24.15.0')).toBeNull()
    expect(nodeTooOld('24.16.1')).toBeNull()
    expect(nodeTooOld('25.0.0')).toBeNull()
  })
})

describe('parseArgs', () => {
  it('defaults to port 7373 and opening the browser', () => {
    expect(parseArgs([])).toEqual({ port: 7373, open: true })
  })

  it('reads --port, --no-open and --dev-origin', () => {
    expect(parseArgs(['--port', '8080', '--no-open', '--dev-origin', 'http://localhost:5173'])).toEqual({
      port: 8080,
      open: false,
      devOrigin: 'http://localhost:5173',
    })
  })

  it('accepts port 0 (any free port)', () => {
    expect(parseArgs(['--port', '0']).port).toBe(0)
  })

  it('reduces --dev-origin to an origin, as the Origin header sends it', () => {
    expect(parseArgs(['--dev-origin', 'http://localhost:5173/']).devOrigin).toBe('http://localhost:5173')
  })

  it.each([
    [['--port'], '--port needs a number from 0 to 65535.'],
    [['--port', 'abc'], '--port needs a number from 0 to 65535.'],
    [['--port', '70000'], '--port needs a number from 0 to 65535.'],
    [['--port', '1.5'], '--port needs a number from 0 to 65535.'],
    [['--dev-origin'], '--dev-origin needs a URL, like http://localhost:5173.'],
    [['--dev-origin', 'not a url'], '--dev-origin needs a URL, like http://localhost:5173.'],
    [['--bogus'], 'Unknown option: --bogus'],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })
})

describe('import-check', () => {
  it('parses import-check with and without a folder', () => {
    expect(parseArgs(['import-check']).command).toEqual({ kind: 'import-check' })
    expect(parseArgs(['import-check', 'some/dir']).command).toEqual({ kind: 'import-check', home: 'some/dir' })
    expect(parseArgs([]).command).toBeUndefined()
  })

  it('rejects server options after import-check', () => {
    expect(() => parseArgs(['import-check', '--port', '1'])).toThrow('import-check takes only an optional folder.')
    expect(() => parseArgs(['import-check', 'a', 'b'])).toThrow('import-check takes only an optional folder.')
  })

  async function snapshot(dir: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue
      const file = path.join(e.parentPath, e.name)
      out[path.relative(dir, file)] = createHash('sha256').update(await fs.readFile(file)).digest('hex')
    }
    return out
  }

  it('importCheck reports a fixture home and writes nothing there', async () => {
    const home = await tmpHome()
    try {
      await writeLegacyHome(home.dir)
      const before = await snapshot(home.dir)
      const lines: string[] = []
      expect(await importCheck(home.dir, (l) => lines.push(l))).toBe(0)
      const text = lines.join('\n')
      expect(text).toContain('2 sessions')
      expect(text).toContain(`Sennit would import your existing data from ${home.dir}`)
      expect(text).not.toMatch(/Sennit imported|no longer reads|delete them/)
      expect(text).toMatch(/Nothing was changed/)
      expect(await snapshot(home.dir)).toEqual(before)
    } finally {
      await home.cleanup()
    }
  })

  it('importCheck keeps only sennit.db in its throwaway folder while it runs (no -wal or -shm)', async () => {
    const home = await tmpHome()
    try {
      // Its own parent for the throwaway folder: another run using the shared temp folder can't show up here.
      const parent = path.join(home.dir, 'tmp')
      await fs.mkdir(parent)
      const legacy = path.join(home.dir, 'legacy')
      await fs.mkdir(legacy)
      await writeLegacyHome(legacy)
      const seen: string[][] = []
      // The summary is logged while the database is still open, which is when a journal would show.
      const log = () => {
        for (const name of fsSync.readdirSync(parent)) seen.push(fsSync.readdirSync(path.join(parent, name)))
      }
      expect(await importCheck(legacy, log, parent)).toBe(0)
      expect(fsSync.readdirSync(parent)).toEqual([]) // and it is gone after
      expect(seen).toEqual([['sennit.db']])
    } finally {
      await home.cleanup()
    }
  })

  it('importCheck returns 1 when the folder does not exist or is not a folder', async () => {
    const home = await tmpHome()
    try {
      const missing = path.join(home.dir, 'nope')
      const lines: string[] = []
      expect(await importCheck(missing, (l) => lines.push(l))).toBe(1)
      expect(lines).toEqual([`No Sennit data found at ${missing}.`])
      const file = path.join(home.dir, 'a-file')
      await fs.writeFile(file, 'x')
      lines.length = 0
      expect(await importCheck(file, (l) => lines.push(l))).toBe(1)
      expect(lines).toEqual([`No Sennit data found at ${file}.`])
    } finally {
      await home.cleanup()
    }
  })

  it('importCheck returns 1 on a bad settings.json', async () => {
    const home = await tmpHome()
    try {
      await writeLegacyHome(home.dir)
      await fs.writeFile(path.join(home.dir, 'settings.json'), '{ not json')
      const lines: string[] = []
      expect(await importCheck(home.dir, (l) => lines.push(l))).toBe(1)
      expect(lines.length).toBeGreaterThan(0)
    } finally {
      await home.cleanup()
    }
  })
})
