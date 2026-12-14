import type { PluginFile } from '../../../shared/plugins.ts'
import { BOOT_PLACEHOLDER, BRIDGE_SCRIPT } from './bridgeScript.ts'

/** The frame's Content-Security-Policy: no network, only inline code and data the document carries itself. */
export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:"

export type FrameContext = { pluginName: string; projectName: string; session: boolean }

const ENTRY = 'index.html'

const TYPES: Record<string, string> = {
  js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain', wasm: 'application/wasm',
}

function typeOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return (dot === -1 ? undefined : TYPES[path.slice(dot + 1).toLowerCase()]) ?? 'application/octet-stream'
}

function text(base64: string): string {
  const raw = atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return new TextDecoder().decode(out)
}

/** JSON that is safe inside a <script>: no `<` can close it or open a comment. */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c')

/** Text that cannot end the raw-text element (`script` or `style`) it is put in. */
const rawText = (body: string, tag: 'script' | 'style'): string => body.replace(new RegExp(`</${tag}`, 'gi'), (m) => `<\\/${m.slice(2)}`)

/**
 * Script text that cannot end its element, nor put the parser in its escaped state, where a later `</script>` no
 * longer closes it. `<!--` and `<script` become `<\x21--` and `<\x73cript`: the same text in JS strings, templates
 * and regexes (also with the u flag, where `\!` is an error, and in any regex, where `\s` means whitespace).
 */
const scriptText = (body: string): string =>
  rawText(body, 'script')
    .replace(/<!--/g, '<\\x21--')
    .replace(/<(s)(?=cript)/gi, (_m, s: string) => `<\\x${s.charCodeAt(0).toString(16)}`)

const isStylesheet = (el: Element): boolean => el.localName === 'link' && (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')

/**
 * Builds a plugin frame's document from its files. A frame with an opaque origin cannot load the page's blob URLs,
 * so everything goes into the one document: a `<script src>` naming a plugin file becomes an inline script, a
 * stylesheet `<link>` a `<style>`, and any other `src` or `href` naming one a `data:` URL. Names are relative to the
 * root, `./` allowed. The CSP meta tag and the bridge come first in the head. `revoke` has nothing to free now and
 * stays for callers.
 */
export function buildFrameDoc(files: PluginFile[], theme: Record<string, string>, context: FrameContext, nonce: string): { srcdoc: string; revoke(): void } {
  const byPath = new Map<string, PluginFile>()
  for (const f of files) byPath.set(f.path, f)
  const entry = byPath.get(ENTRY)
  const named = (value: string | null): PluginFile | undefined => {
    if (value === null) return undefined
    const v = value.trim()
    const path = v.startsWith('./') ? v.slice(2) : v
    return path === ENTRY ? undefined : byPath.get(path)
  }

  const doc = new DOMParser().parseFromString(entry ? text(entry.base64) : '', 'text/html')
  const deferred: HTMLScriptElement[] = []
  for (const el of [...doc.querySelectorAll('script[src]')]) {
    const file = named(el.getAttribute('src'))
    if (!file) continue
    const script = doc.createElement('script')
    const type = el.getAttribute('type')
    if (type !== null) script.setAttribute('type', type)
    script.textContent = scriptText(text(file.base64))
    el.replaceWith(script)
    // An inline classic script ignores `defer`: run it after the document is parsed, as the external one would have.
    if (el.hasAttribute('defer') && type !== 'module') deferred.push(script)
  }
  doc.body.append(...deferred)
  for (const el of [...doc.querySelectorAll('link[href]')]) {
    const file = isStylesheet(el) ? named(el.getAttribute('href')) : undefined
    if (!file) continue
    const style = doc.createElement('style')
    const media = el.getAttribute('media')
    if (media !== null) style.setAttribute('media', media)
    style.textContent = rawText(text(file.base64), 'style')
    el.replaceWith(style)
  }
  for (const attr of ['src', 'href']) {
    for (const el of doc.querySelectorAll(`[${attr}]`)) {
      const file = named(el.getAttribute(attr))
      if (file) el.setAttribute(attr, `data:${typeOf(file.path)};base64,${file.base64}`)
    }
  }

  const csp = doc.createElement('meta')
  csp.setAttribute('http-equiv', 'Content-Security-Policy')
  csp.setAttribute('content', FRAME_CSP)
  const bridge = doc.createElement('script')
  const boot = scriptJson({ nonce, theme, context })
  bridge.textContent = BRIDGE_SCRIPT.replace(BOOT_PLACEHOLDER, () => boot)
  doc.head.prepend(csp, bridge)

  return {
    srcdoc: `<!doctype html>\n${doc.documentElement.outerHTML}`,
    revoke() {},
  }
}
