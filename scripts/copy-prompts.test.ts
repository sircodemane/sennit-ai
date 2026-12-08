import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyPrompts } from './copy-prompts.ts'

const dirs: string[] = []
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('copyPrompts', () => {
  it('copies the markdown briefs', async () => {
    const from = tmp()
    const names = ['implementer.md', 'planning.md', 'requirements.md', 'reviewer.md']
    for (const n of names) fs.writeFileSync(path.join(from, n), `brief ${n}`)
    fs.writeFileSync(path.join(from, 'notes.txt'), 'not a brief')
    const to = path.join(tmp(), 'nested', 'prompts')
    const copied = await copyPrompts(from, to)
    expect([...copied].sort()).toEqual(names)
    for (const n of names) expect(fs.readFileSync(path.join(to, n), 'utf8')).toBe(`brief ${n}`)
    expect(fs.existsSync(path.join(to, 'notes.txt'))).toBe(false)
  })
})
