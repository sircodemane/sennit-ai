import { useId, useState } from 'react'
import { shellToolKind } from '../../../shared/tools.ts'
import type { DecisionOutcome } from '../../../shared/types.ts'
import { actionSummary, type DecisionItem } from '../timeline.ts'
import styles from './ClosedDecision.module.css'
import { questionsOf } from './QuestionForm.tsx'

type Verdict = { label: string; tone: 'ok' | 'need' | 'accent' | 'muted' }

/** How an allow or a deny reads, here and on a tool call the card folded into. */
export const ALLOWED: Verdict = { label: '✓ Allowed', tone: 'ok' }
export const DENIED: Verdict = { label: '✕ Denied', tone: 'need' }

function verdictOf(closed: NonNullable<DecisionItem['closed']>): Verdict {
  if (closed.how === 'withdrawn') return { label: 'Withdrawn', tone: 'muted' }
  const o: DecisionOutcome | undefined = closed.outcome
  if (!o) return { label: 'Closed', tone: 'muted' }
  if (o.kind === 'allow') return ALLOWED
  if (o.kind === 'deny') return DENIED
  return { label: '✓ Answered', tone: 'accent' }
}

/** One line saying what was decided, opening to the tool and its arguments, your note, or every answer. */
export function ClosedDecision({ item }: { item: DecisionItem }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const closed = item.closed ?? { how: 'answered' as const }
  const verdict = verdictOf(closed)
  const outcome = closed.outcome
  const answers = outcome?.kind === 'answers' ? outcome.answers : undefined
  const questions = questionsOf(item.input)
  // Question text -> chosen answer, in the order the questions were asked, then any answer without a known question.
  const pairs: [string, string][] = answers
    ? [
        ...questions.filter((q) => q.question in answers).map((q): [string, string] => [q.question, answers[q.question] ?? '']),
        ...Object.entries(answers).filter(([q]) => !questions.some((x) => x.question === q)),
      ]
    : []
  const note = outcome?.kind === 'deny' ? outcome.message : undefined
  const summary = actionSummary(item.toolName, item.input)
  const toolLabel = shellToolKind(item.toolName) ? `${item.toolName} command` : item.toolName
  const [first, ...rest] = pairs

  return (
    <div className={styles.closed}>
      <button type="button" className={styles.line} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <span className={styles.arrow} aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className={`${styles.verdict} ${styles[verdict.tone]}`}>{verdict.label}</span>
        {first ? (
          <span className={styles.arg}>
            {first[0]} <span className={styles.answer}>{first[1]}</span>
            {rest.length > 0 && <span className={styles.more}> and {rest.length} more</span>}
          </span>
        ) : (
          summary !== '' && <span className={styles.arg}>{summary}</span>
        )}
        {note !== undefined && note !== '' && <span className={styles.note}>with your note</span>}
      </button>
      {open && (
        <div id={panelId} className={styles.panel}>
          {answers ? (
            pairs.map(([q, a]) => (
              <div key={q} className={styles.qa}>
                <div className={styles.q}>{q}</div>
                <div className={styles.a}>{a}</div>
              </div>
            ))
          ) : (
            <>
              <div className={styles.label}>{toolLabel}</div>
              <pre className={styles.code}>{shellToolKind(item.toolName) && summary !== '' ? summary : JSON.stringify(item.input, null, 2)}</pre>
            </>
          )}
          {note !== undefined && note !== '' && (
            <>
              <div className={styles.label}>Your note</div>
              <blockquote className={styles.quote}>{note}</blockquote>
            </>
          )}
        </div>
      )}
    </div>
  )
}
