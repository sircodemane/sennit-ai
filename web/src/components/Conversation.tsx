import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { EventEnvelope } from '../../../shared/types.ts'
import { useSennit } from '../store.ts'
import { buildTimeline, splitUpNext } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import { useSessionEvents } from '../useSessionEvents.ts'
import { modelLabel, effortLabel } from '../sessionLabels.ts'
import { Button } from '../ui/Button.tsx'
import { Chip } from '../ui/Chip.tsx'
import styles from './Conversation.module.css'
import { Item } from './Item.tsx'
import { TurnFooter } from './TurnFooter.tsx'

/** How close to the bottom (px) still counts as "at the bottom" for sticking. */
const STICK_PX = 40

/**
 * Used while the scroller reports no size (jsdom never lays out; a hidden pane measures 0), so rows still render.
 * Any real size is measured and wins.
 */
const FALLBACK_RECT = { width: 800, height: 600 }

function latestBackgroundCount(events: EventEnvelope[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!.event
    if (e.type === 'background') return e.tasks.length
  }
  return 0
}

const itemKey = (items: TimelineItem[], i: number): string => {
  const it = items[i]!
  return 'id' in it ? it.id : `${it.kind}:${i}`
}

function Timeline({ items }: { items: TimelineItem[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [away, setAway] = useState(false)

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 48,
    overscan: 10,
    getItemKey: (i) => itemKey(items, i),
    initialRect: FALLBACK_RECT,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect)),
  })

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
  }
  const jump = () => {
    stick.current = true
    setAway(false)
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
              className={items[v.index]!.kind === 'action' ? `${styles.row} ${styles.toolRow}` : styles.row}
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

/** The middle region: header, the virtualised timeline, and a slot (children) under it for the composer. */
export function Conversation({ children }: { children?: ReactNode }) {
  const id = useSennit((s) => s.selectedSessionId)
  const session = useSennit((s) => (s.selectedSessionId ? s.sessions[s.selectedSessionId] : undefined))
  const models = useSennit((s) => s.settings?.cache.models ?? null)
  const { events, loading, error, retry } = useSessionEvents(id)
  const background = useMemo(() => (events ? latestBackgroundCount(events) : 0), [events])
  const { timeline: items, upNext } = useMemo(() => (events ? splitUpNext(buildTimeline(events)) : { timeline: [], upNext: [] }), [events])

  if (id === null || !session) {
    return (
      <main className={styles.conversation} aria-label="Conversation">
        <div className={styles.body}>
          <div className={styles.status}>Pick a session on the left, or start a new one.</div>
        </div>
        {children}
      </main>
    )
  }

  return (
    <main className={styles.conversation} aria-label="Conversation">
      <div className={styles.header}>
        <div className={styles.title}>{session.title}</div>
        <div className={styles.chips}>
          <Chip>{modelLabel(session.model, models)}</Chip>
          <Chip>{effortLabel(session.effort)}</Chip>
          {session.branch && (
            <Chip mono title="Branch">
              {session.branch}
            </Chip>
          )}
          {background > 0 && <Chip>{`${background} background ${background === 1 ? 'task' : 'tasks'}`}</Chip>}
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
      ) : items.length === 0 && upNext.length === 0 ? (
        <div className={styles.status}>
          <div className={styles.statusTitle}>Nothing here yet</div>
          <div>Send a message to start this session.</div>
        </div>
      ) : items.length === 0 ? (
        // Only queued messages (a new session's prompt waits in Up next until Claude has started).
        <div className={styles.status}>{session.state === 'starting' && 'Starting…'}</div>
      ) : (
        <Timeline key={id} items={items} />
      )}
      <TurnFooter sessionId={id} />
      {children}
    </main>
  )
}
