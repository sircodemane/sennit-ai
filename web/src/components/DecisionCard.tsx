import { useState, useSyncExternalStore } from 'react'
import type { Decision, DecisionAnswer } from '../../../shared/types.ts'
import { ApiError, errorMessage, post } from '../api.ts'
import { selectSession } from '../sessionActions.ts'
import { useSennit } from '../store.ts'
import { actionSummary, type DecisionItem } from '../timeline.ts'
import { ClosedDecision } from './ClosedDecision.tsx'
import { Markdown } from './Markdown.tsx'
import { QuestionForm, questionsOf } from './QuestionForm.tsx'

const GONE_REMOVE_MS = 3000
const RAW_COLLAPSE_LINES = 30
const AGE_TICK_MS = 30_000

/** Per-decision answer state, shared by every copy of a card (inbox and inline). Lives outside React. */
type Ui = { busy: boolean; error: string | null; gone: boolean }
const IDLE: Ui = { busy: false, error: null, gone: false }

const ui = new Map<string, Ui>()
const goneTimers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

const getUi = (id: string): Ui => ui.get(id) ?? IDLE
function patchUi(id: string, patch: Partial<Ui>): void {
  ui.set(id, { ...getUi(id), ...patch })
  for (const l of [...listeners]) l()
}
const subscribeUi = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

// State for a decision that left the store is dropped.
useSennit.subscribe((s, prev) => {
  if (s.decisions === prev.decisions) return
  const open = new Set(s.decisions.map((d) => d.id))
  for (const id of [...ui.keys()]) {
    if (open.has(id)) continue
    ui.delete(id)
    clearTimeout(goneTimers.get(id))
    goneTimers.delete(id)
  }
})

/** For tests: forget every card's answer state. */
export function resetDecisionUi(): void {
  ui.clear()
  for (const t of goneTimers.values()) clearTimeout(t)
  goneTimers.clear()
  for (const l of [...listeners]) l()
}

async function answer(id: string, body: DecisionAnswer): Promise<void> {
  if (getUi(id).busy || getUi(id).gone) return
  patchUi(id, { busy: true, error: null })
  try {
    await post(`/api/decisions/${encodeURIComponent(id)}/answer`, body)
    // Stays busy: the server's decision.closed removes the card.
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      patchUi(id, { busy: false, gone: true })
      // If the close event never arrives, do not leave a dead card behind.
      goneTimers.set(
        id,
        setTimeout(() => {
          goneTimers.delete(id)
          useSennit.setState((s) => ({ decisions: s.decisions.filter((d) => d.id !== id) }))
        }, GONE_REMOVE_MS),
      )
    } else patchUi(id, { busy: false, error: errorMessage(err) })
  }
}

/** One shared clock for every card's age. */
let now = Date.now()
let tick: ReturnType<typeof setInterval> | undefined
const clockListeners = new Set<() => void>()
const subscribeClock = (l: () => void): (() => void) => {
  if (clockListeners.size === 0) {
    now = Date.now()
    tick = setInterval(() => {
      now = Date.now()
      for (const c of [...clockListeners]) c()
    }, AGE_TICK_MS)
  }
  clockListeners.add(l)
  return () => {
    clockListeners.delete(l)
    if (clockListeners.size === 0) clearInterval(tick)
  }
}

