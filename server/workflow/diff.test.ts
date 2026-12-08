import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { git } from './git.ts'
import { MAX_FILE_LINES, parseDiff } from './diff.ts'

const run = promisify(execFile)
const commitArgs = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q']
const lines = (n: number, from = 1, tag = 'line') => Array.from({ length: n }, (_, i) => `${tag} ${i + from}\n`).join('')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0xff, 0x00, 0x01])

let repo: string

async function write(rel: string, data: string | Buffer) {
  const file = path.join(repo, ...rel.split('/'))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, data)
}
async function commit(msg: string) {
  await run('git', ['add', '-A'], { cwd: repo })
  await run('git', [...commitArgs, '-m', msg], { cwd: repo })
  return (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
}

beforeEach(async () => {
  repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sennit-diff-')))
  await run('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  await run('git', ['config', 'core.autocrlf', 'false'], { cwd: repo })
})
afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true })
})

describe('parseDiff', () => {
  it('parses modified, added, deleted, renamed and binary files from real git output', async () => {
    await write('m.txt', lines(30))
    await write('gone.txt', 'bye\n')
    await write('a.txt', lines(10, 1, 'alpha'))
    await write('img.png', PNG)
    await write('nonl.txt', 'one\n')
    const from = await commit('init')

    await write('m.txt', lines(30).replace('line 2\n', 'LINE two\n').replace('line 25\n', 'LINE 25\nextra\n'))
    await fs.rm(path.join(repo, 'gone.txt'))
    await fs.rm(path.join(repo, 'a.txt'))
    await write('b.txt', lines(10, 1, 'alpha').replace('alpha 5\n', 'beta 5\n'))
    await write('img.png', Buffer.concat([PNG, Buffer.from([9, 0, 8])]))
    await write('new.txt', 'n1\nn2\n')
    await write('nonl.txt', 'two')
    const to = await commit('change')

    const files = parseDiff(await git.diff(repo, from, to))

    expect(files.find((f) => f.path === 'm.txt')).toMatchObject({ status: 'modified', added: 3, removed: 2, binary: false, tooLarge: false })
    expect(files.find((f) => f.path === 'm.txt')!.hunks.map((h) => h.header)).toEqual([expect.stringMatching(/^@@ -1,/), expect.stringMatching(/^@@ -2\d,/)])
    expect(files.find((f) => f.path === 'new.txt')).toMatchObject({ status: 'added', added: 2, removed: 0 })
    expect(files.find((f) => f.path === 'gone.txt')).toMatchObject({ status: 'deleted', added: 0, removed: 1 })
    expect(files.find((f) => f.path === 'b.txt')).toMatchObject({ status: 'renamed', oldPath: 'a.txt', added: 1, removed: 1 })
    expect(files.find((f) => f.path === 'img.png')).toMatchObject({ binary: true, hunks: [] })
    const nonl = files.find((f) => f.path === 'nonl.txt')!
    expect(nonl.hunks[0].lines).toEqual([{ kind: '-', text: 'one' }, { kind: '+', text: 'two' }])
    const m = files.find((f) => f.path === 'm.txt')!
    expect(m.hunks[0].lines.some((l) => l.kind === ' ')).toBe(true)
    expect(files).toHaveLength(6)
  })

  it('marks a file over the limit as tooLarge and keeps its counts', async () => {
    await write('seed.txt', 's\n')
    const from = await commit('seed')
    await write('big.txt', lines(10))
    const to = await commit('big')
    const big = await git.diff(repo, from, to)
    expect(parseDiff(big, 5)[0]).toMatchObject({ path: 'big.txt', tooLarge: true, hunks: [], added: 10, removed: 0 })
    expect(parseDiff(big)[0]).toMatchObject({ tooLarge: false })
    expect(MAX_FILE_LINES).toBe(2000)
  })

  it('returns [] for empty text', () => {
    expect(parseDiff('')).toEqual([])
  })

  it('reads a mode-only change from the diff --git header', () => {
    const text = 'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n'
    expect(parseDiff(text)).toEqual([{ path: 'run.sh', status: 'modified', added: 0, removed: 0, binary: false, tooLarge: false, hunks: [] }])
  })
})
