import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatTable, main, parseTicket, readTickets } from './tickets.ts'

const ticket = (fields: Record<string, string>, body = 'body') =>
  `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n\n${body}\n`

const dirs: string[] = []
function dirWith(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tickets-'))
  dirs.push(dir)
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const open = ticket({ title: 'Stop shows as failed', type: 'bug', status: 'open', found: '2026-12-06' })

describe('parseTicket', () => {
  it('parses the header', () => {
    expect(parseTicket('2026-12-07-a.md', open)).toEqual({
      file: '2026-12-07-a.md', title: 'Stop shows as failed', type: 'bug', status: 'open', problems: [],
    })
  })

  it('CRLF parses like LF', () => {
    expect(parseTicket('a.md', open.replace(/\n/g, '\r\n'))).toEqual(parseTicket('a.md', open))
  })

  it('a UTF-8 BOM parses like no BOM', () => {
    expect(parseTicket('a.md', '﻿' + open)).toEqual(parseTicket('a.md', open))
    expect(parseTicket('a.md', '﻿' + open.replace(/\n/g, '\r\n'))).toEqual(parseTicket('a.md', open))
  })

  it('title keeps colons and drops quotes', () => {
    expect(parseTicket('a.md', ticket({ title: '"Gate: ask before push"', type: 'feature', status: 'open' })).title)
      .toBe('Gate: ask before push')
    expect(parseTicket('a.md', ticket({ title: "'single'", type: 'feature', status: 'open' })).title).toBe('single')
  })

  it('reports problems instead of throwing', () => {
    expect(parseTicket('a.md', '# just a heading\n').problems).toEqual(['no header'])
    expect(parseTicket('a.md', ticket({ title: 't', type: 'bug', status: 'later' })).problems).toContain("unknown status 'later'")
    expect(parseTicket('a.md', ticket({ title: 't', type: 'chore', status: 'open' })).problems).toContain("unknown type 'chore'")
    expect(parseTicket('a.md', ticket({ type: 'bug', status: 'open' })).problems).toContain('missing title')
  })
})

describe('readTickets', () => {
  it('skips README and the template', () => {
    const dir = dirWith({ 'README.md': '# Tickets\n', '_template.md': open, '2026-12-07-a.md': open })
    expect(readTickets(dir).map((t) => t.file)).toEqual(['2026-12-07-a.md'])
  })

  it('an upper-case .MD extension is still a ticket', () => {
    expect(readTickets(dirWith({ '2026-12-07-a.MD': open })).map((t) => t.file)).toEqual(['2026-12-07-a.MD'])
  })

  it('missing folder is empty', () => {
    expect(readTickets(path.join(dirWith({}), 'nope'))).toEqual([])
  })

  it('sorts doing, open, done, dropped', () => {
    const dir = dirWith({
      '2026-01-01-a.md': ticket({ title: 'a', type: 'bug', status: 'dropped' }),
      '2026-01-02-b.md': ticket({ title: 'b', type: 'bug', status: 'done' }),
      '2026-01-03-c.md': ticket({ title: 'c', type: 'bug', status: 'open' }),
      '2026-01-04-d.md': ticket({ title: 'd', type: 'bug', status: 'doing' }),
    })
    expect(readTickets(dir).map((t) => t.status)).toEqual(['doing', 'open', 'done', 'dropped'])
  })
})

describe('formatTable', () => {
  it('default view hides closed but keeps broken', () => {
    const out = formatTable([
      parseTicket('2026-01-01-open.md', open),
      parseTicket('2026-01-02-done.md', ticket({ title: 'old', type: 'bug', status: 'done' })),
      parseTicket('2026-01-03-broken.md', 'no header here'),
    ], false)
    expect(out).toContain('2026-01-01-open.md')
    expect(out).toContain('2026-01-03-broken.md')
    expect(out).not.toContain('2026-01-02-done.md')
    expect(out).toContain('⚠ 2026-01-03-broken.md: no header')
  })

  it('all shows closed tickets too', () => {
    const out = formatTable([parseTicket('2026-01-02-done.md', ticket({ title: 'old', type: 'bug', status: 'done' }))], true)
    expect(out).toContain('2026-01-02-done.md')
  })

  it('empty messages', () => {
    expect(formatTable([], false)).toBe('No open tickets.')
    expect(formatTable([], true)).toBe('No tickets.')
  })
})

describe('main', () => {
  it('exit code', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(main([], dirWith({ '2026-01-01-a.md': 'broken' }))).toBe(1)
    expect(main([], dirWith({ '2026-01-01-a.md': open }))).toBe(0)
    expect(main(['--all'], dirWith({}))).toBe(0)
  })
})
