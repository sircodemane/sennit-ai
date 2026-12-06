import type http from 'node:http'
import type { Snapshot, ServerEvent } from '../../shared/types.ts'

const MAX_BUFFERED = 8 * 1024 * 1024

export class SseHub {
  private readonly clients = new Set<http.ServerResponse>()
  private timer: NodeJS.Timeout | null = null

  private readonly snapshot: () => Snapshot
  private readonly heartbeatMs: number

  constructor(snapshot: () => Snapshot, heartbeatMs = 15_000) {
    this.snapshot = snapshot
    this.heartbeatMs = heartbeatMs
  }

  get size(): number {
    return this.clients.size
  }

  attach(res: http.ServerResponse): void {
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
    this.clients.clear()
    for (const res of all) res.end()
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
    this.clients.delete(res)
    if (this.clients.size === 0) this.stopTimer()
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
