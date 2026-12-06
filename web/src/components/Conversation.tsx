import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { EventEnvelope } from '../../../shared/types.ts'
import { useSennit } from '../store.ts'
import { buildTimeline } from '../timeline.ts'
import type { TimelineItem } from '../timeline.ts'
import { useSessionEvents } from '../useSessionEvents.ts'
import { Item } from './Item.tsx'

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
    <div className="conversation-body">
      <div className="conversation-scroll" ref={scroller} onScroll={onScroll}>
        <div style={{ height: total, position: 'relative' }}>
          {virtualizer.getVirtualItems().map((v) => (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              className="timeline-row"
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${v.start}px)` }}
            >
              <Item item={items[v.index]!} />
            </div>
          ))}
        </div>
      </div>
      {away && (
        <button type="button" className="jump-latest" onClick={jump}>
          Jump to latest
        </button>
      )}
    </div>
  )
}

/** The middle region: header, the virtualised timeline, and a slot (children) under it for the composer. */
export function Conversation({ children }: { children?: ReactNode }) {
  const id = useSennit((s) => s.selectedSessionId)
  const session = useSennit((s) => (s.selectedSessionId ? s.sessions[s.selectedSessionId] : undefined))
  const { events, loading, error, retry } = useSessionEvents(id)
  const background = useMemo(() => (events ? latestBackgroundCount(events) : 0), [events])
  const items = useMemo(() => (events ? buildTimeline(events) : []), [events])

  if (id === null || !session) {
    return (
      <main className="chat conversation" aria-label="Conversation">
        <p className="muted">Pick a stream on the left, or start a new session.</p>
      </main>
    )
  }

  return (
    <main className="chat conversation" aria-label="Conversation">
      <div className="chat-header">
        <span>{session.title}</span>
        <span className="muted small"> {session.model}</span>
        {background > 0 && <span className="muted small"> {`${background} background ${background === 1 ? 'task' : 'tasks'}`}</span>}
        {session.error && <div className="error-text small">{session.error}</div>}
      </div>
      {error !== null ? (
        <div className="conversation-body" role="alert">
          <p className="error-text">{error}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </div>
      ) : events === undefined || loading ? (
        <p className="muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="muted">No messages yet.</p>
      ) : (
        <Timeline key={id} items={items} />
      )}
      {children}
    </main>
  )
}
