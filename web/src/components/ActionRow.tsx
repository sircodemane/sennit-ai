import { useState } from 'react'
import { actionSummary } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import { Button } from '../ui/Button.tsx'
import { CodeBox } from '../ui/CodeBox.tsx'
import styles from './ActionRow.module.css'
import verdictStyles from './ClosedDecision.module.css'
import { ALLOWED, DENIED } from './ClosedDecision.tsx'
// ActionRow and Item import each other on purpose: both only reference the other inside render functions, never at
// module load, and buildTimeline guarantees the children tree is finite.
import { Item } from './Item.tsx'

export type ActionItem = Extract<TimelineItem, { kind: 'action' }>

const SUMMARY_MAX = 80
const RESULT_LINES = 200

const clip = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s)

/** The short result shown at the right of a tool row, when one can be told from the call. */
export function actionResultLabel(item: ActionItem): string | undefined {
  if (item.result?.ok === false) return 'failed'
  if (item.task) return item.task.status
  const content = item.result?.content
  if (content === undefined) return undefined
  if (item.name === 'Bash') {
    // Vitest prints "Test Files  2 passed" before "Tests  12 passed": prefer the Tests line, else the last count.
    const passed = /\bTests\s+(\d+) passed/.exec(content)?.[1] ?? [...content.matchAll(/(\d+) passed/g)].pop()?.[1]
    if (passed) return `${passed} passed`
  }
  if (item.name === 'Glob') {
    const n = content.split('\n').filter(Boolean).length
    return `${n} ${n === 1 ? 'file' : 'files'}`
  }
  return undefined
}

/** Plain preformatted text in a code block, cut to the first lines until "Show all". Copy always takes all of it. */
function CappedText({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const lines = text.split('\n')
  const cut = !all && lines.length > RESULT_LINES
  return (
    <>
      <CodeBox text={text}>
        <pre className={styles.code}>{cut ? lines.slice(0, RESULT_LINES).join('\n') : text}</pre>
      </CodeBox>
      {cut && (
        <Button onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </Button>
      )}
    </>
  )
}

/** A denied call's result is the denial, not an error. */
function ResultView({ result, denied }: { result: NonNullable<ActionItem['result']>; denied: boolean }) {
  return (
    <div>
      {!result.ok && !denied && <strong className={styles.errorLabel}>Error</strong>}
      <CappedText text={result.content} />
      {result.truncated && <div className={styles.note}>Output truncated</div>}
    </div>
  )
}

/**
 * One tool call: arrow, name, short argument, your verdict if a card asked, and a result label; expandable to your
 * note, its input and result, with any subagent activity nested below.
 */
export function ActionRow({ item }: { item: ActionItem }) {
  const [open, setOpen] = useState(false)
  const full = actionSummary(item.name, item.input)
  const denied = item.decision?.outcome === 'deny'
  const verdict = item.decision ? (denied ? DENIED : ALLOWED) : undefined
  const note = item.decision?.note
  const failed = item.result?.ok === false && !denied
  const label = denied ? undefined : actionResultLabel(item)
  const headClass = [styles.head, open && styles.open, failed && styles.failed].filter(Boolean).join(' ')
  return (
    <div className={styles.action}>
      <button type="button" className={headClass} aria-expanded={open} title={full} onClick={() => setOpen(!open)}>
        <span className={styles.arrow} aria-hidden="true">
          {open ? '▼' : '▶'}
        </span>
        <span className={styles.name}>{item.name}</span>
        <span className={styles.arg}>{clip(full)}</span>
        {verdict && <span className={`${verdictStyles.verdict} ${verdictStyles[verdict.tone]}`}>{verdict.label}</span>}
        {note && <span className={verdictStyles.note}>with your note</span>}
        {label && <span className={styles.label}>{label}</span>}
      </button>
      {open && (
        <div className={styles.detail}>
          {note && (
            <div className={styles.yourNote}>
              <div className={verdictStyles.label}>Your note</div>
              <blockquote className={verdictStyles.quote}>{note}</blockquote>
            </div>
          )}
          <CappedText text={JSON.stringify(item.input, null, 2) ?? ''} />
          {item.result ? <ResultView result={item.result} denied={denied} /> : <div className={styles.note}>No result yet</div>}
          {item.skillText !== undefined && (
            <>
              <div className={styles.note}>Skill text</div>
              <CappedText text={item.skillText} />
            </>
          )}
        </div>
      )}
      {item.children.length > 0 && (
        <div className={styles.children}>
          {item.children.map((c, i) => (
            <Item key={'id' in c ? c.id : i} item={c} />
          ))}
        </div>
      )}
    </div>
  )
}
