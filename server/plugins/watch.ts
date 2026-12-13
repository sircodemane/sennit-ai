import fs from 'node:fs'
import { workDir } from './work.ts'
import type { ServerEvent } from '../../shared/types.ts'

type Watch = (dir: string, opts: { recursive: boolean }, listener: () => void) => { close(): void }

/**
 * Calls `onChange` once after changes under `dir` stop for `debounceMs`. Returns a function that stops watching.
 * `watch` is injectable so a test needs no real file events.
 */
export function watchWork(dir: string, onChange: () => void, debounceMs = 200, watch: Watch = fs.watch): () => void {
  let timer: NodeJS.Timeout | undefined
  const watcher = watch(dir, { recursive: true }, () => {
    clearTimeout(timer)
    timer = setTimeout(onChange, debounceMs)
  })
  return () => {
    clearTimeout(timer)
    watcher.close()
  }
}

/** The work folders being watched, one per plugin, each change announced as `plugin.work` with a rising revision. */
export function pluginWatchers(deps: { home(): string; broadcast(e: ServerEvent): void }): {
  watch(id: string): void
  unwatch(id: string): void
  stopAll(): void
} {
  const stops = new Map<string, () => void>()
  const revisions = new Map<string, number>()
  const unwatch = (id: string): void => {
    stops.get(id)?.()
    stops.delete(id)
  }
  return {
    watch(id) {
      if (stops.has(id)) return
      const dir = workDir(deps.home(), id)
      try {
        fs.mkdirSync(dir, { recursive: true })
        const stop = watchWork(dir, () => {
          const revision = (revisions.get(id) ?? 0) + 1
          revisions.set(id, revision)
          deps.broadcast({ type: 'plugin.work', pluginId: id, revision })
        })
        stops.set(id, stop)
      } catch {
        // A folder that cannot be watched just does not reload; the page can still read it.
      }
    },
    unwatch,
    stopAll() {
      for (const id of [...stops.keys()]) unwatch(id)
    },
  }
}
