import type http from 'node:http'
import type { Snapshot, ServerEvent } from '../../shared/types.ts'

const MAX_BUFFERED = 8 * 1024 * 1024

export class SseHub {
  private readonly clients = new Set<http.ServerResponse>()
  /** Each open stream's page id, and how many streams each page has (a reconnect can overlap the old stream). */
  private readonly pageOf = new Map<http.ServerResponse, string>()
  private readonly streams = new Map<string, number>()
  private timer: NodeJS.Timeout | null = null

  private readonly snapshot: () => Snapshot
  private readonly heartbeatMs: number
  private readonly onPageGone: ((pageId: string) => void) | undefined

  constructor(snapshot: () => Snapshot, heartbeatMs = 15_000, onPageGone?: (pageId: string) => void) {
    this.snapshot = snapshot
    this.heartbeatMs = heartbeatMs
    this.onPageGone = onPageGone
  }

  hasPage(pageId: string): boolean {
    return this.streams.has(pageId)
  }

  get size(): number {
    return this.clients.size
  }

  attach(res: http.ServerResponse, pageId?: string): void {
    let snapshot: Snapshot
    try {
      snapshot = this.snapshot()
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('Could not build snapshot.')
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const remove = () => this.remove(res)
    res.on('close', remove)
    res.on('error', remove)
    res.write('retry: 2000\n\n')
    this.clients.add(res)
    if (pageId !== undefined) {
      this.pageOf.set(res, pageId)
      this.streams.set(pageId, (this.streams.get(pageId) ?? 0) + 1)
    }
    this.send(res, { type: 'snapshot', snapshot })
    this.startTimer()
  }

  broadcast(e: ServerEvent): void {
    const msg = `data: ${JSON.stringify(e)}\n\n`
    for (const res of [...this.clients]) this.write(res, msg)
  }

  closeAll(): void {
    this.stopTimer()
    const all = [...this.clients]
    for (const res of all) {
      this.remove(res)
      res.end()
    }
  }

  private send(res: http.ServerResponse, e: ServerEvent): void {
    this.write(res, `data: ${JSON.stringify(e)}\n\n`)
  }

  private write(res: http.ServerResponse, msg: string): void {
    res.write(msg)
    if (res.writableLength > MAX_BUFFERED) {
      this.remove(res)
      res.destroy()
    }
  }

  private remove(res: http.ServerResponse): void {
    if (!this.clients.delete(res)) return
    if (this.clients.size === 0) this.stopTimer()
    const pageId = this.pageOf.get(res)
    if (pageId === undefined) return
    this.pageOf.delete(res)
    const left = (this.streams.get(pageId) ?? 1) - 1
    if (left > 0) {
      this.streams.set(pageId, left)
      return
    }
    this.streams.delete(pageId)
    // Called from a stream's close handler and from closeAll: a throw must neither crash Sennit nor leave streams open.
    try {
      this.onPageGone?.(pageId)
    } catch (err) {
      console.error('Sennit could not forget a closed page:', err)
    }
  }

  private startTimer(): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      for (const res of [...this.clients]) this.write(res, ': ping\n\n')
    }, this.heartbeatMs)
    this.timer.unref()
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
