import { spawn } from 'node:child_process'

/** The program that opens `url` in the default browser. On Windows the URL is one argument and no shell runs, so `&` is safe. */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] }
  if (platform === 'darwin') return { command: 'open', args: [url] }
  return { command: 'xdg-open', args: [url] }
}

/** Open `url` in the default browser, detached. Failing to open it is not an error: the link is printed too. */
export function openBrowser(url: string): void {
  const { command, args } = browserCommand(url)
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false, windowsHide: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // no browser opener on this machine
  }
}
