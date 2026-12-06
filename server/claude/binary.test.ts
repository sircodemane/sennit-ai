import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { tmpHome } from '../../test/helpers.ts'
import { resolveClaude } from './binary.ts'

type Call = { cmd: string; args: string[] }

/** Scripted `exec`: `where.exe` / `which` answer `pathOutput` (or fail when null); anything else answers `version`. */
function fakeExec(pathOutput: string | null, version = '2.1.337 (Claude Code)\n') {
  const calls: Call[] = []
  const exec = async (cmd: string, args: string[]) => {
    calls.push({ cmd, args })
    if (cmd === 'where.exe' || cmd === 'which') {
      if (pathOutput === null) throw new Error('INFO: Could not find files for the given pattern(s).')
      return pathOutput
    }
    return version
  }
  return { exec, calls }
}

let home: Awaited<ReturnType<typeof tmpHome>>
beforeEach(async () => { home = await tmpHome() })
afterEach(async () => { await home.cleanup() })

const NPM_SHIM = (target: string) => [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
  '',
].join('\r\n')

describe('resolveClaude', () => {
  it.skipIf(process.platform === 'win32')('runs a configured executable for its version', async () => {
    const bin = path.join(home.dir, 'claude')
    await fs.writeFile(bin, "#!/usr/bin/env node\nconsole.log('2.1.337 (Claude Code)')\n", { mode: 0o755 })
    expect(await resolveClaude(bin)).toEqual({ command: bin, version: '2.1.337' })
  })

  it('runs a configured .cmd shim to a .js entry through node, with the real exec', async () => {
    const js = path.join(home.dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
    await fs.mkdir(path.dirname(js), { recursive: true })
    await fs.writeFile(js, "console.log('2.1.337 (Claude Code)')\n")
    const shim = path.join(home.dir, 'claude.cmd')
    await fs.writeFile(shim, NPM_SHIM('node_modules\\@anthropic-ai\\claude-code\\cli.js'))
    expect(await resolveClaude(shim)).toEqual({ command: process.execPath, prefixArgs: [js], version: '2.1.337' })
  })

  it('uses a configured path as is and asks it for its version', async () => {
    const { exec, calls } = fakeExec(null)
    const configured = path.join(home.dir, 'my-claude')
    expect(await resolveClaude(configured, { exec })).toEqual({ command: configured, version: '2.1.337' })
    expect(calls).toEqual([{ cmd: configured, args: ['--version'] }])
  })

  it('prefers the .exe line from where.exe on Windows', async () => {
    const { exec, calls } = fakeExec('C:\\npm\\claude\r\nC:\\npm\\claude.cmd\r\nC:\\Users\\me\\.local\\bin\\claude.exe\r\n')
    expect(await resolveClaude(null, { exec, platform: 'win32' })).toEqual({ command: 'C:\\Users\\me\\.local\\bin\\claude.exe', version: '2.1.337' })
    expect(calls).toEqual([
      { cmd: 'where.exe', args: ['claude'] },
      { cmd: 'C:\\Users\\me\\.local\\bin\\claude.exe', args: ['--version'] },
    ])
  })

  it('resolves a .cmd shim whose target is an .exe', async () => {
    const exe = path.join(home.dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    const shim = path.join(home.dir, 'claude.cmd')
    await fs.writeFile(shim, NPM_SHIM('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'))
    const { exec, calls } = fakeExec(`${path.join(home.dir, 'claude')}\r\n${shim}\r\n`)
    expect(await resolveClaude(null, { exec, platform: 'win32' })).toEqual({ command: exe, version: '2.1.337' })
    expect(calls[1]).toEqual({ cmd: exe, args: ['--version'] })
  })

  it('resolves a .cmd shim whose target is a .js file to node plus the script', async () => {
    const js = path.join(home.dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
    const shim = path.join(home.dir, 'claude.cmd')
    await fs.writeFile(shim, NPM_SHIM('node_modules\\@anthropic-ai\\claude-code\\cli.js'))
    const { exec, calls } = fakeExec(`${shim}\r\n`)
    expect(await resolveClaude(null, { exec, platform: 'win32' })).toEqual({ command: process.execPath, prefixArgs: [js], version: '2.1.337' })
    expect(calls[1]).toEqual({ cmd: process.execPath, args: [js, '--version'] })
  })

  it('refuses a shim it cannot read a target from', async () => {
    const shim = path.join(home.dir, 'claude.bat')
    await fs.writeFile(shim, '@echo off\r\npowershell -File claude.ps1 %*\r\n')
    const { exec } = fakeExec(`${shim}\r\n`)
    expect(await resolveClaude(null, { exec, platform: 'win32' })).toEqual({
      error: `Found ${shim}, but Sennit needs claude.exe. Set its path in Settings.`,
    })
  })

  it('refuses when where.exe finds only an extensionless script', async () => {
    const { exec } = fakeExec('C:\\npm\\claude\r\n')
    expect(await resolveClaude(null, { exec, platform: 'win32' })).toEqual({
      error: 'Found C:\\npm\\claude, but Sennit needs claude.exe. Set its path in Settings.',
    })
  })

  it('uses `which claude` elsewhere', async () => {
    const { exec, calls } = fakeExec('/usr/local/bin/claude\n')
    expect(await resolveClaude(null, { exec, platform: 'linux' })).toEqual({ command: '/usr/local/bin/claude', version: '2.1.337' })
    expect(calls[0]).toEqual({ cmd: 'which', args: ['claude'] })
  })

  it('reports when claude is not on PATH', async () => {
    const { exec } = fakeExec(null)
    const r = await resolveClaude(null, { exec, platform: 'darwin' })
    expect(r).toEqual({ error: expect.stringContaining('Claude Code was not found') })
  })

  it('reports a binary whose version it cannot read or run', async () => {
    const garbled = fakeExec('/usr/bin/claude\n', 'something else\n')
    expect(await resolveClaude(null, { exec: garbled.exec, platform: 'linux' })).toEqual({
      error: expect.stringContaining('Could not read the version of /usr/bin/claude'),
    })
    const failing = async (cmd: string) => {
      if (cmd === 'which') return '/usr/bin/claude\n'
      throw new Error('EACCES')
    }
    expect(await resolveClaude(null, { exec: failing, platform: 'linux' })).toEqual({
      error: expect.stringContaining('Could not run /usr/bin/claude --version: EACCES'),
    })
  })
})
