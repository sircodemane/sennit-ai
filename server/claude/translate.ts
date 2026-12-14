import type { BackgroundTask, NormalizedEvent, NoticeLevel } from '../../shared/types.ts'
import { SKILL_TEXT_PREFIX } from '../../shared/tools.ts'
import { sanitizeText, stripAnsi } from './sanitize.ts'

export const MAX_TOOL_RESULT_CHARS = 65536

type Frame = Record<string, any>
type Event = NormalizedEvent

const str = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Frame => typeof v === 'object' && v !== null

const notice = (level: NoticeLevel, text: string, key?: string): Event =>
  key === undefined ? { type: 'notice', level, text: sanitizeText(text) } : { type: 'notice', level, text: sanitizeText(text), key }

/** Pure translation of one Claude stdout frame into zero or more normalized events. Never throws. */
export function translateFrame(frame: any): NormalizedEvent[] {
  try {
    return isObj(frame) ? translate(frame) : []
  } catch {
    return []
  }
}

function translate(f: Frame): Event[] {
  switch (f.type) {
    case 'system': return translateSystem(f)
    case 'command_lifecycle': return translateLifecycle(f)
    case 'assistant': return translateAssistant(f)
    case 'user': return translateUser(f)
    case 'result': return translateResult(f)
    case 'prompt_suggestion': return str(f.suggestion) && f.suggestion.trim() ? [{ type: 'suggestion', text: sanitizeText(f.suggestion) }] : []
    default: return []
  }
}

function translateLifecycle(f: Frame): Event[] {
  if (!str(f.command_uuid)) return []
  const queue = f.state === 'completed' ? 'done' : f.state
  if (queue !== 'queued' && queue !== 'started' && queue !== 'done' && queue !== 'cancelled') return []
  return [{ type: 'user.queue', id: f.command_uuid, queue }]
}

function translateResult(f: Frame): Event[] {
  if (!str(f.subtype)) return []
  const ok = f.subtype === 'success'
  return [{ type: 'turn.done', ok, error: ok ? undefined : f.subtype, costUsd: typeof f.total_cost_usd === 'number' ? f.total_cost_usd : undefined, ...(typeof f.duration_ms === 'number' ? { durationMs: f.duration_ms } : {}) }]
}

function translateAssistant(f: Frame): Event[] {
  const content = f.message?.content
  if (!str(f.uuid) || !Array.isArray(content)) return []
  const parent = str(f.parent_tool_use_id) ? { parentToolUseId: f.parent_tool_use_id } : {}
  const messageId = str(f.message?.id) ? { messageId: f.message.id } : {}
  const out: Event[] = []
  content.forEach((b: unknown, i: number) => {
    if (!isObj(b)) return
    const id = `${f.uuid}:${i}`
    if (b.type === 'text' && str(b.text)) out.push({ type: 'assistant.text', id, text: stripAnsi(b.text), ...messageId, ...parent })
    else if (b.type === 'thinking') out.push({ type: 'assistant.thinking', id, text: sanitizeText(str(b.thinking) ? b.thinking : ''), ...parent })
    else if (b.type === 'tool_use' && str(b.id) && str(b.name)) out.push({ type: 'tool.call', id: b.id, name: b.name, input: b.input, ...parent })
  })
  return out
}

function flattenResult(content: unknown): string {
  if (str(content)) return content
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => (isObj(c) ? (c.type === 'text' && str(c.text) ? c.text : c.type === 'image' ? '[image]' : `[${String(c.type)}]`) : ''))
    .join('\n')
}

