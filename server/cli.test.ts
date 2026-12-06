import { describe, expect, it } from 'vitest'
import { parseArgs } from './cli.ts'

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
