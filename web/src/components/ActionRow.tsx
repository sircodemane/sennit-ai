import { useState } from 'react'
import { actionSummary } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
// ActionRow and Item import each other on purpose: both only reference the other inside render functions, never at
// module load, and buildTimeline guarantees the children tree is finite.
import { Item } from './Item.tsx'

type ActionItem = Extract<TimelineItem, { kind: 'action' }>

const SUMMARY_MAX = 80
const RESULT_LINES = 200

const clip = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s)

/** Plain preformatted text, cut to the first lines until "Show all". */
function CappedText({ text, className }: { text: string; className?: string }) {
  const [all, setAll] = useState(false)
  const lines = text.split('\n')
  const cut = !all && lines.length > RESULT_LINES
  return (
    <>
      <pre className={className}>{cut ? lines.slice(0, RESULT_LINES).join('\n') : text}</pre>
      {cut && (
        <button type="button" onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </button>
      )}
    </>
  )
}

function ResultView({ result }: { result: NonNullable<ActionItem['result']> }) {
  return (
    <div className={result.ok ? 'result' : 'result result-error'}>
      {!result.ok && <strong className="result-label">Error</strong>}
      <CappedText text={result.content} />
      {result.truncated && <div className="muted small">Output truncated</div>}
    </div>
  )
}

/** One tool call: `Name(summary)`, expandable to its input and result, with any subagent activity nested below. */
export function ActionRow({ item }: { item: ActionItem }) {
  const [open, setOpen] = useState(false)
  const full = actionSummary(item.name, item.input)
  const failed = item.result?.ok === false
  return (
    <div className="action">
      <button type="button" className={failed ? 'action-head action-failed' : 'action-head'} aria-expanded={open} title={full} onClick={() => setOpen(!open)}>
        <span className="action-label">{`${item.name}(${clip(full)})`}</span>
        {failed && <span className="action-flag"> failed</span>}
        {item.task && <span className="action-task"> {item.task.status}</span>}
      </button>
      {item.task?.summary && <div className="action-summary muted small">{item.task.summary}</div>}
      {open && (
        <div className="action-detail">
          <CappedText className="action-input" text={JSON.stringify(item.input, null, 2) ?? ''} />
          {item.result ? <ResultView result={item.result} /> : <div className="muted small">No result yet</div>}
        </div>
      )}
      {item.children.length > 0 && (
        <div className="action-children">
          {item.children.map((c, i) => (
            <Item key={'id' in c ? c.id : i} item={c} />
          ))}
        </div>
      )}
    </div>
  )
}
