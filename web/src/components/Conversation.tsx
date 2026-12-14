import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MutableRefObject, ReactNode } from 'react'
import { anchorAt, getScrollPlace, saveScrollPlace } from '../scrollPlace.ts'
import { closeAgentPanel, isAgentPanelOpen, openAgentPanel } from '../agentPanel.ts'
import { useSennit } from '../store.ts'
import { clearedIds, listBackgroundTasks } from '../backgroundTasks.ts'
import { useDraftCadence } from '../draftCadence.ts'
import { listSubagents, pickAgent, shownAgents, topAgentFor } from '../subagents.ts'
import { buildTimeline, draftItem, foldRuns, splitUpNext } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import { useSessionEvents } from '../useSessionEvents.ts'
import { usePanelMode } from '../useWide.ts'
import { Button } from '../ui/Button.tsx'
import { Chip } from '../ui/Chip.tsx'
import styles from './Conversation.module.css'
import { AgentViewContext } from './agentView.ts'
import type { AgentView } from './agentView.ts'
import { Item } from './Item.tsx'
import { SessionSettings } from './SessionSettings.tsx'
import { SubagentPanel } from './SubagentPanel.tsx'
import { TaskTray } from './TaskTray.tsx'
import { TurnFooter } from './TurnFooter.tsx'

/** How close to the bottom (px) still counts as "at the bottom" for sticking. */
export const STICK_PX = 40

/**
 * Used while the scroller reports no size (jsdom never lays out; a hidden pane measures 0), so rows still render.
 * Any real size is measured and wins.
 */
const FALLBACK_RECT = { width: 800, height: 600 }

const itemKey = (items: TimelineItem[], i: number): string => {
  const it = items[i]!
  return 'id' in it ? (it.kind === 'text' ? it.key ?? it.id : it.id) : `${it.kind}:${i}`
}

