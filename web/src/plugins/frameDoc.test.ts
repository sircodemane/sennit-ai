// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginFile } from '../../../shared/plugins.ts'
import { setToken } from '../api.ts'
import { buildFrameDoc, FRAME_CSP } from './frameDoc.ts'

const file = (path: string, text: string): PluginFile => ({ path, base64: btoa(text) })

const files: PluginFile[] = [
  file('index.html', '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><img src="./img/logo.png"><a href="https://example.com/x">x</a><script src="./app.js"></script></body></html>'),
  file('app.js', 'console.log(1)'),
  file('style.css', 'body { color: red }'),
  file('img/logo.png', 'png'),
]
const context = { pluginName: 'Diff viewer', projectName: 'One', session: false }

let made: Blob[] = []
let urlCount = 0
beforeEach(() => {
  made = []
  urlCount = 0
  URL.createObjectURL = vi.fn((b: Blob) => {
    made.push(b)
    return `blob:fake/${++urlCount}`
  })
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  setToken(null)
  localStorage.clear()
})

describe('buildFrameDoc', () => {
  it('carries the CSP meta tag and puts the bridge before any plugin script', () => {
    const { srcdoc } = buildFrameDoc(files, { '--accent': '#0A7C9A' }, context, 'n-1')
    expect(FRAME_CSP).toBe("default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:")
    const doc = new DOMParser().parseFromString(srcdoc, 'text/html')
    const head = doc.head.firstElementChild
    expect(head?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(head?.getAttribute('content')).toBe(FRAME_CSP)
    const scripts = [...doc.querySelectorAll('script')]
    expect(scripts[0].getAttribute('src')).toBeNull()
    expect(scripts[0].textContent).toContain('"n-1"')
    expect(scripts[0].textContent).toContain("defineProperty(window, 'sennit'")
    expect(scripts.findIndex((s) => s.getAttribute('src')?.startsWith('blob:'))).toBeGreaterThan(0)
    expect(srcdoc.toLowerCase().startsWith('<!doctype html>')).toBe(true)
  })

  it('points plugin file references at blob URLs and leaves other links alone', () => {
    const { srcdoc } = buildFrameDoc(files, {}, context, 'n-1')
    const doc = new DOMParser().parseFromString(srcdoc, 'text/html')
    expect(srcdoc).not.toContain('./app.js')
    expect(doc.querySelector('script[src]')?.getAttribute('src')).toMatch(/^blob:/)
    expect(doc.querySelector('link')?.getAttribute('href')).toMatch(/^blob:/)
    expect(doc.querySelector('img')?.getAttribute('src')).toMatch(/^blob:/)
    expect(doc.querySelector('a')?.getAttribute('href')).toBe('https://example.com/x')
    expect(made).toHaveLength(3)
    expect(made.map((b) => b.type).sort()).toEqual(['image/png', 'text/css', 'text/javascript'])
  })

  it('never names allow-same-origin or the token', () => {
    localStorage.setItem('sennit.token', 'secret-token-123')
    setToken('secret-token-123')
    const { srcdoc } = buildFrameDoc(files, { '--accent': 'red' }, context, 'n-1')
    expect(srcdoc).not.toContain('allow-same-origin')
    expect(srcdoc).not.toContain('secret-token-123')
  })

  it('keeps theme and context values from closing the bridge script', () => {
    const { srcdoc } = buildFrameDoc(files, { '--x': '</script><script>alert(1)</script>' }, { ...context, pluginName: '</script>' }, 'n-1')
    const doc = new DOMParser().parseFromString(srcdoc, 'text/html')
    expect(doc.querySelectorAll('script')).toHaveLength(2)
  })

  it('revokes every blob URL it made', () => {
    const { revoke } = buildFrameDoc(files, {}, context, 'n-1')
    revoke()
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.map((c) => c[0]).sort()).toEqual(['blob:fake/1', 'blob:fake/2', 'blob:fake/3'])
  })
})
