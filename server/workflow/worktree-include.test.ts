import { describe, expect, it } from 'vitest'
import { parseIncludes } from './worktree-include.ts'

describe('parseIncludes', () => {
  it.each([
    ['.env', '.env', false, true], ['.env', 'app/.env', false, true], ['/.env', 'app/.env', false, false],
    ['config/secrets.json', 'config/secrets.json', false, true], ['*.local', 'a/b.local', false, true],
    ['build/', 'build', true, true], ['build/', 'build', false, false],
    ['config/secrets.json', 'app/config/secrets.json', false, false], ['*.local', 'a/b.local/c', false, true],
    ['a/*.txt', 'a/b/c.txt', false, false], ['a/**/c.txt', 'a/c.txt', false, true], ['a/**/c.txt', 'a/b/d/c.txt', false, true],
    ['**/x', 'deep/er/x', false, true], ['cache/**', 'cache/a/b', false, true], ['?.md', 'ab.md', false, false],
    ['[ab].md', 'b.md', false, true], ['[!ab].md', 'b.md', false, false], ['[!ab].md', 'c.md', false, true],
    ['build/', 'build/out.js', false, true], ['\\#x', '#x', false, true], ['\\!x', '!x', false, true],
    ['a.txt  ', 'a.txt', false, true], ['a+b(c).txt', 'a+b(c).txt', false, true],
  ])('%s matches %s (dir %s): %s', (pattern, p, isDir, expected) => expect(parseIncludes(pattern).matches(p, isDir)).toBe(expected))

  it('negation: last match wins', () => {
    expect(parseIncludes('*.env\n!prod.env').matches('prod.env', false)).toBe(false)
    expect(parseIncludes('*.env\n!prod.env').matches('dev.env', false)).toBe(true)
    expect(parseIncludes('!prod.env\n*.env').matches('prod.env', false)).toBe(true)
  })

  it('skips blank and comment lines and tolerates CRLF', () => {
    const rules = parseIncludes('# a comment\r\n\r\n.env\r\nsecrets/\r\n')
    expect(rules.matches('.env', false)).toBe(true)
    expect(rules.matches('secrets', true)).toBe(true)
    expect(rules.matches('# a comment', false)).toBe(false)
  })

  it('reaches into ignored directories only as Claude Code does', () => {
    expect(parseIncludes('**/.claude/skills/*.md').reaches('.claude')).toBe(true)
    expect(parseIncludes('**/config.json').reaches('vendor')).toBe(false)
    expect(parseIncludes('vendor/**/config.json').reaches('vendor')).toBe(true)
    expect(parseIncludes('.env').reaches('node_modules')).toBe(false)
    expect(parseIncludes('.env').reaches('app/.env')).toBe(true)
    expect(parseIncludes('**/.claude/skills/*.md').reaches('pkg/.claude')).toBe(true)
    expect(parseIncludes('vendor/**/config.json').reaches('other')).toBe(false)
    expect(parseIncludes('vendor/lib/config.json').reaches('vendor/lib')).toBe(true)
    expect(parseIncludes('vendor/lib/config.json').reaches('vendor/src')).toBe(false)
  })
})
