// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginFile } from '../../../shared/plugins.ts'
import { setToken } from '../api.ts'
import { buildFrameDoc, FRAME_CSP } from './frameDoc.ts'

const file = (path: string, text: string): PluginFile => ({ path, base64: btoa(text) })

const files: PluginFile[] = [
  file('index.html', '<!doctype html><html><head><link rel="stylesheet" href="style.css" media="screen"><link rel="icon" href="img/logo.png"></head><body><img src="./img/logo.png"><a href="https://example.com/x">x</a><script type="module" src="./app.js"></script></body></html>'),
  file('app.js', 'console.log("app")'),
  file('style.css', 'body { color: red }'),
  file('img/logo.png', 'png'),
]
const context = { pluginName: 'Diff viewer', projectName: 'One', session: false }
const parse = (srcdoc: string) => new DOMParser().parseFromString(srcdoc, 'text/html')

afterEach(() => {
  setToken(null)
  localStorage.clear()
})

describe('buildFrameDoc', () => {
  it('carries the CSP meta tag and puts the bridge before any plugin script', () => {
    const { srcdoc } = buildFrameDoc(files, { '--accent': '#0A7C9A' }, context, 'n-1')
    expect(FRAME_CSP).toBe("default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:")
    const doc = parse(srcdoc)
    const head = doc.head.firstElementChild
    expect(head?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(head?.getAttribute('content')).toBe(FRAME_CSP)
    const scripts = [...doc.querySelectorAll('script')]
    expect(scripts[0].textContent).toContain('"n-1"')
    expect(scripts[0].textContent).toContain("defineProperty(window, 'sennit'")
    expect(scripts.findIndex((s) => s.textContent === 'console.log("app")')).toBeGreaterThan(0)
    expect(srcdoc.toLowerCase().startsWith('<!doctype html>')).toBe(true)
  })

  it('inlines plugin scripts and stylesheets and turns other plugin files into data: URLs', () => {
    const { srcdoc } = buildFrameDoc(files, {}, context, 'n-1')
    const doc = parse(srcdoc)
    expect(srcdoc).not.toContain('./app.js')
    expect(srcdoc).not.toContain('blob:fake')
    const app = [...doc.querySelectorAll('script')].at(-1)!
    expect(app.getAttribute('src')).toBeNull()
    expect(app.getAttribute('type')).toBe('module')
    expect(app.textContent).toBe('console.log("app")')
    expect(doc.querySelector('link[rel="stylesheet"]')).toBeNull()
    const style = doc.querySelector('style')!
    expect(style.textContent).toBe('body { color: red }')
    expect(style.getAttribute('media')).toBe('screen')
    const png = `data:image/png;base64,${btoa('png')}`
    expect(doc.querySelector('img')?.getAttribute('src')).toBe(png)
    expect(doc.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(png)
    expect(doc.querySelector('a')?.getAttribute('href')).toBe('https://example.com/x')
  })

  it('falls back to application/octet-stream for an unknown file type', () => {
    const { srcdoc } = buildFrameDoc([file('index.html', '<a href="notes.xyz">n</a>'), file('notes.xyz', 'n')], {}, context, 'n-1')
    expect(parse(srcdoc).querySelector('a')?.getAttribute('href')).toBe(`data:application/octet-stream;base64,${btoa('n')}`)
  })

  it('keeps a plugin script or stylesheet from closing its element', () => {
    const { srcdoc } = buildFrameDoc(
      [
        file('index.html', '<head><link rel="stylesheet" href="s.css"></head><body><script src="a.js"></script><p id="after">after</p></body>'),
        file('a.js', 'var s = "</script><p id=evil>x</p>"; var t = "</SCRIPT>"'),
        file('s.css', 'a::after { content: "</style><p id=evil2>" }'),
      ],
      {},
      context,
      'n-1',
    )
    const doc = parse(srcdoc)
    expect(doc.getElementById('evil')).toBeNull()
    expect(doc.getElementById('evil2')).toBeNull()
    expect(doc.getElementById('after')).not.toBeNull()
    const script = [...doc.querySelectorAll('script')].at(-1)!
    expect(script.textContent).toBe(String.raw`var s = "<\/script><p id=evil>x</p>"; var t = "<\/SCRIPT>"`)
    expect(doc.querySelector('style')?.textContent).toBe(String.raw`a::after { content: "<\/style><p id=evil2>" }`)
  })

  it('keeps a script that opens a comment and a script tag from swallowing what follows', () => {
    const { srcdoc } = buildFrameDoc(
      [
        file('index.html', '<body><script src="a.js"></script><p id="after">after</p><script src="b.js"></script></body>'),
        file('a.js', 'var x = "<!--<script>"; var y = /<SCRIPT/u; done()'),
        file('b.js', 'second()'),
      ],
      {},
      context,
      'n-1',
    )
    const doc = parse(srcdoc)
    expect(doc.getElementById('after')?.textContent).toBe('after')
    const scripts = [...doc.querySelectorAll('script')].slice(1)
    expect(scripts.map((s) => s.textContent)).toEqual([String.raw`var x = "<\x21--<\x73cript>"; var y = /<\x53CRIPT/u; done()`, 'second()'])
    // The escapes read back as the same text in JS.
    expect(new Function(String.raw`return "<\x21--<\x73cript>"`)()).toBe('<!--<script>')
    expect(new RegExp(String.raw`<\x53CRIPT`, 'u').test('<SCRIPT')).toBe(true)
  })

  it('runs a deferred classic script after the document, as the external one would have', () => {
    const { srcdoc } = buildFrameDoc(
      [file('index.html', '<head><script defer src="a.js"></script></head><body><p>x</p></body>'), file('a.js', 'go()')],
      {},
      context,
      'n-1',
    )
    const doc = parse(srcdoc)
    expect(doc.body.lastElementChild?.textContent).toBe('go()')
    expect(doc.head.querySelectorAll('script')).toHaveLength(1)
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
    expect(parse(srcdoc).querySelectorAll('script')).toHaveLength(2)
  })

  it('keeps revoke for callers, with nothing to free', () => {
    const { revoke } = buildFrameDoc(files, {}, context, 'n-1')
    expect(() => revoke()).not.toThrow()
  })
})

describe('the bridge in the frame', () => {
  type Posted = { call: Record<string, unknown> }
  function bridge() {
    const { srcdoc } = buildFrameDoc(files, {}, context, 'n-1')
    const script = parse(srcdoc).querySelectorAll('script')[0].textContent ?? ''
    const posted: Posted[] = []
    const fakeWindow: Record<string, unknown> = { addEventListener: () => {} }
    const parentWin = { postMessage: (m: Posted) => void posted.push(m) }
    new Function('window', 'parent', script)(fakeWindow, parentWin)
    return { sennit: fakeWindow.sennit as { files: Record<string, (...a: unknown[]) => Promise<unknown>>; run: (n: string) => Promise<unknown> }, posted }
  }

  it('sends a text write as is, and bytes as base64 in chunks', () => {
    const { sennit, posted } = bridge()
    void sennit.files.write('a.txt', 'hi')
    expect(posted[0].call).toEqual({ op: 'files.write', path: 'a.txt', content: 'hi' })
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251)
    void sennit.files.write('b.bin', bytes)
    void sennit.files.write('c.bin', bytes.buffer)
    const expected = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
    expect(posted[1].call).toEqual({ op: 'files.write', path: 'b.bin', content: { base64: expected } })
    expect(posted[2].call).toEqual({ op: 'files.write', path: 'c.bin', content: { base64: expected } })
  })

  it('rejects content that is not text or bytes without posting', async () => {
    const { sennit, posted } = bridge()
    await expect(sennit.files.write('a', 5)).rejects.toThrow(TypeError)
    expect(posted).toHaveLength(0)
  })

  it('sends remove and run', () => {
    const { sennit, posted } = bridge()
    void sennit.files.remove('a.txt')
    void sennit.run('build')
    expect(posted.map((p) => p.call)).toEqual([{ op: 'files.remove', path: 'a.txt' }, { op: 'run', command: 'build' }])
  })
})
