import fs from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { fakeLaunch, readTranscript, tmpHome } from '../../test/helpers.ts'
import { CLAUDE_INFO_ARGS, fetchClaudeInfo } from './claude-info.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

const pidAlive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

async function waitFor<T>(get: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await get()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function launchFor(scenario: string) {
  const fake = fakeLaunch(scenario)
  const tmp = await tmpHome()
  cleanups.push(() => fs.rm(fake.transcript, { force: true }), tmp.cleanup)
  return { fake, launch: { command: fake.command, prefixArgs: fake.prefixArgs, cwd: tmp.dir, baseEnv: { ...process.env, ...fake.env } } }
}

describe('fetchClaudeInfo', () => {
  it('reads the version, account and models from the initialize reply, without a session', async () => {
    const { fake, launch } = await launchFor('info.json')
    const info = await fetchClaudeInfo(launch)
    expect(info).toEqual({
      cliVersion: '2.1.339',
      account: { email: 'test@example.invalid', organization: 'Example', subscriptionType: 'max' },
      models: [
        { value: 'default', displayName: 'Default (recommended)', description: 'Opus', supportedEffortLevels: ['low', 'medium', 'high'] },
        { value: 'haiku', displayName: 'Haiku' },
      ],
    })
    const t = await readTranscript(fake.transcript)
    // No session is kept, no settings or plugins load, no MCP server starts.
    expect(t[0].argv).toEqual(CLAUDE_INFO_ARGS)
    expect(CLAUDE_INFO_ARGS).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--setting-sources', 'local', '--strict-mcp-config',
    ])
    expect(await fs.realpath(t[0].cwd)).toBe(await fs.realpath(launch.cwd))
    // Only a plain initialize: no gate hooks, no Sennit MCP server, and no message.
    expect(t.slice(1)).toEqual([{ type: 'control_request', request_id: expect.any(String), request: { subtype: 'initialize' } }])
    expect(pidAlive(t[0].pid)).toBe(false)
  })

  it('returns only after the process has exited, even when the kill takes effect late', async () => {
    const { launch } = await launchFor('ignore-eof.json') // replies, then sleeps a minute whatever stdin does
    let pid = -1
    let closeCalled!: () => void
    const closed = new Promise<void>((r) => { closeCalled = r })
    // A job whose close() is only followed by the kill once the test lets it, after the grace has already passed.
    const createJob = () => ({ assign: (p: number) => { pid = p; return true }, close: () => closeCalled() })
    const p = fetchClaudeInfo(launch, { exitGraceMs: 0, createJob })
    const aliveOnReturn = p.then(() => pidAlive(pid))
    await closed
    await new Promise<void>((r) => setTimeout(r, 0)) // queued after fetchClaudeInfo's own zero-length grace timer
    process.kill(pid, 'SIGKILL')
    await p
    expect(await aliveOnReturn).toBe(false)
  })

  it('refuses a Claude Code older than the minimum', async () => {
    const { launch } = await launchFor('info-old.json')
    await expect(fetchClaudeInfo(launch)).rejects.toThrow(/Claude Code 2\.1\.300 is too old/)
  })

  it('fails when Claude exits during start-up', async () => {
    const { launch } = await launchFor('startup-crash.json')
    await expect(fetchClaudeInfo(launch)).rejects.toThrow(/Claude exited during start-up \(code 1\): last line/)
  })

  it('fails when the command cannot be run', async () => {
    const tmp = await tmpHome()
    cleanups.push(tmp.cleanup)
    await expect(fetchClaudeInfo({ command: 'sennit-no-such-claude', cwd: tmp.dir })).rejects.toThrow(/Claude exited during start-up/)
  })

  it('gives up after the timeout and kills Claude', async () => {
    const { fake, launch } = await launchFor('no-init-reply.json')
    await expect(fetchClaudeInfo(launch, { timeoutMs: 500, exitGraceMs: 100 })).rejects.toThrow('Claude did not answer within 0.5 s')
    const t = await readTranscript(fake.transcript)
    expect(pidAlive(t[0].pid)).toBe(false)
  })

  it('kills Claude if it does not exit after the reply', async () => {
    const { fake, launch } = await launchFor('ignore-eof.json') // replies, then sleeps a minute whatever stdin does
    const info = await fetchClaudeInfo(launch, { exitGraceMs: 100 })
    expect(info.cliVersion).toBe('2.1.337')
    const t = await readTranscript(fake.transcript)
    expect(pidAlive(t[0].pid)).toBe(false)
  })

  it('stops when aborted', async () => {
    const { fake, launch } = await launchFor('no-init-reply.json')
    const abort = new AbortController()
    const p = fetchClaudeInfo(launch, { signal: abort.signal })
    const t = await waitFor(async () => (await readTranscript(fake.transcript).catch(() => []))[0], 'Claude to start')
    abort.abort()
    await expect(p).rejects.toThrow('Sennit stopped reading Claude\'s details')
    expect(pidAlive(t.pid)).toBe(false)
  })
})
