import { useEffect, useRef, useState } from 'react'
import { ApiError, errorMessage, get, post } from '../api.ts'
import type { TaskList, TaskRow } from '../backgroundTasks.ts'
import { formatDuration } from '../format.ts'
import { ErrorLine } from '../ui/ErrorLine.tsx'
import styles from './TaskTray.module.css'
import { useNow } from './TurnFooter.tsx'

const POLL_MS = 3000
const STATUS_WORD = { completed: 'done', failed: 'failed', stopped: 'stopped' } as const

const storageKey = (sessionId: string) => `sennit.tray.${sessionId}`

function readOpen(sessionId: string): boolean {
  try {
    return window.localStorage.getItem(storageKey(sessionId)) === 'open'
  } catch {
    return false
  }
}

function writeOpen(sessionId: string, open: boolean): void {
  try {
    window.localStorage.setItem(storageKey(sessionId), open ? 'open' : 'closed')
  } catch {
    // blocked storage: the choice still applies for this visit
  }
}

const isMainSession = (t: TaskRow) => t.subagentType === 'main-session'
type IsAgentCall = (toolUseId: string) => boolean
/** An agent task with a call to open. A task with no kind is an agent too when its toolUseId is an Agent call. */
const linksToAgent = (t: TaskRow, isAgentCall: IsAgentCall) =>
  t.toolUseId !== undefined && !isMainSession(t) && (t.kind === 'local_agent' || (t.kind === undefined && isAgentCall(t.toolUseId)))
const kindLabel = (t: TaskRow, isAgentCall: IsAgentCall) =>
  t.kind === 'local_bash' ? 'shell' : linksToAgent(t, isAgentCall) ? 'agent ›' : t.kind === 'local_agent' ? 'agent' : (t.kind ?? '')

/**
 * A task's output, read when shown, then every 3 s while the task runs, and once more when it stops running.
 * While polling, one failed read keeps what is shown (a blip shouldn't flash an error); a second in a row shows the
 * error, until a read succeeds. A server's answer (an ApiError) and a single read show their error at once.
 */
function OutputBox({ sessionId, task }: { sessionId: string; task: TaskRow }) {
  const [text, setText] = useState<string>()
  const box = useRef<HTMLPreElement>(null)
  const running = task.status === 'running'
  useEffect(() => {
    let live = true
    let failures = 0
    const load = () => {
      get<{ output: string }>(`/api/sessions/${sessionId}/tasks/${task.id}/output`).then(
        (r) => {
          failures = 0
          if (live) setText(r.output)
        },
        (err: unknown) => {
          failures += 1
          if (live && (!running || failures >= 2 || err instanceof ApiError)) setText(errorMessage(err))
        },
      )
    }
    load()
    if (!running) return () => void (live = false)
    const timer = setInterval(load, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [sessionId, task.id, running])
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])
  return (
    <pre className={styles.output} ref={box}>
      {text === undefined ? '' : text === '' ? 'No output yet.' : text}
    </pre>
  )
}

type Shared = { sessionId: string; onOpenAgent(toolUseId: string): void; isAgentCall: IsAgentCall; shown: Set<string>; toggleOutput(id: string): void }

function Row({ task, now, sessionId, onOpenAgent, isAgentCall, shown, toggleOutput }: Shared & { task: TaskRow; now: number }) {
  const showOutput = shown.has(task.id)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string>()
  const running = task.status === 'running'
  const agent = linksToAgent(task, isAgentCall)
  const clickable = agent || task.hasOutput
  const onClick = () => {
    if (agent) onOpenAgent(task.toolUseId!)
    else if (task.hasOutput) toggleOutput(task.id)
  }
  const stop = () => {
    setStopping(true)
    setStopError(undefined)
    post(`/api/sessions/${sessionId}/tasks/${task.id}/stop`).catch((err) => {
      setStopping(false)
      setStopError(errorMessage(err))
    })
  }
  const started = task.startedAt === undefined ? NaN : Date.parse(task.startedAt)
  const age = running ? (Number.isNaN(started) ? '' : formatDuration(now - started)) : STATUS_WORD[task.status as keyof typeof STATUS_WORD]
  const cls = [styles.row, showOutput && styles.open, running ? styles.running : task.status === 'completed' ? styles.done : styles[task.status]].filter(Boolean).join(' ')
  const Main = clickable ? 'button' : 'div'
  return (
    <>
      <div className={cls}>
        <Main
          className={`${styles.main} ${clickable ? styles.clickable : ''}`}
          {...(clickable ? { type: 'button' as const, onClick, ...(agent ? {} : { 'aria-expanded': showOutput }) } : {})}
          title={task.description}
        >
          <span className={styles.dot} aria-hidden="true">
            ●
          </span>
          <span className={styles.desc}>{task.description}</span>
          <span className={styles.kind}>{kindLabel(task, isAgentCall)}</span>
          <span className={styles.age}>{age}</span>
        </Main>
        {running && (
          <button type="button" className={styles.stop} disabled={stopping} onClick={stop}>
            {stopping ? 'stopping…' : 'Stop'}
          </button>
        )}
      </div>
      {running && stopError && <ErrorLine className={styles.error} message={stopError} onDismiss={() => setStopError(undefined)} />}
      {!running && task.summary && <div className={styles.summary}>{task.summary}</div>}
      {showOutput && <OutputBox sessionId={sessionId} task={task} />}
    </>
  )
}

