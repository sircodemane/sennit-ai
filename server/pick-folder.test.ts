import { describe, expect, it } from 'vitest'
import { createFolderPicker, parsePick, pickCommand, PickerBusy, PickerUnavailable } from './pick-folder.ts'
import type { LinuxTool, PickCommand, RunResult } from './pick-folder.ts'

const script = (cmd: PickCommand): string => cmd.args[cmd.args.indexOf('-Command') + 1]!

describe('pickCommand', () => {
  it('Windows: an STA PowerShell with a UTF-8, topmost FolderBrowserDialog; the start folder goes in an env var', () => {
    const cmd = pickCommand('win32', 'D:\\a b')
    expect(cmd.file).toBe('powershell')
    expect(cmd.args.slice(0, 3)).toEqual(['-NoProfile', '-STA', '-Command'])
    expect(cmd.env?.SENNIT_PICK_START).toBe('D:\\a b')
    for (const part of ['OutputEncoding', 'FolderBrowserDialog', 'TopMost', '$env:SENNIT_PICK_START']) expect(script(cmd)).toContain(part)
  })

  it('Windows: the owner sits on the monitor under the cursor, not off-screen, so the dialog opens beside the browser', () => {
    const s = script(pickCommand('win32', 'D:\\'))
    expect(s).toContain('Screen]::FromPoint([System.Windows.Forms.Cursor]::Position)')
    expect(s).not.toContain('-32000')
  })

  it('Windows: a hostile start folder never reaches the script text', () => {
    const start = "x'; rm -rf / #$(evil)"
    const cmd = pickCommand('win32', start)
    expect(script(cmd)).not.toContain('evil')
    expect(cmd.env?.SENNIT_PICK_START).toBe(start)
  })

  it('macOS: osascript choose folder, with the start folder as the last argument', () => {
    const cmd = pickCommand('darwin', '/Users/a')
    expect(cmd.file).toBe('osascript')
    expect(cmd.args.join(' ')).toContain('on run argv')
    expect(cmd.args.join(' ')).toContain('choose folder')
    expect(cmd.args[cmd.args.length - 1]).toBe('/Users/a')
    // osascript is a background process: without activate the dialog can open behind the browser.
    expect(cmd.args.indexOf('activate')).toBeGreaterThan(-1)
    expect(cmd.args.indexOf('activate')).toBeLessThan(cmd.args.findIndex((a) => a.includes('choose folder')))
  })

  it('Linux: zenity or kdialog', () => {
    expect(pickCommand('linux', '/home/a', 'zenity')).toEqual({ file: 'zenity', args: ['--file-selection', '--directory', '--filename=/home/a/'] })
    expect(pickCommand('linux', '/home/a', 'kdialog')).toEqual({ file: 'kdialog', args: ['--getexistingdirectory', '/home/a'] })
  })
})

describe('parsePick', () => {
  const r = (code: number, stdout: string, stderr = ''): RunResult => ({ code, stdout, stderr })

  it('Windows: a path, with non-ASCII intact and the line end trimmed', () => {
    expect(parsePick('win32', r(0, 'D:\\projects\\café\r\n'))).toEqual({ path: 'D:\\projects\\café' })
  })

  it('Windows: nothing printed is a cancel', () => {
    expect(parsePick('win32', r(0, ''))).toEqual({ cancelled: true })
  })

  it('macOS: drops the trailing slash, but not from the root', () => {
    expect(parsePick('darwin', r(0, '/Users/a/proj/\n'))).toEqual({ path: '/Users/a/proj' })
    expect(parsePick('darwin', r(0, '/\n'))).toEqual({ path: '/' })
  })

  it('macOS: error -128 is a cancel', () => {
    expect(parsePick('darwin', r(1, '', 'execution error: User canceled. (-128)'))).toEqual({ cancelled: true })
  })

  it('Linux: exit 1 is a cancel', () => {
    expect(parsePick('linux', r(1, ''))).toEqual({ cancelled: true })
  })

  it('a real failure throws with what the tool said', () => {
    expect(() => parsePick('linux', r(5, '', 'Gtk-WARNING cannot open display'))).toThrow(/cannot open display/)
    expect(() => parsePick('win32', r(1, ''))).toThrow('Folder dialog failed (exit 1)')
  })
})

