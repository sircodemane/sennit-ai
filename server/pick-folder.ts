import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'

/**
 * The OS's own folder dialog, opened by the server: a web page can't learn a real path from a browser dialog, but
 * Sennit's server runs on the same machine as the browser. No dependency: each platform's own tool does the work.
 */

export type PickOutcome = { path: string } | { cancelled: true }
export type PickCommand = { file: string; args: string[]; env?: Record<string, string> }
export type RunResult = { code: number | null; stdout: string; stderr: string }
export type LinuxTool = 'zenity' | 'kdialog'

export class PickerBusy extends Error {
  constructor() {
    super('A folder dialog is already open.')
  }
}

export class PickerUnavailable extends Error {
  constructor() {
    super('Install zenity or kdialog to browse for folders.')
  }
}

/**
 * `close` ends an open dialog, and its pick resolves as a cancel: called when the Add project form closes, and on
 * shutdown, so a dialog never outlives the form or Sennit (or stacks on a restarted one's).
 */
export type FolderPicker = { available(): Promise<boolean>; pick(start?: string): Promise<PickOutcome>; close(): void }

/**
 * Windows: the dialog gets an invisible topmost owner, so it opens in front of the browser (Windows won't hand a
 * background process the focus, but topmost still puts the dialog on top). The dialog centres on its owner's monitor,
 * so the owner sits on the monitor under the cursor: the person just clicked Browse… there. Off-screen (-32000) is not
 * a monitor; it sent the dialog to the primary one, behind everything, and Windows dropped the topmost flag.
 * Output is UTF-8 without a BOM, or a non-ASCII path comes back garbled. The start folder is read from the
 * environment, never pasted in.
 */
const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
  '$area = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  "$owner.FormBorderStyle = 'None'",
  '$owner.Opacity = 0',
  "$owner.StartPosition = 'Manual'",
  '$owner.Location = New-Object System.Drawing.Point(($area.X + $area.Width / 2), ($area.Y + $area.Height / 2))',
  '$owner.Size = New-Object System.Drawing.Size(1, 1)',
  '$owner.Show()',
  '$owner.Activate()',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  '$d.SelectedPath = $env:SENNIT_PICK_START',
  'try {',
  '  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
  '} finally { $d.Dispose(); $owner.Close(); $owner.Dispose() }',
].join('\n')

export function pickCommand(platform: NodeJS.Platform, start: string, linuxTool?: LinuxTool): PickCommand {
  if (platform === 'win32') return { file: 'powershell', args: ['-NoProfile', '-STA', '-Command', WINDOWS_SCRIPT], env: { SENNIT_PICK_START: start } }
  if (platform === 'darwin') {
    return {
      file: 'osascript',
      args: ['-e', 'on run argv', '-e', 'activate', '-e', 'POSIX path of (choose folder default location (POSIX file (item 1 of argv)))', '-e', 'end run', start],
    }
  }
  if (linuxTool === 'kdialog') return { file: 'kdialog', args: ['--getexistingdirectory', start] }
  return { file: 'zenity', args: ['--file-selection', '--directory', `--filename=${start.endsWith('/') ? start : `${start}/`}`] }
}

export function parsePick(platform: NodeJS.Platform, r: RunResult): PickOutcome {
  if (r.code === 0) {
    let out = r.stdout.replace(/^﻿/, '').replace(/[\r\n]+$/, '')
    if (out === '') return { cancelled: true }
    if (out.length > 1 && /[\\/]$/.test(out) && !/^[A-Za-z]:\\$/.test(out)) out = out.slice(0, -1)
    return { path: out }
  }
  if (platform === 'darwin' && r.stderr.includes('-128')) return { cancelled: true }
  if (platform === 'linux' && r.code === 1) return { cancelled: true }
  throw new Error(r.stderr.trim() || `Folder dialog failed (exit ${r.code})`)
}

export function createFolderPicker(deps: {
  platform: NodeJS.Platform
  homeDir: string
  run(cmd: PickCommand, signal: AbortSignal): Promise<RunResult>
  findLinuxTool(): Promise<LinuxTool | undefined>
  isDir(p: string): Promise<boolean>
}): FolderPicker {
  let open: AbortController | undefined
  const tool = async (): Promise<LinuxTool | undefined> => (deps.platform === 'linux' ? deps.findLinuxTool() : undefined)
  return {
    available: async () => deps.platform !== 'linux' || (await tool()) !== undefined,
    async pick(start) {
      if (open) throw new PickerBusy()
      const ctl = new AbortController()
      open = ctl
      const cancelled: PickOutcome = { cancelled: true }
      // close() ends the pick as a cancel straight away, without waiting for the tool to exit, so the next pick can start.
      const closed = new Promise<PickOutcome>((resolve) => ctl.signal.addEventListener('abort', () => resolve(cancelled), { once: true }))
      const run = async (): Promise<PickOutcome> => {
        const linuxTool = await tool()
        if (deps.platform === 'linux' && linuxTool === undefined) throw new PickerUnavailable()
        const from = start !== undefined && start !== '' && (await deps.isDir(start)) ? start : deps.homeDir
        if (ctl.signal.aborted) return cancelled // closed before the dialog opened: don't open it
        try {
          return parsePick(deps.platform, await deps.run(pickCommand(deps.platform, from, linuxTool), ctl.signal))
        } catch (err) {
          if (ctl.signal.aborted) return cancelled // the tool was killed by close()
          throw err
        }
      }
      try {
        return await Promise.race([run(), closed])
      } finally {
        if (open === ctl) open = undefined
      }
    },
    close: () => open?.abort(),
  }
}

/** Runs a command to its end: a non-zero exit resolves (the caller reads it); failing to start, or being aborted, rejects. No timeout: the dialog stays open as long as the person needs. */
function runCommand(cmd: PickCommand, signal: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(cmd.file, cmd.args, { encoding: 'utf8', env: { ...process.env, ...cmd.env }, maxBuffer: 1024 * 1024, signal }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err)
      resolve({ code: err ? (err.code as number) : 0, stdout, stderr })
    })
  })
}

const onPath = (file: string): Promise<boolean> =>
  new Promise((resolve) => execFile('which', [file], (err) => resolve(!err)))

export function defaultFolderPicker(): FolderPicker {
  return createFolderPicker({
    platform: process.platform,
    homeDir: os.homedir(),
    run: runCommand,
    findLinuxTool: async () => ((await onPath('zenity')) ? 'zenity' : (await onPath('kdialog')) ? 'kdialog' : undefined),
    isDir: async (p) => (await fs.stat(p).catch(() => null))?.isDirectory() ?? false,
  })
}
