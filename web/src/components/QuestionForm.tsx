import { useId, useState } from 'react'
import { Button } from '../ui/Button.tsx'
import styles from './QuestionForm.module.css'

export type Question = { question: string; header?: string; options: { label: string; description?: string }[]; multiSelect?: boolean }

const OTHER = -1

type Choice = { picked: number[]; other: string }
const NONE: Choice = { picked: [], other: '' }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The questions out of an `AskUserQuestion` input, tolerating a malformed one. */
export function questionsOf(input: Record<string, unknown>): Question[] {
  if (!Array.isArray(input.questions)) return []
  return input.questions.filter(isRecord).map((q) => ({
    question: typeof q.question === 'string' ? q.question : '',
    ...(typeof q.header === 'string' ? { header: q.header } : {}),
    options: Array.isArray(q.options)
      ? q.options.filter(isRecord).map((o) => ({
          label: typeof o.label === 'string' ? o.label : '',
          ...(typeof o.description === 'string' ? { description: o.description } : {}),
        }))
      : [],
    ...(q.multiSelect === true ? { multiSelect: true } : {}),
  }))
}

/** The answer text for one question, or null while it is unanswered (or Other is chosen with no text). */
function answerOf(q: Question, c: Choice): string | null {
  if (c.picked.length === 0) return null
  const parts: string[] = []
  // Options in their listed order, then Other.
  for (const i of [...c.picked].sort((a, b) => Number(a === OTHER) - Number(b === OTHER) || a - b)) {
    if (i === OTHER) {
      if (c.other.trim() === '') return null
      parts.push(c.other.trim())
    } else parts.push(q.options[i]?.label ?? '')
  }
  return parts.join(', ')
}

/** Every question of one card: radios for single choice, checkboxes for multi-select, and an "Other" with free text. */
export function QuestionForm({ questions, disabled, onSubmit }: { questions: Question[]; disabled: boolean; onSubmit: (answers: Record<string, string>) => void }) {
  const base = useId()
  const [choices, setChoices] = useState<Choice[]>(() => questions.map(() => NONE))

  const patch = (qi: number, fn: (c: Choice) => Choice) => setChoices((cs) => cs.map((c, i) => (i === qi ? fn(c) : c)))

  const answers = questions.map((q, i) => answerOf(q, choices[i] ?? NONE))
  const complete = questions.length > 0 && answers.every((a) => a !== null)

  const submit = () => {
    if (!complete || disabled) return
    onSubmit(Object.fromEntries(questions.map((q, i) => [q.question, answers[i] as string])))
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {questions.map((q, qi) => {
        const c = choices[qi] ?? NONE
        const toggle = (i: number) =>
          patch(qi, (cur) => ({
            ...cur,
            picked: q.multiSelect ? (cur.picked.includes(i) ? cur.picked.filter((p) => p !== i) : [...cur.picked, i]) : [i],
          }))
        const row = (i: number, label: string, description?: string) => (
          <label key={i} className={styles.option}>
            <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${base}-${qi}`} checked={c.picked.includes(i)} disabled={disabled} onChange={() => toggle(i)} />
            <span>
              {label}
              {description && <span className={styles.description}>{description}</span>}
            </span>
          </label>
        )
        return (
          <fieldset key={qi} className={styles.question} disabled={disabled}>
            <legend className={styles.legend}>
              {q.header && <span className={styles.tag}>{q.header}</span>} {q.question}
            </legend>
            {q.options.map((o, i) => row(i, o.label, o.description))}
            {row(OTHER, 'Other')}
            {c.picked.includes(OTHER) && (
              <input
                type="text"
                className={styles.other}
                aria-label={`Other answer for ${q.question}`}
                value={c.other}
                disabled={disabled}
                onChange={(e) => patch(qi, (cur) => ({ ...cur, other: e.target.value }))}
              />
            )}
          </fieldset>
        )
      })}
      <Button type="submit" variant="primary" className={styles.submit} disabled={disabled || !complete}>
        Send answer
      </Button>
    </form>
  )
}
