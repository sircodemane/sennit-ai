import { useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Decision, DecisionAnswer, GateRule } from '../../../shared/types.ts'
import { ApiError, errorMessage, post } from '../api.ts'
import { originLine } from '../featureLabels.ts'
import { selectSession } from '../sessionActions.ts'
import { useSennit } from '../store.ts'
import { actionSummary, type DecisionItem } from '../timeline.ts'
import { Button } from '../ui/Button.tsx'
import { useMinuteClock } from '../useMinuteClock.ts'
import { ClosedDecision } from './ClosedDecision.tsx'
import styles from './DecisionCard.module.css'
import { Markdown } from './Markdown.tsx'
import { QuestionForm, questionsOf } from './QuestionForm.tsx'

const GONE_REMOVE_MS = 3000
const RAW_COLLAPSE_LINES = 30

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

export function ageLabel(createdAt: string, at: number): string {
  const minutes = Math.floor((at - Date.parse(createdAt)) / 60_000)
  if (!(minutes >= 1)) return 'just now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`
}

function Age({ createdAt }: { createdAt: string }) {
  const at = useMinuteClock()
  return <span className={styles.age}>{ageLabel(createdAt, at)}</span>
}

/** Text in a `<pre>`: pretty JSON of `input`, or `text` as given. Long text collapses to its first lines. */
function RawInput({ input, text }: { input?: unknown; text?: string }) {
  const [all, setAll] = useState(false)
  const lines = (text ?? JSON.stringify(input, null, 2) ?? '').split('\n')
  const long = lines.length > RAW_COLLAPSE_LINES
  return (
    <>
      <pre className={styles.raw} data-testid="raw-input">
        {long && !all ? lines.slice(0, RAW_COLLAPSE_LINES).join('\n') : lines.join('\n')}
      </pre>
      {long && (
        <Button variant="plain" className={styles.link} onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </Button>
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
    <div className={styles.fullInput}>
      <Button variant="plain" className={styles.link} aria-expanded={shown} onClick={() => setShown(!shown)}>
        {shown ? 'Hide full input' : 'Show full input'}
      </Button>
      {shown && (
        <>
          {verbatim ? <RawInput text={command} /> : <RawInput input={input} />}
          {verbatim && Object.keys(rest).length > 0 && <RawInput input={rest} />}
        </>
      )}
    </div>
  )
}

/** The session's title (a link to it) and the age. The project's path is the tooltip, since the title alone can be vague. */
function Header({ decision }: { decision: Decision }) {
  const session = useSennit((s) => s.sessions[decision.sessionId])
  const project = useSennit((s) => s.projects.find((p) => p.id === session?.projectId))
  const origin = decision.origin
  const feature = useSennit((s) => (origin ? s.features[origin.featureId] : undefined))
  return (
    <>
      <div className={styles.head} title={project?.path}>
        <button type="button" className={styles.session} onClick={() => selectSession(decision.sessionId)}>
          {session?.title ?? 'Session'}
        </button>
        <Age createdAt={decision.createdAt} />
      </div>
      {origin && <div className={styles.note}>{originLine(origin, feature)}</div>}
    </>
  )
}

function Reason({ decision }: { decision: Decision }) {
  return decision.reason ? <div className={styles.note}>{decision.reason}</div> : null
}

/**
 * Allow, always allow and deny for a permission or gate request. In the one-row inline layout Deny sits with the
 * other buttons and "Add a note" opens the note field below; in the stacked layout the note field is always there.
 */
function PermissionActions({ decision, busy, row, lead }: { decision: Decision; busy: boolean; row: boolean; lead?: ReactNode }) {
  const id = decision.id
  const [note, setNote] = useState('')
  const [noteOpen, setNoteOpen] = useState(false)
  const message = note.trim()
  const placeholder = 'Note for Claude (optional)'
  const deny = () => void answer(id, message === '' ? { kind: 'deny' } : { kind: 'deny', message })
  const alwaysAllow = decision.kind === 'permission' && decision.suggestions && decision.suggestions.length > 0 && decision.suggestionLabel
  const buttons = (
    <div className={styles.btns}>
      <Button variant="primary" disabled={busy} onClick={() => void answer(id, { kind: 'allow' })}>
        Allow once
      </Button>
      {alwaysAllow && (
        <Button disabled={busy} onClick={() => void answer(id, { kind: 'allow', alwaysAllow: true })}>
          Always allow ({decision.suggestionLabel})
        </Button>
      )}
      {row && (
        <>
          <Button disabled={busy} onClick={deny}>
            Deny
          </Button>
          {!noteOpen && (
            <Button variant="plain" disabled={busy} onClick={() => setNoteOpen(true)}>
              Add a note
            </Button>
          )}
        </>
      )}
    </div>
  )
  const noteField = (
    <input type="text" className={styles.field} aria-label={placeholder} placeholder={placeholder} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
  )
  if (row) {
    return (
      <>
        <div className={styles.row}>
          {lead}
          {buttons}
        </div>
        {noteOpen && noteField}
      </>
    )
  }
  return (
    <>
      {buttons}
      <div className={styles.deny}>
        {noteField}
        <Button disabled={busy} onClick={deny}>
          Deny
        </Button>
      </div>
    </>
  )
}

function DenyBox({ id, busy, label, placeholder }: { id: string; busy: boolean; label: string; placeholder: string }) {
  const [note, setNote] = useState('')
  const message = note.trim()
  return (
    <div className={styles.deny}>
      <input type="text" className={styles.field} aria-label={placeholder} placeholder={placeholder} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
      <Button disabled={busy} onClick={() => void answer(id, message === '' ? { kind: 'deny' } : { kind: 'deny', message })}>
        {label}
      </Button>
    </div>
  )
}

/**
 * Wording for a gate that asked because it couldn't fully read the command. It never says a rule matched:
 * it names the program when every rule it might hit is for the same one, and lists those rules.
 */
function unclearGate(candidates: GateRule[]): { title: string; mayRun?: string } {
  const programs = new Set(candidates.map((r) => (r.pattern ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''))
  const program = programs.size === 1 ? [...programs][0] : ''
  const title = `Sennit couldn't fully read this ${program ? `${program} ` : ''}command`
  if (candidates.length === 0) return { title }
  return { title, mayRun: `It may run something your gates ask about: ${candidates.map((r) => r.pattern || r.tool).join(', ')}` }
}

function Body({ decision, busy, compact }: { decision: Decision; busy: boolean; compact: boolean }) {
  const id = decision.id
  switch (decision.kind) {
    case 'permission':
    case 'gate': {
      const summary = actionSummary(decision.toolName, decision.input)
      const gateRule = decision.kind === 'gate' ? decision.gateRule : undefined
      const unclear = decision.kind === 'gate' && decision.gateUnclear === true ? unclearGate(decision.gateCandidates ?? []) : undefined
      const gateLine = unclear ? (
        compact ? (
          <div className={styles.note}>{unclear.mayRun ? `${unclear.title}. ${unclear.mayRun}` : unclear.title}</div>
        ) : (
          unclear.mayRun && <div className={styles.note}>{unclear.mayRun}</div>
        )
      ) : (
        gateRule && (
          <div className={styles.note}>
            Your gate: {gateRule.tool}
            {gateRule.pattern ? ` ${gateRule.pattern}` : ''}
          </div>
        )
      )
      if (compact) {
        // One row: the command in bold, the buttons on the right.
        return (
          <>
            <PermissionActions
              decision={decision}
              busy={busy}
              row
              lead={
                <div className={styles.what}>
                  <span className={styles.tool}>{decision.toolName}</span>
                  {summary !== '' && <b className={styles.command}>{summary}</b>}
                </div>
              }
            />
            <Reason decision={decision} />
            {gateLine}
            <FullInput input={decision.input} />
          </>
        )
      }
      return (
        <>
          <div className={styles.kind}>
            {unclear ? unclear.title : gateRule ? `Ask before ${gateRule.pattern || gateRule.tool}` : `Allow ${decision.toolName}?`}
          </div>
          {summary !== '' && <div className={styles.code}>{summary}</div>}
          <Reason decision={decision} />
          {gateLine}
          <FullInput input={decision.input} />
          <PermissionActions decision={decision} busy={busy} row={false} />
        </>
      )
    }
    case 'question': {
      const questions = questionsOf(decision.input)
      if (questions.length === 0) {
        // Nothing Sennit can show as a form: show what Claude sent, and a way out.
        return (
          <>
            <div className={styles.kind}>{decision.toolName}</div>
            <Reason decision={decision} />
            <RawInput input={decision.input} />
            <div className={styles.btns}>
              <Button disabled={busy} onClick={() => void answer(id, { kind: 'deny' })}>
                Deny
              </Button>
            </div>
          </>
        )
      }
      return <QuestionForm questions={questions} disabled={busy} onSubmit={(answers) => void answer(id, { kind: 'answers', answers })} />
    }
    case 'plan':
      return (
        <>
          <div className={styles.kind}>Approve this plan?</div>
          <Markdown text={typeof decision.input.plan === 'string' ? decision.input.plan : ''} />
          <FullInput input={decision.input} />
          <div className={styles.btns}>
            <Button variant="primary" disabled={busy} onClick={() => void answer(id, { kind: 'allow' })}>
              Approve
            </Button>
          </div>
          <DenyBox id={id} busy={busy} label="Reject" placeholder="Feedback for Claude" />
        </>
      )
    case 'other':
      return (
        <>
          <div className={styles.kind}>{decision.toolName}</div>
          <RawInput input={decision.input} />
          <div className={styles.btns}>
            <Button disabled={busy} onClick={() => void answer(id, { kind: 'deny' })}>
              Decline
            </Button>
          </div>
        </>
      )
  }
}

/** One open decision. `compact` is the inline copy in the conversation: a rail panel with the need bar, no session header. */
export function DecisionCard({ decision, compact = false, agentLabel }: { decision: Decision; compact?: boolean; agentLabel?: string }) {
  const { busy, error, gone } = useSyncExternalStore(subscribeUi, () => getUi(decision.id))
  return (
    <div className={`${styles.card}${compact ? ` ${styles.inline}` : ''}`} data-decision-id={decision.id} data-kind={decision.kind}>
      {!compact && <Header decision={decision} />}
      {compact && agentLabel && <div className={styles.note}>From subagent: {agentLabel}</div>}
      {gone ? (
        <div className={styles.gone} role="status">
          Already answered elsewhere
        </div>
      ) : (
        <Body decision={decision} busy={busy} compact={compact} />
      )}
      {error !== null && (
        <div className={styles.error} role="alert">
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
  return <DecisionCard decision={decision} compact agentLabel={item.agentLabel} />
}
