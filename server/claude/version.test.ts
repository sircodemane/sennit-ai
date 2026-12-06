import { describe, it, expect } from 'vitest'
import { compareVersions, parseVersionOutput, MIN_CLI_VERSION, TESTED_CLI_VERSION } from './version.ts'

describe('versions', () => {
  it('pins the supported and tested CLI versions', () => {
    expect(MIN_CLI_VERSION).toBe('2.1.337')
    expect(TESTED_CLI_VERSION).toBe('2.1.337')
  })

  it('compares numerically, segment by segment', () => {
    expect(compareVersions('2.1.337', '2.1.337')).toBe(0)
    expect(compareVersions('2.1.300', '2.1.337')).toBe(-1)
    expect(compareVersions('2.1.337', '2.1.300')).toBe(1)
    expect(compareVersions('2.10.0', '2.9.99')).toBe(1)
    expect(compareVersions('3.0.0', '2.99.999')).toBe(1)
    expect(compareVersions('2.1', '2.1.0')).toBe(0)
    expect(compareVersions('2.1.1', '2.1')).toBe(1)
  })

  it('parses `claude --version` output', () => {
    expect(parseVersionOutput('2.1.337 (Claude Code)')).toBe('2.1.337')
    expect(parseVersionOutput('2.1.337 (Claude Code)\r\n')).toBe('2.1.337')
    expect(parseVersionOutput('  2.2.0\n')).toBe('2.2.0')
    expect(parseVersionOutput('command not found')).toBeNull()
    expect(parseVersionOutput('')).toBeNull()
  })
})
