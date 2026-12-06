import { describe, expect, it } from 'vitest'
import { parseArgs, signalHandler } from './cli.ts'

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