describe('createFolderPicker', () => {
  function setup(opts: { platform?: NodeJS.Platform; dirs?: string[]; tool?: LinuxTool } = {}) {
    const runs: PickCommand[] = []
    const signals: AbortSignal[] = []
    const pending: Array<{ resolve(r: RunResult): void; reject(e: Error): void }> = []
    const picker = createFolderPicker({
      platform: opts.platform ?? 'linux',
      homeDir: '/home/me',
      run: (cmd, signal) => {
        runs.push(cmd)
        signals.push(signal)
        return new Promise((resolve, reject) => pending.push({ resolve, reject }))
      },
      findLinuxTool: async () => opts.tool,
      isDir: async (p) => (opts.dirs ?? []).includes(p),
    })
    return { picker, runs, pending, signals }
  }
  const flush = () => new Promise((r) => setTimeout(r, 0))

  it('starts in the typed folder when it is a folder', async () => {
    const { picker, runs, pending } = setup({ tool: 'kdialog', dirs: ['/code/x'] })
    const p = picker.pick('/code/x')
    await flush()
    expect(runs[0]!.args).toEqual(['--getexistingdirectory', '/code/x'])
    pending[0]!.resolve({ code: 0, stdout: '/code/y\n', stderr: '' })
    expect(await p).toEqual({ path: '/code/y' })
  })

  it('starts in the home folder when the typed one is missing, or none was typed', async () => {
    const { picker, runs, pending } = setup({ tool: 'kdialog' })
    const p1 = picker.pick('/nope')
    await flush()
    expect(runs[0]!.args).toEqual(['--getexistingdirectory', '/home/me'])
    pending[0]!.resolve({ code: 1, stdout: '', stderr: '' })
    expect(await p1).toEqual({ cancelled: true })
    const p2 = picker.pick()
    await flush()
    expect(runs[1]!.args).toEqual(['--getexistingdirectory', '/home/me'])
    pending[1]!.resolve({ code: 1, stdout: '', stderr: '' })
    await p2
  })

  it('Linux with neither tool: unavailable, and pick says what to install', async () => {
    const { picker } = setup({ tool: undefined })
    expect(await picker.available()).toBe(false)
    await expect(picker.pick()).rejects.toBeInstanceOf(PickerUnavailable)
    await expect(picker.pick()).rejects.toThrow('Install zenity or kdialog to browse for folders.')
  })

  it('other platforms are available', async () => {
    expect(await setup({ platform: 'win32' }).picker.available()).toBe(true)
    expect(await setup({ platform: 'darwin' }).picker.available()).toBe(true)
  })

  it('one dialog at a time; the next works once it closes', async () => {
    const { picker, runs, pending } = setup({ platform: 'darwin' })
    const first = picker.pick()
    await flush()
    await expect(picker.pick()).rejects.toBeInstanceOf(PickerBusy)
    pending[0]!.resolve({ code: 0, stdout: '/a\n', stderr: '' })
    await first
    const third = picker.pick()
    await flush()
    expect(runs).toHaveLength(2)
    pending[1]!.resolve({ code: 0, stdout: '/b\n', stderr: '' })
    expect(await third).toEqual({ path: '/b' })
  })

  it('close() ends an open dialog, so it does not outlive Sennit', async () => {
    const { picker, signals } = setup({ platform: 'win32' })
    void picker.pick().catch(() => {})
    await new Promise((r) => setTimeout(r, 0))
    expect(signals[0]!.aborted).toBe(false)
    picker.close()
    expect(signals[0]!.aborted).toBe(true)
  })

  it('close() ends the pick as a cancel and frees the picker at once, even before the tool has exited', async () => {
    const { picker, runs, pending } = setup({ platform: 'win32' })
    const first = picker.pick()
    await flush()
    picker.close()
    expect(await first).toEqual({ cancelled: true })
    const next = picker.pick()
    await flush()
    expect(runs).toHaveLength(2)
    pending[1]!.resolve({ code: 0, stdout: 'D:\\z\r\n', stderr: '' })
    expect(await next).toEqual({ path: 'D:\\z' })
  })

  it('close() while the tool aborts with an error: still a cancel, not a failure', async () => {
    const { picker, pending } = setup({ platform: 'win32' })
    const first = picker.pick()
    await flush()
    pending[0]!.reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
    picker.close()
    expect(await first).toEqual({ cancelled: true })
  })

  it('close() before the dialog has started: it never opens', async () => {
    const { picker, runs } = setup({ tool: 'zenity' })
    const first = picker.pick()
    picker.close()
    expect(await first).toEqual({ cancelled: true })
    await flush()
    expect(runs).toHaveLength(0)
  })

  it('close() with no dialog open does nothing', () => {
    expect(() => setup({ platform: 'win32' }).picker.close()).not.toThrow()
  })

  it('a failed run frees the picker', async () => {
    const { picker, pending } = setup({ platform: 'darwin' })
    const first = picker.pick()
    await flush()
    pending[0]!.reject(new Error('spawn failed'))
    await expect(first).rejects.toThrow('spawn failed')
    const next = picker.pick()
    await flush()
    pending[1]!.resolve({ code: 0, stdout: '/c\n', stderr: '' })
    expect(await next).toEqual({ path: '/c' })
  })
})
