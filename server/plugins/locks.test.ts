import { describe, expect, it } from 'vitest';
import { PluginLocks } from './locks.ts';

// Grants are promise-based only, so a flush of the microtask queue settles every grant that can happen.
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('PluginLocks', () => {
  it('lets shared holders in together', async () => {
    const locks = new PluginLocks();
    const a = await locks.acquire('p', 'x', false);
    const b = await locks.acquire('p', 'x', false);
    a();
    b();
  });

  it('makes an exclusive holder wait for every shared one, and says it waits', async () => {
    const waits: boolean[] = [];
    const locks = new PluginLocks((exclusive) => waits.push(exclusive));
    const a = await locks.acquire('p', 'x', false);
    const b = await locks.acquire('p', 'x', false);
    expect(waits).toEqual([]);
    let got = false;
    const w = locks.acquire('p', 'x', true).then((release) => {
      got = true;
      return release;
    });
    await flush();
    expect(waits).toEqual([true]);
    a();
    await flush();
    expect(got).toBe(false);
    b();
    (await w)();
    expect(got).toBe(true);
  });

  it('serves in order: a shared request behind a waiting exclusive one waits too', async () => {
    const locks = new PluginLocks();
    const order: string[] = [];
    const first = await locks.acquire('p', 'x', false);
    const ex = locks.acquire('p', 'x', true).then((r) => (order.push('exclusive'), r));
    const sh = locks.acquire('p', 'x', false).then((r) => (order.push('shared'), r));
    await flush();
    expect(order).toEqual([]);
    first();
    (await ex)();
    (await sh)();
    expect(order).toEqual(['exclusive', 'shared']);
  });

  it('keeps plugins and projects apart', async () => {
    const locks = new PluginLocks();
    await locks.acquire('p', 'x', true);
    const other = [locks.acquire('p', 'y', true), locks.acquire('q', 'x', true)];
    await Promise.all(other); // neither waits on p/x
  });

  it('a release called twice frees only once', async () => {
    const locks = new PluginLocks();
    const a = await locks.acquire('p', 'x', false);
    const b = await locks.acquire('p', 'x', false);
    let got = false;
    const w = locks.acquire('p', 'x', true).then(() => (got = true));
    a();
    a();
    await flush();
    expect(got).toBe(false);
    b();
    await w;
  });
});
