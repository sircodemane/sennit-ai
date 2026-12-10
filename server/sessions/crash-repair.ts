import type { EventEnvelope } from '../../shared/types.ts';
import type { SessionLog } from '../store/session-log.ts';

/** The reason logged on the `session.exited` that stands in for the one a crash never wrote. */
export const CRASH_EXIT_REASON = 'Sennit closed before Claude exited';

/**
 * What a crash left open in a log whose last Claude process started at `readySeq`:
 * decisions that process opened and never closed, messages still waiting to start
 * (from anywhere in the log: one sent while Claude was starting sits before its ready),
 * and whether the session was mid-turn, the way a clean shutdown judges it busy.
 */
export function crashLeftovers(events: EventEnvelope[], readySeq: number): { decisions: string[]; messages: string[]; midTurn: boolean } {
  const openDecisions = new Set<string>();
  const queued = new Map<string, boolean>(); // message id → still queued, in the order sent
  let lastState: string | undefined;
  for (const { seq, event } of events) {
    if (event.type === 'user.message') queued.set(event.id, true);
    else if (event.type === 'user.queue') {
      if (queued.has(event.id)) queued.set(event.id, event.queue === 'queued');
    } else if (seq <= readySeq) continue;
    else if (event.type === 'decision.open') openDecisions.add(event.decision.id);
    else if (event.type === 'decision.closed') openDecisions.delete(event.id);
    else if (event.type === 'state') lastState = event.state;
  }
  const decisions = [...openDecisions];
  const messages = [...queued].filter(([, waiting]) => waiting).map(([id]) => id);
  const midTurn = lastState === 'running' || lastState === 'requires_action' || decisions.length > 0 || messages.length > 0;
  return { decisions, messages, midTurn };
}

/**
 * If the log's last Claude process never logged its exit (Sennit crashed or was forced to quit),
 * write what a clean exit would have: withdraw its open decisions, cancel waiting messages,
 * log the exit, and mark the session interrupted when it was mid-turn.
 * Returns whether it repaired anything. Errors propagate to the caller.
 */
export async function repairCrash(log: SessionLog): Promise<boolean> {
  const last = log.lastEventOf(['session.ready', 'session.exited']);
  if (last?.event.type !== 'session.ready') return false;
  const { decisions, messages, midTurn } = crashLeftovers(await log.readAll(), last.seq);
  for (const id of decisions) log.append({ type: 'decision.closed', id, how: 'withdrawn' });
  for (const id of messages) log.append({ type: 'user.queue', id, queue: 'cancelled' });
  log.append({ type: 'session.exited', code: null, reason: CRASH_EXIT_REASON });
  if (midTurn) await log.saveMeta({ wasWorking: true });
  return true;
}