function Rows({ tasks, ...shared }: Shared & { tasks: TaskRow[] }) {
  const now = useNow()
  return (
    <>
      {tasks.map((t) => (
        <Row key={t.id} task={t} now={now} {...shared} />
      ))}
    </>
  )
}

/** The background tasks of a session as a tray above the message box: one line when closed, the rows when open. */
export function TaskTray(props: TrayProps) {
  // One tray per session: its open state and boxes belong to that session.
  return <SessionTray key={props.sessionId} {...props} />
}

type TrayProps = { sessionId: string; tasks: TaskList; onOpenAgent(toolUseId: string): void; isAgentCall?(toolUseId: string): boolean }

function SessionTray({ sessionId, tasks, onOpenAgent, isAgentCall = () => false }: TrayProps) {
  const [open, setOpenState] = useState(() => readOpen(sessionId))
  const [watchOpen, setWatchOpen] = useState(false)
  const [finishedOpen, setFinishedOpen] = useState(false)
  // Kept here, not in the row: a task that finishes moves to another list and its open output box stays open.
  const [shown, setShown] = useState<Set<string>>(() => new Set())
  // Kept here, not in a Clear button: Clear moves between the header and the Finished fold, and its error stays.
  const [clearError, setClearError] = useState<string>()
  const { running, watching, finished } = tasks
  const onlyFinished = running.length + watching.length === 0
  // The fold opens on its own only when a row with an open box moves into it: it finished, or the fold
  // comes back after the 'only finished' view (which shows finished rows directly).
  const liveKey = [...running, ...watching].map((t) => t.id).join('\n')
  const [prev, setPrev] = useState({ liveKey, onlyFinished })
  if (prev.liveKey !== liveKey || prev.onlyFinished !== onlyFinished) {
    const wasLive = new Set(prev.liveKey.split('\n'))
    const foldReturns = prev.onlyFinished && !onlyFinished
    if (finished.some((t) => shown.has(t.id) && (foldReturns || wasLive.has(t.id)))) setFinishedOpen(true)
    setPrev({ liveKey, onlyFinished })
  }
  if (running.length + watching.length + finished.length === 0) return null

  const setOpen = (value: boolean) => {
    setOpenState(value)
    writeOpen(sessionId, value)
  }
  const clear = () => {
    setClearError(undefined)
    post(`/api/sessions/${sessionId}/tasks/clear-finished`).catch((err) => setClearError(errorMessage(err)))
  }
  const clearErrorLine = clearError && <ErrorLine className={styles.error} message={clearError} onDismiss={() => setClearError(undefined)} />
  const arrow = open ? '▾' : '▸'
  const onlyWatching = running.length === 0 && finished.length === 0
  const toggleOutput = (id: string) =>
    setShown((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const rows = (list: TaskRow[]) => <Rows tasks={list} sessionId={sessionId} onOpenAgent={onOpenAgent} isAgentCall={isAgentCall} shown={shown} toggleOutput={toggleOutput} />

  return (
    <div className={styles.wrap}>
      <div className={styles.tray}>
        <div className={`${styles.header} ${running.length === 0 ? styles.muted : ''}`}>
          <button type="button" className={styles.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
            <span aria-hidden="true">{arrow}</span>
            {running.length > 0 ? (
              <>
                <span className={styles.live} aria-hidden="true">
                  ●
                </span>
                <span>{`${running.length} running in the background`}</span>
                {!open && <span className={styles.preview}>{running.map((t) => t.description).join(' · ')}</span>}
              </>
            ) : onlyFinished ? (
              <span>{`Nothing running · ${finished.length} finished`}</span>
            ) : (
              <span>{`◦ Watching (${watching.length})`}</span>
            )}
          </button>
          {onlyFinished && (
            <button type="button" className={styles.link} onClick={clear}>
              Clear
            </button>
          )}
        </div>
        {onlyFinished && clearErrorLine}
        {open && (
          <>
            {rows(running)}
            {watching.length > 0 &&
              (onlyWatching ? (
                rows(watching)
              ) : (
                <>
                  <div className={styles.fold}>
                    <button type="button" className={styles.toggle} aria-expanded={watchOpen} onClick={() => setWatchOpen(!watchOpen)}>
                      <span aria-hidden="true">{watchOpen ? '▾' : '▸'}</span>
                      <span>{`◦ Watching (${watching.length})`}</span>
                    </button>
                  </div>
                  {watchOpen && rows(watching)}
                </>
              ))}
            {finished.length > 0 &&
              (onlyFinished ? (
                rows(finished)
              ) : (
                <>
                  <div className={styles.fold}>
                    <button type="button" className={styles.toggle} aria-expanded={finishedOpen} onClick={() => setFinishedOpen(!finishedOpen)}>
                      <span aria-hidden="true">{finishedOpen ? '▾' : '▸'}</span>
                      <span>{`Finished (${finished.length})`}</span>
                    </button>
                    <button type="button" className={styles.link} onClick={clear}>
                      Clear
                    </button>
                  </div>
                  {clearErrorLine}
                  {finishedOpen && rows(finished)}
                </>
              ))}
          </>
        )}
      </div>
    </div>
  )
}
