import type { PluginFile } from '../../../shared/plugins.ts'
import { BOOT_PLACEHOLDER, BRIDGE_SCRIPT } from './bridgeScript.ts'

/** The frame's Content-Security-Policy: no network, only inline code and the plugin's own files as blob URLs. */
export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:"

export type FrameContext = { pluginName: string; projectName: string; session: boolean }

const ENTRY = 'index.html'

// Stylesheets and module scripts are refused without the right type, so each blob carries one.
const TYPES: Record<string, string> = {
  js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html', json: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain', wasm: 'application/wasm',
}

function typeOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return (dot === -1 ? undefined : TYPES[path.slice(dot + 1).toLowerCase()]) ?? 'application/octet-stream'
}

function bytes(base64: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** JSON that is safe inside a <script>: no `<` can close it or open a comment. */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c')

/**
 * Builds a plugin frame's document from its files: every file but index.html becomes a blob URL, and each `src` or
 * `href` in index.html naming one (relative to the root, `./` allowed) points at it. The CSP meta tag and the bridge
 * come first in the head. `revoke` frees the blob URLs.
 */
export function buildFrameDoc(files: PluginFile[], theme: Record<string, string>, context: FrameContext, nonce: string): { srcdoc: string; revoke(): void } {
  const urls = new Map<string, string>()
  let entry = ''
  for (const f of files) {
    if (f.path === ENTRY) entry = new TextDecoder().decode(bytes(f.base64))
    else urls.set(f.path, URL.createObjectURL(new Blob([bytes(f.base64)], { type: typeOf(f.path) })))
  }

  const doc = new DOMParser().parseFromString(entry, 'text/html')
  for (const attr of ['src', 'href']) {
    for (const el of doc.querySelectorAll(`[${attr}]`)) {
      const value = el.getAttribute(attr)!.trim()
      const url = urls.get(value.startsWith('./') ? value.slice(2) : value)
      if (url !== undefined) el.setAttribute(attr, url)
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
    revoke() {
      for (const url of urls.values()) URL.revokeObjectURL(url)
    },
  }
}
