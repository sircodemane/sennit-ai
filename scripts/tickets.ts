/**
 * Lists the work tickets in docs/tickets/ (Sennit's own work; see docs/tickets/README.md).
 * `npm run tickets` shows open and doing tickets; `npm run tickets -- --all` shows every one.
 * Exits 1 when a ticket's header can't be read, so a broken ticket is never silently skipped.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type Ticket = { file: string; title: string; type: string; status: string; problems: string[] }

const STATUSES = ['doing', 'open', 'done', 'dropped']
const TYPES = ['bug', 'qol', 'feature', 'check']
const NOT_TICKETS = new Set(['README.md', '_template.md'])
const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'tickets')

/** Reads a ticket's front matter. Never throws: whatever is wrong goes in `problems`. */
export function parseTicket(file: string, text: string): Ticket {
  const ticket: Ticket = { file, title: '', type: '', status: '', problems: [] }
  // PowerShell 5.1 and some Windows editors start UTF-8 files with a BOM.
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end === -1) {
    ticket.problems.push('no header')
    return ticket
  }
  const fields = new Map<string, string>()
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(': ')
    if (at === -1) continue
    fields.set(line.slice(0, at).trim(), unquote(line.slice(at + 2).trim()))
  }
  ticket.title = fields.get('title') ?? ''
  ticket.type = fields.get('type') ?? ''
  ticket.status = fields.get('status') ?? ''
  if (!ticket.title) ticket.problems.push('missing title')
  if (!TYPES.includes(ticket.type)) ticket.problems.push(`unknown type '${ticket.type}'`)
  if (!STATUSES.includes(ticket.status)) ticket.problems.push(`unknown status '${ticket.status}'`)
  return ticket
}

function unquote(value: string): string {
  const q = value[0]
  return (q === '"' || q === "'") && value.length >= 2 && value.endsWith(q) ? value.slice(1, -1) : value
}

/** Every ticket in `dir`, by status (doing, open, done, dropped, then unreadable), then file name. */
export function readTickets(dir: string): Ticket[] {
  if (!fs.existsSync(dir)) return []
  const rank = (t: Ticket) => (t.problems.length > 0 ? STATUSES.length : STATUSES.indexOf(t.status))
  return fs.readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.md') && !NOT_TICKETS.has(f))
    .map((f) => parseTicket(f, fs.readFileSync(path.join(dir, f), 'utf8')))
    .sort((a, b) => rank(a) - rank(b) || a.file.localeCompare(b.file))
}

/** A padded table, then a ⚠ line per unreadable ticket. Without `all`, only open, doing and unreadable tickets. */
export function formatTable(tickets: Ticket[], all: boolean): string {
  const shown = all ? tickets : tickets.filter((t) => t.problems.length > 0 || t.status === 'open' || t.status === 'doing')
  if (shown.length === 0) return all ? 'No tickets.' : 'No open tickets.'
  const rows = [['status', 'type', 'file', 'title'], ...shown.map((t) => [t.status || '?', t.type || '?', t.file, t.title])]
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)))
  const table = rows.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]))).join('  '))
  const warnings = shown.filter((t) => t.problems.length > 0).map((t) => `⚠ ${t.file}: ${t.problems.join('; ')}`)
  return [...table, ...(warnings.length > 0 ? ['', ...warnings] : [])].join('\n')
}

export function main(argv: string[], dir: string = DEFAULT_DIR): number {
  const tickets = readTickets(dir)
  console.log(formatTable(tickets, argv.includes('--all')))
  return tickets.some((t) => t.problems.length > 0) ? 1 : 0
}

function isMain(): boolean {
  const script = process.argv[1]
  if (!script) return false
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  try {
    return norm(fs.realpathSync(script)) === norm(fs.realpathSync(fileURLToPath(import.meta.url)))
  } catch {
    return false
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2))
