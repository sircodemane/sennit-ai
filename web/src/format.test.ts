import { describe, expect, it } from 'vitest'
import { clockTime, displayPath, formatDuration, formatElapsed, relativeTime } from './format.ts'

describe('formatDuration', () => {
  it('writes seconds, minutes and hours', () => {
    expect(formatDuration(14_000)).toBe('14s')
    expect(formatDuration(128_000)).toBe('2m 08s')
    expect(formatDuration(3_723_000)).toBe('1h 02m')
  })
})

describe('formatElapsed', () => {
  it('writes a clock', () => {
    expect(formatElapsed(42_000)).toBe('0:42')
    expect(formatElapsed(72_000)).toBe('1:12')
    expect(formatElapsed(3_723_000)).toBe('1:02:03')
  })
})

describe('relativeTime and clockTime', () => {
  const now = new Date(2026, 11, 7, 12, 0, 0).getTime()
  const ago = (ms: number) => new Date(now - ms).toISOString()
  it('relativeTime', () => {
    expect(relativeTime(ago(10_000), now)).toBe('just now')
    expect(relativeTime(ago(4 * 60_000), now)).toBe('4 min ago')
    expect(relativeTime(ago(3 * 3_600_000), now)).toBe('3 h ago')
    expect(relativeTime(ago(2 * 86_400_000), now)).toBe('2 d ago')
  })
  it('clockTime shows the time today and the date otherwise', () => {
    expect(clockTime(new Date(2026, 11, 7, 11, 20).toISOString(), now)).toBe('11:20')
    expect(clockTime(new Date(2026, 11, 5, 11, 20).toISOString(), now)).toBe('Dec 5')
  })
})

describe('displayPath', () => {
  it('shortens the home folder, case-insensitively for Windows paths', () => {
    expect(displayPath('C:\\Users\\Cody\\projects\\app', 'c:\\users\\cody')).toBe('~\\projects\\app')
    expect(displayPath('/home/ana/work/app', '/home/ana')).toBe('~/work/app')
    expect(displayPath('/home/ana', '/home/ana')).toBe('~')
  })
  it('recognises home whatever the slash style', () => {
    expect(displayPath('C:/Users/Cody/x', 'c:\\users\\cody')).toBe('~/x')
    expect(displayPath('C:\\Users\\Cody\\x', 'c:/users/cody')).toBe('~\\x')
    expect(displayPath('C:/Users/Cody2/x', 'C:\\Users\\Cody')).toBe('C:/Users/Cody2/x')
  })
  it('only at a separator boundary', () => {
    expect(displayPath('C:\\Users\\Cody2\\app', 'C:\\Users\\Cody')).toBe('C:\\Users\\Cody2\\app')
  })
  it('is case-sensitive for POSIX paths', () => {
    expect(displayPath('/home/Ana/app', '/home/ana')).toBe('/home/Ana/app')
  })
  it('cuts a long path at the start, at a separator', () => {
    const out = displayPath('~\\a\\very\\long\\path\\to\\clients\\acme\\app', null, 20)
    expect(out).toBe('…\\clients\\acme\\app')
    expect(out.length).toBeLessThanOrEqual(20)
  })
  it('leaves a short path alone', () => {
    expect(displayPath('/a/b', null)).toBe('/a/b')
  })
})