/** `scrollTo` is filled with a function that brings a row (by index) to the middle, whether or not it is rendered yet. */
function Timeline({ sessionId, items, scrollTo }: { sessionId: string; items: TimelineItem[]; scrollTo: MutableRefObject<((index: number) => void) | null> }) {
  const scroller = useRef<HTMLDivElement>(null)
  // Where this session was left, read once: a session opened for the first time starts following the latest.
  const [place] = useState(() => getScrollPlace(sessionId))
  const stick = useRef(place?.stuck ?? true)
  const [away, setAway] = useState(!stick.current)

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 48,
    overscan: 10,
    getItemKey: (i) => itemKey(items, i),
    initialRect: FALLBACK_RECT,
    initialMeasurementsCache: place?.sizes ?? [],
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
  })

  useEffect(() => {
    scrollTo.current = (index) => virtualizer.scrollToIndex(index, { align: 'center' })
    return () => {
      scrollTo.current = null
    }
  }, [scrollTo, virtualizer])

  // Back where this session was left: the same first row, as far into it as before. If that row is gone, the top.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !place || place.stuck || place.key === undefined) return
    const i = items.findIndex((_, j) => itemKey(items, j) === place.key)
    if (i < 0) return
    el.scrollTop = (virtualizer.getOffsetForIndex(i, 'start')?.[0] ?? 0) + (place.offset ?? 0)
  }, []) // only on mount: after that, the usual rules below

  // Keep the measured row heights for the next visit; the virtualizer's cache does not need the DOM.
  useEffect(() => () => saveScrollPlace(sessionId, { sizes: virtualizer.takeSnapshot() }), [sessionId, virtualizer])

  const total = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items, total])

  const onScroll = () => {
    const el = scroller.current!
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX
    stick.current = atBottom
    setAway(!atBottom)
    saveScrollPlace(sessionId, atBottom ? { stuck: true } : { stuck: false, ...anchorAt(virtualizer.getVirtualItems(), el.scrollTop) })
  }
  const jump = () => {
    stick.current = true
    setAway(false)
    saveScrollPlace(sessionId, { stuck: true })
    const el = scroller.current!
    el.scrollTop = el.scrollHeight
  }

  return (
    <div className={styles.body}>
      <div className={styles.scroll} ref={scroller} onScroll={onScroll}>
        <div className={styles.column} style={{ height: total }}>
          {virtualizer.getVirtualItems().map((v) => (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              className={['action', 'run'].includes(items[v.index]!.kind) ? `${styles.row} ${styles.toolRow}` : styles.row}
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${v.start}px)` }}
            >
              <Item item={items[v.index]!} />
            </div>
          ))}
        </div>
      </div>
      {away && (
        <Button className={styles.jump} onClick={jump}>
          Jump to latest
        </Button>
      )}
    </div>
  )
}

/**
 * The middle region: header, the virtualised timeline, and a slot (children) under it for the composer.
 * With subagentPanel, a wide window also lists the session's subagents in a track beside it; a middle-width one shows
 * that track only while it is open (agentPanel.ts), in Needs you's place.
 */
export function Conversation({ children, heading, subagentPanel }: { children?: ReactNode; heading?: string; subagentPanel?: boolean }) {
  const id = useSennit((s) => s.selectedSessionId)
  const session = useSennit((s) => (s.selectedSessionId ? s.sessions[s.selectedSessionId] : undefined))
  const { events, loading, error, retry } = useSessionEvents(id)
  const { timeline: items, upNext } = useMemo(() => {
    if (!events) return { timeline: [], upNext: [] }
    const split = splitUpNext(buildTimeline(events))
    return { ...split, timeline: foldRuns(split.timeline) }
  }, [events])
  // The reply being written goes last, apart from the timeline above: a draft update never rebuilds it. A long draft
  // renders slowly, so its text is updated at a cadence that leaves the page time for everything else.
  const draft = useDraftCadence(useSennit((s) => (s.selectedSessionId ? s.drafts[s.selectedSessionId] : undefined)))
  const rows = useMemo(() => (draft ? [...items, draftItem(items, draft)] : items), [items, draft])

  const mode = usePanelMode()
  const wide = subagentPanel === true && mode === 'wide'
  const middle = subagentPanel === true && mode === 'middle'
  const open = useSennit(isAgentPanelOpen)
  const showPanel = wide || (middle && open)
  // The pick belongs to one session: leaving it drops the pick, so any session (this one again too) starts from the rule.
  const [pick, setPick] = useState<{ sessionId: string | null; agentId: string }>()
  if (pick && pick.sessionId !== id) setPick(undefined)
  const agents = useMemo(() => listSubagents(items), [items])
  const cleared = useMemo(() => clearedIds(events ?? []), [events])
  const shown = useMemo(() => shownAgents(agents, cleared), [agents, cleared])
  const selectedId = pickAgent(shown, pick?.sessionId === id ? pick.agentId : undefined)
  const select = useCallback((agentId: string) => setPick({ sessionId: id, agentId }), [id])
  // Middle range: open the panel (remembering what had focus, for × and Esc to return to), then pick the agent.
  const openInPanel = useCallback(
    (agentId: string) => {
      if (!open && id !== null) openAgentPanel(id, document.activeElement)
      select(agentId)
    },
    [open, id, select],
  )
  // Nothing left to list (Clear, say): the panel closes and Needs you comes back. Focus moves only if it was lost with the panel.
  useEffect(() => {
    if (middle && open && shown.length === 0) {
      closeAgentPanel({ restoreFocus: document.activeElement === document.body || document.activeElement === null })
    }
  }, [middle, open, shown.length])
  const liveTasks = session?.liveTasks
  const tasks = useMemo(() => listBackgroundTasks(events ?? [], liveTasks ?? []), [events, liveTasks])
  // From a tray row: the panel shows the top-level agent holding that call (opening it in the middle range); narrow, the timeline scrolls to its row (through the virtualizer: the row may not be rendered).
  const timelineScroll = useRef<((index: number) => void) | null>(null)
  const openAgent = useCallback(
    (toolUseId: string) => {
      const top = topAgentFor(agents, toolUseId)
      if (top === undefined) return
      if (wide) select(top)
      else if (middle) openInPanel(top)
      else {
        const index = items.findIndex((it) => it.kind === 'action' ? it.id === top : it.kind === 'run' && it.actions.some((a) => a.id === top))
        if (index >= 0) timelineScroll.current?.(index)
      }
    },
    [agents, items, wide, middle, select, openInPanel],
  )
  // Middle range: a chat agent row opens the panel rather than expanding, and shows as picked only while it is open.
  const agentView = useMemo<AgentView>(
    () =>
      wide
        ? { mode: 'panel', selectedId, select }
        : middle
          ? { mode: 'panel', selectedId: open ? selectedId : undefined, select: openInPanel }
          : { mode: 'inline' },
    [wide, middle, open, selectedId, select, openInPanel],
  )

  // The same wrapper in every state, so the chat column does not move when a session opens or loads.
  const wrap = (main: ReactNode) =>
    !subagentPanel ? (
      main
    ) : (
      <div className={styles.sessionView} data-wide={showPanel}>
        <AgentViewContext.Provider value={agentView}>{main}</AgentViewContext.Provider>
        {showPanel && (
          <SubagentPanel
            agents={agents}
            selectedId={selectedId}
            sessionId={id!}
            cleared={cleared}
            onSelect={select}
            onClose={middle ? () => closeAgentPanel({ restoreFocus: true }) : undefined}
          />
        )}
      </div>
    )

  if (id === null || !session) {
    return wrap(
      <main className={styles.conversation} aria-label="Conversation">
        <div className={styles.body}>
          <div className={styles.status}>Pick a session on the left, or start a new one.</div>
        </div>
        {children}
      </main>,
    )
  }

  return wrap(
    <main className={styles.conversation} aria-label="Conversation">
      <div className={styles.header}>
        <div className={styles.title}>{heading ?? session.title}</div>
        <div className={styles.chips}>
          <SessionSettings key={session.id} session={session} />
          {session.branch && (
            <Chip mono title="Branch">
              {session.branch}
            </Chip>
          )}
        </div>
        {session.error && <div className={styles.error}>{session.error}</div>}
      </div>
      {error !== null ? (
        <div className={styles.status} role="alert">
          <p className={styles.errorText}>{error}</p>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : events === undefined || loading ? (
        <div className={styles.status}>Loading…</div>
      ) : rows.length === 0 && upNext.length === 0 ? (
        <div className={styles.status}>
          <div className={styles.statusTitle}>Nothing here yet</div>
          <div>Send a message to start this session.</div>
        </div>
      ) : rows.length === 0 ? (
        // Only queued messages (a new session's prompt waits in Up next until Claude has started).
        <div className={styles.status}>{session.state === 'starting' && 'Starting…'}</div>
      ) : (
        <Timeline key={id} sessionId={id} items={rows} scrollTo={timelineScroll} />
      )}
      <TaskTray sessionId={id} tasks={tasks} onOpenAgent={openAgent} isAgentCall={(toolUseId) => topAgentFor(agents, toolUseId) !== undefined} />
      <TurnFooter sessionId={id} />
      {children}
    </main>,
  )
}