function translateUser(f: Frame): Event[] {
  const content = f.message?.content
  if (Array.isArray(content)) {
    const results = content.filter((b) => isObj(b) && b.type === 'tool_result' && str(b.tool_use_id))
    if (results.length > 0) {
      return results.map((b): Event => {
        const text = sanitizeText(flattenResult(b.content))
        const truncated = text.length > MAX_TOOL_RESULT_CHARS
        return truncated
          ? { type: 'tool.result', id: b.tool_use_id, ok: !b.is_error, content: text.slice(0, MAX_TOOL_RESULT_CHARS), truncated: true }
          : { type: 'tool.result', id: b.tool_use_id, ok: !b.is_error, content: text }
      })
    }
  }
  if (!f.isReplay && !f.isSynthetic) return []
  const raw = str(content)
    ? content
    : Array.isArray(content)
      ? content.filter((b) => isObj(b) && b.type === 'text' && str(b.text)).map((b) => b.text).join('\n')
      : ''
  if (f.isSynthetic && raw.startsWith(SKILL_TEXT_PREFIX)) return [{ type: 'skill.loaded', text: sanitizeText(raw).trim() }]
  const text = raw.replace(/<\/?local-command-stdout>/g, '').trim()
  return text ? [notice('info', text)] : []
}

function translateTask(f: Frame, status: unknown, extra: { description?: unknown; summary?: unknown }): Event[] {
  if (!str(f.task_id) || !str(status)) return []
  const ev: Extract<Event, { type: 'task' }> = { type: 'task', taskId: f.task_id, status }
  if (str(f.task_type)) ev.kind = f.task_type
  if (str(f.tool_use_id)) ev.toolUseId = f.tool_use_id
  if (str(extra.description)) ev.description = sanitizeText(extra.description)
  if (str(extra.summary)) ev.summary = sanitizeText(extra.summary)
  return [ev]
}

function translateSystem(f: Frame): Event[] {
  switch (f.subtype) {
    case 'init':
      if (!str(f.session_id) || !str(f.model) || !str(f.permissionMode) || !str(f.cwd)) return []
      return [{ type: 'session.info', claudeSessionId: f.session_id, model: f.model, permissionMode: f.permissionMode, cwd: f.cwd }]
    case 'session_state_changed':
      return f.state === 'idle' || f.state === 'running' || f.state === 'requires_action' ? [{ type: 'state', state: f.state }] : []
    case 'task_started': return translateTask(f, 'started', { description: f.description })
    case 'task_progress': return translateTask(f, 'progress', { description: f.description })
    case 'task_updated': return translateTask(f, f.patch?.status, { description: f.patch?.description ?? f.description })
    case 'task_notification': return translateTask(f, f.status, { description: f.description, summary: f.summary })
    case 'background_tasks_changed':
      if (!Array.isArray(f.tasks)) return []
      return [{
        type: 'background',
        tasks: f.tasks.filter((t: unknown) => isObj(t) && str(t.task_id)).map((t: Frame): BackgroundTask => {
          const task: BackgroundTask = { id: t.task_id, description: sanitizeText(str(t.description) ? t.description : '') }
          if (str(t.task_type)) task.kind = t.task_type
          if (str(t.subagent_type)) task.subagentType = t.subagent_type
          if (str(t.parent_task_id)) task.parentTaskId = t.parent_task_id
          if (t.ambient === true) task.ambient = true
          return task
        }),
      }]
    case 'notification':
      if (!str(f.text)) return []
      return [notice(f.priority === 'high' || f.priority === 'immediate' ? 'warning' : 'notice', f.text, str(f.key) ? f.key : undefined)]
    case 'informational': {
      if (!str(f.content)) return []
      const level: NoticeLevel = ['info', 'notice', 'suggestion', 'warning'].includes(f.level) ? f.level : 'info'
      return [notice(level, f.content)]
    }
    case 'status': {
      const mode: NormalizedEvent[] = str(f.permissionMode) ? [{ type: 'mode', permissionMode: f.permissionMode }] : []
      if (f.status === 'compacting') return [notice('info', 'Compacting the conversation…'), ...mode]
      if (f.compact_result === 'failed') return [notice('warning', str(f.compact_error) ? f.compact_error : 'Compaction failed'), ...mode]
      return mode
    }
    case 'api_retry': return [notice('info', 'Retrying the API request…')]
    case 'plugin_install':
      return f.status === 'failed'
        ? [notice('warning', `Plugin ${str(f.name) ? f.name : '(unknown)'} failed to install: ${str(f.error) ? f.error : 'unknown error'}`)]
        : []
    default: return []
  }
}
