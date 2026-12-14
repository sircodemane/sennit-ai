type Waiter = { exclusive: boolean; grant: () => void };
type Lock = { shared: number; exclusive: boolean; queue: Waiter[] };

/**
 * One lock per plugin and project. A command holds it shared from its last check of what the plugin changed until its
 * process exits; a write or delete holds it exclusively, so it waits for that plugin's running commands there. Served
 * in order, so a steady run of commands never keeps a write waiting forever.
 */
export class PluginLocks {
  private readonly locks = new Map<string, Lock>();
  private readonly onWait: ((exclusive: boolean) => void) | undefined;

  /** `onWait` hears each request that has to wait (for tests to sequence on). */
  constructor(onWait?: (exclusive: boolean) => void) {
    this.onWait = onWait;
  }

  /** Resolves with the release once held; releasing twice is harmless. */
  acquire(pluginId: string, projectId: string, exclusive: boolean): Promise<() => void> {
    const key = JSON.stringify([pluginId, projectId]);
    let lock = this.locks.get(key);
    if (lock === undefined) {
      lock = { shared: 0, exclusive: false, queue: [] };
      this.locks.set(key, lock);
    }
    const held = lock;
    return new Promise((resolve) => {
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        if (exclusive) held.exclusive = false;
        else held.shared--;
        this.serve(key, held);
      };
      held.queue.push({ exclusive, grant: () => resolve(release) });
      const waiting = held.queue.length > 1 || held.exclusive || (exclusive && held.shared > 0);
      if (waiting) this.onWait?.(exclusive);
      this.serve(key, held);
    });
  }

  private serve(key: string, lock: Lock): void {
    while (lock.queue.length > 0 && !lock.exclusive) {
      const next = lock.queue[0];
      if (next.exclusive && lock.shared > 0) break;
      lock.queue.shift();
      if (next.exclusive) lock.exclusive = true;
      else lock.shared++;
      next.grant();
    }
    if (lock.queue.length === 0 && lock.shared === 0 && !lock.exclusive) this.locks.delete(key);
  }
}
