import { useState } from 'react'
import { actionSummary } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import { Item } from './Item.tsx'

type ActionItem = Extract<TimelineItem, { kind: 'action' }>

const SUMMARY_MAX = 80
const RESULT_LINES = 200

const clip = (s: string) => (s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s)

function ResultView({ result }: { result: NonNullable<ActionItem['result']> }) {
  const [all, setAll] = useState(false)
  const lines = result.content.split('\n')
  const cut = !all && lines.length > RESULT_LINES
  return (
    <div className={result.ok ? 'result' : 'result result-error'}>
      {!result.ok && <strong className="result-label">Error</strong>}
      <pre>{cut ? lines.slice(0, RESULT_LINES).join('\n') : result.content}</pre>
      {cut && (
        <button type="button" onClick={() => setAll(true)}>
          Show all {lines.length} lines
        </button>
      )}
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
          <pre className="action-input">{JSON.stringify(item.input, null, 2)}</pre>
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
