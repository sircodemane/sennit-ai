import type { PluginCall } from '../../../shared/plugins.ts'
import { errorMessage } from '../api.ts'
import type { post as apiPost } from '../api.ts'

export type RelayOptions = {
  /** The open plugin's frame window; a message from any other window is ignored. */
  frame: () => Window | null
  nonce: string
  pluginId: string
  projectId: string
  source: 'version' | 'work'
  post: typeof apiPost
}

type CallReply = { ok: true; result: unknown } | { ok: false; error: string }

const isText = (v: unknown): v is string => typeof v === 'string'

/** The call as a `PluginCall`, or null when it is not one. */
function toCall(raw: unknown): PluginCall | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  if ((o.op === 'files.read' || o.op === 'files.list') && isText(o.path)) return { op: o.op, path: o.path }
  if (o.op === 'files.remove' && isText(o.path)) return { op: 'files.remove', path: o.path }
  if (o.op === 'run' && isText(o.command)) return { op: 'run', command: o.command }
  if (o.op === 'files.write' && isText(o.path)) {
    const c = o.content
    if (isText(c)) return { op: 'files.write', path: o.path, content: c }
    if (typeof c === 'object' && c !== null && isText((c as Record<string, unknown>).base64)) {
      return { op: 'files.write', path: o.path, content: { base64: (c as { base64: string }).base64 } }
    }
    return null
  }
  if (o.op === 'data.get' && isText(o.key)) return { op: 'data.get', key: o.key }
  // JSON drops an undefined value, which the server would refuse: save it as null.
  if (o.op === 'data.set' && isText(o.key) && 'value' in o) return { op: 'data.set', key: o.key, value: o.value === undefined ? null : o.value }
  return null
}

/**
 * Relays the open plugin's bridge calls to the server. Trust rests on the message's source being the frame's window
 * and carrying this frame's nonce (the frame's origin is opaque, so `event.origin` says nothing). Returns the stop
 * function; after it, messages and late replies are dropped, and calls still waiting are aborted (the server then
 * withdraws any ask they wait on).
 */
export function startRelay(opts: RelayOptions): () => void {
  const { frame, nonce, pluginId, projectId, source, post } = opts
  let stopped = false
  const calls = new AbortController()

  const reply = (to: Window, message: object) => {
    if (stopped || frame() !== to) return
    to.postMessage({ sennit: nonce, ...message }, '*')
  }

  const onMessage = (event: MessageEvent) => {
    const win = frame()
    if (stopped || win === null || event.source !== win) return
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null) return
    const m = data as Record<string, unknown>
    if (m.sennit !== nonce || typeof m.id !== 'number') return
    const id = m.id
    const call = toCall(m.call)
    if (call === null) return reply(win, { id, error: 'unknown call' })
    post<CallReply>(`/api/plugins/${encodeURIComponent(pluginId)}/call`, { projectId, source, call }, calls.signal).then(
      (r) => reply(win, r.ok ? { id, result: r.result } : { id, error: r.error }),
      (err: unknown) => reply(win, { id, error: errorMessage(err) }),
    )
  }

  window.addEventListener('message', onMessage)
  return () => {
    stopped = true
    window.removeEventListener('message', onMessage)
    calls.abort()
  }
}
