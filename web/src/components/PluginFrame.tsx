import { useEffect, useRef, useState } from 'react'
import type { Ability, PluginFile, PluginManifest } from '../../../shared/plugins.ts'
import { ApiError, errorMessage, get, post } from '../api.ts'
import { buildFrameDoc } from '../plugins/frameDoc.ts'
import { startRelay } from '../plugins/relay.ts'
import { useSennit } from '../store.ts'

type Props = {
  pluginId: string
  projectId: string
  source: 'version' | 'work'
  revision: number
  /** Called with the abilities of each manifest the frame loads. */
  onManifest?: (abilities: Ability[]) => void
}

type FilesReply = { manifest: PluginManifest; files: PluginFile[]; version: number | null }

type View =
  | { kind: 'loading' }
  | { kind: 'ready'; srcdoc: string; nonce: string; name: string }
  | { kind: 'failed'; message: string; problems: string[] }

const DARK = '(prefers-color-scheme: dark)'

/** Sennit's design tokens (every `--*` custom property) as they compute on <html> right now. */
function readThemeTokens(root: HTMLElement = document.documentElement): Record<string, string> {
  const style = getComputedStyle(root)
  const names = new Set<string>()
  for (let i = 0; i < style.length; i++) if (style[i].startsWith('--')) names.add(style[i])
  // Not every browser lists custom properties in a computed style, so take the names from the stylesheets as well.
  const collect = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) for (let i = 0; i < rule.style.length; i++) if (rule.style[i].startsWith('--')) names.add(rule.style[i])
      if ('cssRules' in rule) collect((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      collect(sheet.cssRules)
    } catch {
      // a stylesheet from another origin cannot be read
    }
  }
  const tokens: Record<string, string> = {}
  for (const name of names) {
    const value = style.getPropertyValue(name).trim()
    if (value !== '') tokens[name] = value
  }
  return tokens
}

function sendTheme(frame: HTMLIFrameElement | null, nonce: string | null): void {
  if (nonce !== null) frame?.contentWindow?.postMessage({ sennit: nonce, theme: readThemeTokens() }, '*')
}

function problemsOf(err: unknown): string[] {
  if (!(err instanceof ApiError) || err.status !== 409) return []
  const body = err.body as { problems?: unknown } | undefined
  return Array.isArray(body?.problems) ? body.problems.filter((p): p is string => typeof p === 'string') : []
}

/**
 * A plugin, running in a frame sandboxed to scripts only (an opaque origin: no access to this page, its storage or its
 * token). Each build gets a fresh nonce and its own relay; both end on change or unmount.
 */
export function PluginFrame({ pluginId, projectId, source, revision, onManifest }: Props) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const onManifestRef = useRef(onManifest)
  useEffect(() => {
    onManifestRef.current = onManifest
  }, [onManifest])
  const [view, setView] = useState<View>({ kind: 'loading' })
  const theme = useSennit((s) => s.settings?.appearance.theme)
  const accent = useSennit((s) => s.settings?.appearance.accent)
  const nonceRef = useRef<string | null>(null)
  const sentFor = useRef(`${theme}/${accent}`)
  const loads = useRef(0)
  const stopRelayRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    let cancelled = false
    let revoke: (() => void) | null = null
    let stopRelay: (() => void) | null = null
    stopRelayRef.current = null
    get<FilesReply>(`/api/plugins/${encodeURIComponent(pluginId)}/files?source=${source}`).then(
      (reply) => {
        if (cancelled) return
        onManifestRef.current?.(reply.manifest.abilities)
        const state = useSennit.getState()
        // As in the view: a session that is gone or still loading counts as none.
        const beside = state.openPlugin?.pluginId === pluginId ? state.openPlugin.besideSessionId : null
        const context = {
          pluginName: reply.manifest.name,
          projectName: state.projects.find((p) => p.id === projectId)?.name ?? '',
          session: beside != null && beside in state.sessions,
        }
        const id = crypto.randomUUID()
        const doc = buildFrameDoc(reply.files, readThemeTokens(), context, id)
        revoke = doc.revoke
        stopRelay = startRelay({ frame: () => frameRef.current?.contentWindow ?? null, nonce: id, pluginId, projectId, source, post })
        stopRelayRef.current = stopRelay
        loads.current = 0
        setView({ kind: 'ready', srcdoc: doc.srcdoc, nonce: id, name: reply.manifest.name })
      },
      (err: unknown) => {
        if (!cancelled) setView({ kind: 'failed', message: errorMessage(err), problems: problemsOf(err) })
      },
    )
    return () => {
      cancelled = true
      revoke?.()
      stopRelay?.()
    }
  }, [pluginId, projectId, source, revision])

  // A new build carries the tokens in its document; after that, re-send them when the theme or accent changes, or the
  // OS mode does (for System).
  const nonce = view.kind === 'ready' ? view.nonce : null
  useEffect(() => {
    nonceRef.current = nonce
  }, [nonce])
  useEffect(() => {
    if (theme !== 'system') return
    const media = typeof window.matchMedia === 'function' ? window.matchMedia(DARK) : null
    const send = () => sendTheme(frameRef.current, nonceRef.current)
    media?.addEventListener('change', send)
    return () => media?.removeEventListener('change', send)
  }, [theme])
  useEffect(() => {
    const key = `${theme}/${accent}`
    if (sentFor.current === key) return
    sentFor.current = key
    // The page applies a new appearance in an effect of its own, after this one: read the tokens once it has run.
    let live = true
    queueMicrotask(() => {
      if (live) sendTheme(frameRef.current, nonceRef.current)
    })
    return () => {
      live = false
    }
  }, [theme, accent])

  // The frame's document loads once. Another load means it navigated (to a URL, a reload, a meta refresh), which could
  // carry what it read off the machine: the page's frame-src refuses that, and this takes the frame down as well.
  const onLoad = () => {
    loads.current += 1
    if (loads.current === 1) return
    stopRelayRef.current?.()
    setView({ kind: 'failed', message: 'This plugin tried to leave its frame, so Sennit closed it. Reload to start it again.', problems: [] })
  }

  if (view.kind === 'loading') return <p>Loading…</p>
  if (view.kind === 'failed') {
    return (
      <div role="alert">
        <p>{view.message}</p>
        {view.problems.length > 0 && (
          <ul>
            {view.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <iframe
      key={view.nonce}
      ref={frameRef}
      title={view.name}
      sandbox="allow-scripts"
      srcDoc={view.srcdoc}
      onLoad={onLoad}
      style={{ border: 0, width: '100%', height: '100%', display: 'block' }}
    />
  )
}
