import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/db.ts';
import type { Decision, EventEnvelope, NormalizedEvent } from '../../shared/types.ts';
import { tmpHome } from '../../test/helpers.ts';
import { openTestDb } from '../../test/db.ts';
import { SessionLog, type SessionMeta } from '../store/session-log.ts';
import { CRASH_EXIT_REASON, crashLeftovers, repairCrash } from './crash-repair.ts';

const meta: SessionMeta = {
  id: 's1',
  projectId: 'p1',
  title: 'T',
  cwd: '/x',
  model: 'm',
  permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActiveAt: '2026-01-01T00:00:00.000Z',
};

const ready: NormalizedEvent = { type: 'session.ready', claudeSessionId: 'c', cliVersion: '1', account: null, models: [] };
const exited: NormalizedEvent = { type: 'session.exited', code: 0, reason: 'closed' };
const running: NormalizedEvent = { type: 'state', state: 'running' };
const idle: NormalizedEvent = { type: 'state', state: 'idle' };
const message = (id: string): NormalizedEvent => ({ type: 'user.message', id, text: 'hi', mode: 'next' });
const queue = (id: string, q: 'queued' | 'started' | 'done' | 'cancelled'): NormalizedEvent => ({ type: 'user.queue', id, queue: q });
const decision = (id: string): Decision => ({
  id, sessionId: 's1', createdAt: '2026-01-01T00:00:00.000Z', kind: 'permission', toolName: 'Bash', input: {},
});
const open = (id: string): NormalizedEvent => ({ type: 'decision.open', decision: decision(id) });
const closed = (id: string): NormalizedEvent => ({ type: 'decision.closed', id, how: 'answered' });

/** Number the events as a log would. */
const envelopes = (...events: NormalizedEvent[]): EventEnvelope[] =>
  events.map((event, i) => ({ seq: i + 1, at: '2026-01-01T00:00:00.000Z', event }));

describe('crashLeftovers', () => {
  it('finds the decisions opened since ready and still open, in log order', () => {
    const events = envelopes(ready, open('d1'), open('d2'), open('d3'), closed('d2'));
    expect(crashLeftovers(events, 1).decisions).toEqual(['d1', 'd3']);
  });

  it('leaves a decision opened before the last ready alone', () => {
    const events = envelopes(ready, open('d0'), ready, open('d1'));
    expect(crashLeftovers(events, 3).decisions).toEqual(['d1']);
  });

  it('finds messages still queued anywhere in the log, including before ready', () => {
    const events = envelopes(message('m0'), ready, message('m1'), queue('m1', 'queued'), message('m2'));
    expect(crashLeftovers(events, 2).messages).toEqual(['m0', 'm1', 'm2']);
  });

  it('skips messages that started, finished or were cancelled last', () => {
    const events = envelopes(
      ready,
      message('started'), queue('started', 'queued'), queue('started', 'started'),
      message('done'), queue('done', 'started'), queue('done', 'done'),
      message('cancelled'), queue('cancelled', 'queued'), queue('cancelled', 'cancelled'),
      message('requeued'), queue('requeued', 'started'), queue('requeued', 'queued'),
    );
    expect(crashLeftovers(events, 1).messages).toEqual(['requeued']);
  });

  it('is mid-turn when the last state since ready is running or requires_action', () => {
    expect(crashLeftovers(envelopes(ready, idle, running), 1).midTurn).toBe(true);
    expect(crashLeftovers(envelopes(ready, { type: 'state', state: 'requires_action' }), 1).midTurn).toBe(true);
    expect(crashLeftovers(envelopes(ready, running, idle), 1).midTurn).toBe(false);
  });

  it('ignores a state from before the last ready', () => {
    expect(crashLeftovers(envelopes(running, ready), 2).midTurn).toBe(false);
  });

  it('is mid-turn when anything is left open, whatever the state', () => {
    expect(crashLeftovers(envelopes(ready, idle, open('d1')), 1).midTurn).toBe(true);
    expect(crashLeftovers(envelopes(message('m0'), ready, idle), 2).midTurn).toBe(true);
  });
});

describe('repairCrash', () => {
  let home: Awaited<ReturnType<typeof tmpHome>>;
  let db: Db;
  let log: SessionLog;

  beforeEach(async () => {
    home = await tmpHome();
    db = openTestDb();
    log = await SessionLog.create(db, home.dir, meta);
  });
  afterEach(async () => {
    await log.close();
    db.close();
    await home.cleanup();
  });

  const write = (...events: NormalizedEvent[]) => events.forEach((e) => log.append(e));
  const appendedAfter = async (seq: number) => (await log.readAll()).filter((e) => e.seq > seq).map((e) => e.event);

  it('repairs a log that ends after session.ready', async () => {
    write(ready, running, message('m1'), open('d1'));
    expect(await repairCrash(log)).toBe(true);
    expect(await appendedAfter(4)).toEqual([
      { type: 'decision.closed', id: 'd1', how: 'withdrawn' },
      { type: 'user.queue', id: 'm1', queue: 'cancelled' },
      { type: 'session.exited', code: null, reason: 'Sennit closed before Claude exited' },
    ]);
    await log.close();
    log = await SessionLog.open(db, home.dir, 's1');
    expect(log.meta.wasWorking).toBe(true);

    expect(await repairCrash(log)).toBe(false);
    expect(await log.readAll()).toHaveLength(7);
  });

  it('leaves a log that ends with session.exited alone', async () => {
    write(ready, running, message('m1'), open('d1'), exited);
    const before = { ...log.meta };
    expect(await repairCrash(log)).toBe(false);
    expect(await log.readAll()).toHaveLength(5);
    expect(log.meta).toEqual(before);
  });

  it('leaves an empty log alone', async () => {
    expect(await repairCrash(log)).toBe(false);
    expect(await log.readAll()).toHaveLength(0);
  });

  it('leaves a log with no session.ready (a failed start) alone', async () => {
    write(message('m0'), { type: 'notice', level: 'error', text: 'Claude failed to start' });
    expect(await repairCrash(log)).toBe(false);
    expect(await log.readAll()).toHaveLength(2);
  });

  it('only logs the exit when nothing was open', async () => {
    write(ready, running, idle);
    expect(await repairCrash(log)).toBe(true);
    expect(await appendedAfter(3)).toEqual([{ type: 'session.exited', code: null, reason: CRASH_EXIT_REASON }]);
    expect(log.meta.wasWorking).toBeUndefined();
  });

  it('cancels a message sent while Claude was starting', async () => {
    write(message('m0'), ready);
    expect(await repairCrash(log)).toBe(true);
    expect(await appendedAfter(2)).toEqual([
      { type: 'user.queue', id: 'm0', queue: 'cancelled' },
      { type: 'session.exited', code: null, reason: CRASH_EXIT_REASON },
    ]);
  });

  it("doesn't withdraw a decision from an earlier process or one already closed", async () => {
    write(ready, open('d0'), exited, ready, open('d1'), closed('d1'), idle);
    expect(await repairCrash(log)).toBe(true);
    expect(await appendedAfter(7)).toEqual([{ type: 'session.exited', code: null, reason: CRASH_EXIT_REASON }]);
  });
});