export function ageLabel(createdAt: string, at: number): string {
  const minutes = Math.floor((at - Date.parse(createdAt)) / 60_000)
  if (!(minutes >= 1)) return 'just now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

function Age({ createdAt }: { createdAt: string }) {
  const at = useSyncExternalStore(subscribeClock, () => now)
  return <span className="muted small">{ageLabel(createdAt, at)}</span>
}

/** Text in a `<pre>`: pretty JSON of `input`, or `text` as given. Long text collapses to its first lines. */
function RawInput({ input, text }: { input?: unknown; text?: string }) {
  const [all, setAll] = useState(false)
  const lines = (text ?? JSON.stringify(input, null, 2) ?? '').split('\n')
  const long = lines.length > RAW_COLLAPSE_LINES
  return (
    <>
      <pre className="raw-input">{long && !all ? lines.slice(0, RAW_COLLAPSE_LINES).join('\n') : lines.join('\n')}</pre>
      {long && (
        <button type="button" className="link-button small" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </>
  )
}

/**
 * The complete tool input behind an expander, so the person sees exactly what they approve. A `command` is shown
 * verbatim, line breaks and all; anything else as pretty JSON.
 */
function FullInput({ input }: { input: Record<string, unknown> }) {
  const [shown, setShown] = useState(false)
  const { command, ...rest } = input
  const verbatim = typeof command === 'string'
  return (
    <div className="decision-full-input">
      <button type="button" className="link-button small" aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide full input' : 'Show full input'}
      </button>
      {shown && (
        <>
          {verbatim ? <RawInput text={command} /> : <RawInput input={input} />}
          {verbatim && Object.keys(rest).length > 0 && <RawInput input={rest} />}
        </>
      )}
    </div>
  )
}

function Header({ decision }: { decision: Decision }) {
  const session = useSennit((s) => s.sessions[decision.sessionId])
  const project = useSennit((s) => s.projects.find((p) => p.id === session?.projectId))
  return (
    <div className="decision-head">
      <button type="button" className="link-button decision-link" onClick={() => selectSession(decision.sessionId)}>
        {project?.name ?? 'Project'} · {session?.title ?? 'Session'}
      </button>
      <Age createdAt={decision.createdAt} />
    </div>
  )
}

function ToolLine({ decision }: { decision: Decision }) {
  const summary = actionSummary(decision.toolName, decision.input)
  return (
    <>
      <div className="decision-tool">
        <b>{decision.toolName}</b>
        {summary !== '' && <code>{summary}</code>}
      </div>
      {decision.reason && <div className="muted small">{decision.reason}</div>}
    </>
  )
}

function DenyBox({ id, busy, label = 'Deny', placeholder = 'Note for Claude (optional)' }: { id: string; busy: boolean; label?: string; placeholder?: string }) {
  const [note, setNote] = useState('')
  const message = note.trim()
  return (
    <div className="decision-deny">
      <input type="text" aria-label={placeholder} placeholder={placeholder} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
      <button type="button" disabled={busy} onClick={() => void answer(id, message === '' ? { kind: 'deny' } : { kind: 'deny', message })}>
        {label}
      </button>
    </div>
  )
}

function Body({ decision, busy }: { decision: Decision; busy: boolean }) {
  const id = decision.id
  const allow = (alwaysAllow?: boolean) => void answer(id, alwaysAllow ? { kind: 'allow', alwaysAllow: true } : { kind: 'allow' })
  switch (decision.kind) {
    case 'permission':
    case 'gate':
      return (
        <>
          <ToolLine decision={decision} />
          <FullInput input={decision.input} />
          {decision.kind === 'gate' && decision.gateRule && (
            <div className="small">
              Your gate: {decision.gateRule.tool}
              {decision.gateRule.pattern ? ` ${decision.gateRule.pattern}` : ''}
            </div>
          )}
          <div className="btns">
            <button type="button" className="go" disabled={busy} onClick={() => allow()}>
              Allow once
            </button>
            {decision.kind === 'permission' && decision.suggestions && decision.suggestions.length > 0 && decision.suggestionLabel && (
              <button type="button" disabled={busy} onClick={() => allow(true)}>
                Always allow ({decision.suggestionLabel})
              </button>
            )}
          </div>
          <DenyBox id={id} busy={busy} />
        </>
      )
    case 'question': {
      const questions = questionsOf(decision.input)
      if (questions.length === 0) {
        // Nothing Sennit can show as a form: show what Claude sent, and a way out.
        return (
          <>
            <ToolLine decision={decision} />
            <RawInput input={decision.input} />
            <div className="btns">
              <button type="button" disabled={busy} onClick={() => void answer(id, { kind: 'deny' })}>
                Deny
              </button>
            </div>
          </>
        )
      }
      return <QuestionForm questions={questions} disabled={busy} onSubmit={(answers) => void answer(id, { kind: 'answers', answers })} />
    }
    case 'plan':
      return (
        <>
          <Markdown text={typeof decision.input.plan === 'string' ? decision.input.plan : ''} />
          <FullInput input={decision.input} />
          <div className="btns">
            <button type="button" className="go" disabled={busy} onClick={() => allow()}>
              Approve
            </button>
          </div>
          <DenyBox id={id} busy={busy} label="Reject" placeholder="Feedback for Claude" />
        </>
      )
    case 'other':
      return (
        <>
          <div className="decision-tool">
            <b>{decision.toolName}</b>
          </div>
          <RawInput input={decision.input} />
          <div className="btns">
            <button type="button" disabled={busy} onClick={() => void answer(id, { kind: 'deny' })}>
              Decline
            </button>
          </div>
        </>
      )
  }
}

/** One open decision. `compact` is the inline copy in the conversation: no session header. */
export function DecisionCard({ decision, compact }: { decision: Decision; compact?: boolean }) {
  const { busy, error, gone } = useSyncExternalStore(subscribeUi, () => getUi(decision.id))
  return (
    <div className={`decision-card kind-${decision.kind}${compact ? ' compact' : ''}`} data-decision-id={decision.id}>
      {compact ? <Age createdAt={decision.createdAt} /> : <Header decision={decision} />}
      {gone ? (
        <div className="muted" role="status">
          Already answered elsewhere
        </div>
      ) : (
        <Body decision={decision} busy={busy} />
      )}
      {error !== null && (
        <div className="error-text small" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

/** A `decision` timeline item: the live card while the store still lists it, else a quiet closed line. */
export function InlineDecision({ item }: { item: DecisionItem }) {
  const decision = useSennit((s) => s.decisions.find((d) => d.id === item.decisionId))
  if (!decision) return <ClosedDecision item={item} />
  return <DecisionCard decision={decision} compact />
}
