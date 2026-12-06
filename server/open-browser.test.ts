import { describe, expect, it } from 'vitest'
import { browserCommand } from './open-browser.ts'

const url = 'http://127.0.0.1:7373/?t=a&b'

describe('browserCommand', () => {
  it('uses open on macOS', () => {
    expect(browserCommand(url, 'darwin')).toEqual({ command: 'open', args: [url] })
  })

  it('uses xdg-open on Linux', () => {
    expect(browserCommand(url, 'linux')).toEqual({ command: 'xdg-open', args: [url] })
  })

  it('uses rundll32 on Windows, with the URL as one argument', () => {
    expect(browserCommand(url, 'win32')).toEqual({ command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] })
  })
})
